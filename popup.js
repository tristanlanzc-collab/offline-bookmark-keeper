const $ = (id) => document.getElementById(id);
const send = (m) => chrome.runtime.sendMessage(m);
let tabId = null;
let tabUrl = '';

const ping = () => chrome.tabs.sendMessage(tabId, { type: 'scroll:status' });

// Returns false (can't reach tab), true (already connected) or 'late' (we had to inject the scripts).
async function connect() {
  try { await ping(); return true; } catch (e) {}
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['inject.js'], world: 'MAIN' });
    await new Promise(r => setTimeout(r, 300));
    await ping();
    return 'late';
  } catch (e) { return false; }
}

async function start(kind) {
  await chrome.storage.local.set({ label: $('label').value.trim() });
  const c = await connect();
  if (!c) {
    $('msg').textContent = "Can't reach this tab. Make sure it's an x.com tab, then at chrome://extensions check that Site access is \"On all sites\", reload the extension, and reload this tab.";
    return;
  }
  if (c === 'late' && kind === 'fast:start') {
    $('msg').textContent = 'Connected. Scroll down a little once so the page makes a request I can copy, then press Fast load again.';
    return;
  }
  await chrome.tabs.sendMessage(tabId, { type: kind });
  $('msg').textContent = kind === 'fast:start' ? 'Starting…' : 'Scrolling. Keep this tab open until it stops by itself.';
}

async function init() {
  $('label').value = (await chrome.storage.local.get('label')).label || '';
  $('label').addEventListener('change', () => chrome.storage.local.set({ label: $('label').value.trim() }));

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab && tab.id;
  const url = (tab && (tab.url || tab.pendingUrl)) || '';
  tabUrl = url;
  const isX = /^https?:\/\/([a-z0-9-]+\.)*(x|twitter)\.com\//i.test(url);
  const show = isX || !url;                  // unreadable address: don't block, just try
  $('onpage').hidden = !show;
  $('offpage').hidden = show;
  $('seen').textContent = 'Tab seen as: ' + (url ? url.slice(0, 60) : '(address not readable)');

  $('fast').onclick = () => start('fast:start');
  $('scroll').onclick = () => start('scroll:start');
  $('stop').onclick = () => {
    chrome.tabs.sendMessage(tabId, { type: 'scroll:stop' }).catch(() => {});
    chrome.tabs.sendMessage(tabId, { type: 'fast:stop' }).catch(() => {});
  };
  $('goto').onclick = () => chrome.tabs.create({ url: 'https://x.com/i/bookmarks' });
  $('library').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
  $('check').onclick = () => { send({ type: 'check' }); $('msg').textContent = 'Checking saved tweets…'; };
  $('retry').onclick = () => send({ type: 'retry' });
  $('hydrate').onclick = () => { send({ type: 'hydrate' }); $('msg').textContent = 'Looking up missing pictures…'; };
  $('copydiag').onclick = async () => { try { await navigator.clipboard.writeText($('diagtext').textContent); $('msg').textContent = 'Diagnostics copied.'; } catch (e) { $('msg').textContent = 'Select the text above and copy it.'; } };
  $('recheck').onclick = () => { send({ type: 'recheck' }); $('msg').textContent = 'Rechecking the flagged tweets…'; };
  refresh(); setInterval(refresh, 1000);
}

function ago(ms) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 90 ? s + 's ago' : s < 5400 ? Math.round(s / 60) + 'm ago' : Math.round(s / 3600) + 'h ago';
}

function diagText(url, diag, last, fast, dom, lastDom, media, fastLast, lastAdded, embed, needHydrate, needPage) {
  const L = [];
  L.push('Version: ' + chrome.runtime.getManifest().version);
  L.push('Tab: ' + (url || '(not readable)'));
  if (!diag) {
    L.push('Page hook: no report from this page yet (reload the X tab with Ctrl+Shift+R)');
  } else {
    L.push('Page hook (' + ago(diag.at) + ') on ' + diag.host + diag.path);
    L.push('  requests the extension saw: ' + ((diag.hookOps || []).join(', ') || 'none'));
    L.push('  requests the browser saw:   ' + ((diag.perfOps || []).join(', ') || 'none'));
    L.push('  login details captured: ' + (diag.hasAuth ? 'yes' : 'no') + ', bookmarks request captured: ' + (diag.hasBmUrl ? 'yes' : 'no'));
    if (diag.hydr) L.push('  per-tweet requests: ' + diag.hydr.stored + ' received, ' + diag.hydr.emitted + ' used for full details');
    if (diag.bm) L.push('  last bookmarks-type response: ' + diag.bm.op + ' (' + ago(diag.bm.at) + '): ' + (diag.bm.ok ? diag.bm.entries + ' entries, ' + diag.bm.tweetEntries + ' tweets' : diag.bm.note));
    else L.push('  no bookmarks-type response seen yet');
  }
  if (last) L.push('Last save (' + ago(last.at) + '): ' + last.tweetEntries + ' tweet entries; read ' + last.parsed + ', new ' + last.added + ', already saved ' + last.existing + ', unavailable ' + last.tombstones + ', unreadable ' + last.unparsed + (last.errors ? ', errors ' + last.errors + ' (' + last.errMsg + ')' : '') + ', empty ' + last.noResult + (last.repaired ? ', repaired ' + last.repaired : '') + (last.upgraded ? ', upgraded ' + last.upgraded : '') + '; types ' + JSON.stringify(last.types));
  else L.push('Last save: nothing saved from this page yet');
  if (last && last.from) L.push('  the tweets in that save were posted between ' + new Date(last.from).toLocaleDateString() + ' and ' + new Date(last.to).toLocaleDateString());
  L.push('Last time a NEW tweet was saved: ' + (lastAdded ? ago(lastAdded) : 'not since 1.13.2'));
  if (last && last.shape) L.push('Shape of what could not be read:\n  ' + last.shape.split('\n').join('\n  '));
  if (last && last.mediaShape) L.push('A picture or video with no file looks like:\n  ' + last.mediaShape.join('\n  '));
  if (dom) L.push('Page reader (' + ago(dom.at) + '): tab "' + (dom.tab || 'none found') + '" (' + dom.tabs + ' tabs), ' + dom.onScreen + ' tweets on screen, ' + dom.read + ' read this session, ' + (dom.active ? 'active' : 'SKIPPED: not on the Bookmarks screen'));
  else L.push('Page reader: has not run (it runs while "Scroll and save instead" is working)');
  if (dom && dom.miss && !dom.read) L.push('  an unread tweet looks like: links ' + JSON.stringify(dom.miss.hrefs) + '; parts ' + dom.miss.testids.join(', ') + '; time element: ' + (dom.miss.time ? 'yes' : 'no') + '; images ' + dom.miss.imgs + '; video ' + (dom.miss.video ? 'yes' : 'no'));
  if (lastDom) L.push('Last page-read save (' + ago(lastDom.at) + '): ' + lastDom.seen + ' seen, new ' + lastDom.added + ', already saved ' + lastDom.existing + (lastDom.replaced ? ', replaced placeholders ' + lastDom.replaced : '') + (lastDom.repaired ? ', repaired pictures ' + lastDom.repaired : ''));
  if (media) {
    L.push('Downloads: ' + media.done + ' saved, ' + media.pending + ' waiting, ' + media.failed + ' failed, ' + media.skipped + ' skipped (no file to fetch)');
    (media.reasons || []).forEach(r => L.push('  failed: ' + r.reason + ' x' + r.count + (r.sample ? ' (e.g. ' + r.sample + ')' : '')));
  }
  if (embed) {
    const errs = Object.entries(embed.errors || {}).map(([k, v]) => k + ' x' + v).join(', ');
    L.push('Picture look-ups via X embed (' + ago(embed.at) + '): ' + embed.tried + ' tried, ' + embed.found + ' answered, ' + embed.filled + ' pictures/videos filled in, ' + embed.none + ' with none, ' + embed.unavailable + ' unavailable' + (errs ? '; problems: ' + errs : ''));
  }
  L.push('Tweets still waiting for a picture look-up: ' + (needHydrate || 0));
  if (embed && embed.unavailable) L.push('  ("unavailable" = the public embed service cannot see them: sensitive, protected or deleted tweets. Your own X page can.)');
  L.push('Tweets whose pictures only your X page can fill: ' + (needPage || 0));
  if (fastLast && fastLast.state && fastLast.state !== 'idle') L.push('Last Fast load attempt (' + ago(fastLast.at) + '): ' + fastLast.state + (fastLast.msg ? ' - ' + fastLast.msg : '') + (fastLast.pages != null ? ' [' + fastLast.pages + ' pages, ' + fastLast.tweets + ' bookmarks]' : ''));
  L.push('Fast load: ' + (fast ? fast.state + (fast.msg ? ' - ' + fast.msg : '') : 'idle'));
  return L.join('\n');
}

function row(k, v, bad) { return `<span>${k}</span><b class="${bad ? 'bad' : ''}">${v}</b>`; }

async function refresh() {
  const s = await send({ type: 'stats' });
  if (!s || s.error) return;
  $('stats').innerHTML =
    row('Tweets saved', s.tweets) +
    (s.needPage ? row('Need your X page', s.needPage) : '') +
    (s.needHydrate ? row(s.lookingUp ? 'Looking up pictures…' : 'Waiting for pictures', s.needHydrate) : '') +
    row('Images/videos saved', s.mediaDone) +
    (s.mediaPending ? row('Downloading', s.mediaPending) : '') +
    (s.mediaFailed ? row('Failed downloads', s.mediaFailed, true) : '') +
    (s.mediaSkipped ? row('Videos with no file', s.mediaSkipped) : '') +
    row('No longer on X', s.gone, s.gone > 0);
  $('retry').hidden = !s.mediaFailed;
  $('hydrate').hidden = !s.needHydrate;
  $('pagehint').hidden = !s.needPage;
  $('pagehint').textContent = `${s.needPage} tweets are still missing pictures. They are probably sensitive, protected or deleted, which the public look-up cannot see. Open your Bookmarks tab and run Fast load or Scroll and save: that reads them through your own account.`;

  const { fast, diag, lastCapture, dom, lastDom, fastLast, lastAdded } = await chrome.storage.local.get(['fast', 'diag', 'lastCapture', 'dom', 'lastDom', 'fastLast', 'lastAdded']);
  const fastRunning = !!fast && ['running', 'waiting'].includes(fast.state);
  if (tabId && !$('onpage').hidden) {
    let scrolling = false;
    try { scrolling = (await ping()).scrolling; } catch (e) {}
    const busy = scrolling || fastRunning;
    $('stop').hidden = !busy; $('scroll').hidden = busy; $('fast').hidden = busy;
  }
  let fastMsg = '';
  if (fast) {
    if (fast.state === 'running') fastMsg = `Loading… ${fast.pages} pages, ${fast.tweets} bookmarks seen.`;
    else if (fast.state === 'finished') fastMsg = `Fast load finished: ${fast.tweets} bookmarks seen.`;
    else if (fast.state === 'stopped') fastMsg = `Stopped after ${fast.tweets} bookmarks. Press Fast load to run again.`;
    else if (fast.state === 'needs-load') fastMsg = fast.msg || 'Scroll down a little on the bookmarks page, then press Fast load again.';
    else if (fast.msg) fastMsg = fast.msg;
  }

  let checkMsg = '';
  const c = s.check;
  const checkFresh = !!c && (s.checking || Date.now() - c.at < 5 * 60 * 1000);   // old results are not shown any more
  if (checkFresh) {
    if (c.msg) checkMsg = c.msg;
    else if (c.state === 'running') checkMsg = `Checked ${c.done} of ${c.total}…`;
    else if (c.state === 'finished') checkMsg = `Check finished: ${c.gone} newly flagged as missing` + (c.skipped ? `, ${c.skipped} could not be checked (private or restricted).` : '.');
  }
  // whichever status is newer wins
  const msg = (checkMsg && (!fastMsg || c.at >= ((fast && fast.at) || 0))) ? checkMsg : fastMsg;
  if (msg) $('msg').textContent = msg;
  $('recheck').hidden = !s.gone;
  const dt = diagText(tabUrl, diag, lastCapture, fast, dom, lastDom, { done: s.mediaDone, pending: s.mediaPending, failed: s.mediaFailed, skipped: s.mediaSkipped || 0, reasons: s.mediaReport || [] }, fastLast, lastAdded, s.embed, s.needHydrate, s.needPage);
  if ($('diagtext').textContent !== dt) $('diagtext').textContent = dt;   // leave the text alone when unchanged so it can be selected
}
init();
