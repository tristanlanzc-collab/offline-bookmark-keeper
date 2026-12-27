(() => {
if (window.__obkContent && chrome.runtime && chrome.runtime.id) return;
window.__obkContent = true;

let captures = 0;
let scrolling = false;
const readIds = new Set();

chrome.storage.local.set({ fast: { state: 'idle' }, diag: null, dom: null });

window.addEventListener('message', (e) => {
  if (e.source !== window || !e.data) return;
  if (e.data.__obk) {
    captures++;
    chrome.runtime.sendMessage({ type: 'captured', body: e.data.body }).catch(() => {});
  } else if (e.data.__obkStatus) {
    chrome.storage.local.set({ fast: e.data.__obkStatus, fastLast: e.data.__obkStatus });
    if (e.data.__obkStatus.fallback && !scrolling) autoScroll();      // fast load can't work: do it the slow way
    if (['finished', 'stopped', 'error', 'rate-limited'].includes(e.data.__obkStatus.state)) {
      chrome.runtime.sendMessage({ type: 'process' }).catch(() => {});
    }
  } else if (e.data.__obkDiag) {
    chrome.storage.local.set({ diag: { ...e.data.__obkDiag, at: Date.now() } });
  }
});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ---------- page reader: reads the tweets shown on the History > Bookmarks screen ----------
   It only runs while "Scroll and save instead" is working, and only on that screen. */
function bookmarksScreen() {
  if (!/^\/i\/(history|bookmarks)/.test(location.pathname)) return { ok: false, label: '', tabs: 0 };
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const sel = tabs.find(t => t.getAttribute('aria-selected') === 'true');
  let label = sel ? (sel.textContent || '').trim() : '';
  label = label.replace(/^(.+?)\1$/, '$1');                  // some tabs repeat their text for the screen reader
  return { ok: !tabs.length || !sel || /bookmark/i.test(label), label, tabs: tabs.length };
}

function textOf(node) {
  let out = '';
  (function walk(n) {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.nodeType === 1) {
        if (c.tagName === 'IMG') out += c.getAttribute('alt') || '';
        else if (c.tagName === 'BR') out += '\n';
        else walk(c);
      }
    }
  })(node);
  return out.trim();
}

function photoUrl(src) {
  try {
    const u = new URL(src, location.href);
    if (u.hostname !== 'pbs.twimg.com' || !u.pathname.startsWith('/media/')) return null;
    u.searchParams.set('name', 'orig');
    return u.toString();
  } catch (e) { return null; }
}

function extOfUrl(href) {
  try {
    const u = new URL(href);
    const m = /\.([a-z0-9]{3,4})$/i.exec(u.pathname);
    return (u.searchParams.get('format') || (m && m[1]) || 'jpg').toLowerCase();
  } catch (e) { return 'jpg'; }
}

function readArticle(a) {
  const links = [...a.querySelectorAll('a[href*="/status/"]')];
  const link = links.find(x => x.querySelector('time')) || links[0];     // some screens show no <time> element
  if (!link) return null;
  let path;
  try { path = new URL(link.getAttribute('href'), location.origin).pathname; } catch (e) { return null; }
  const idm = /\/status\/(\d+)/.exec(path);
  if (!idm) return null;
  const nameEl = a.querySelector('[data-testid="User-Name"]');
  const hm = /^\/([^/]+)\/(?:web\/)?status\//.exec(path);
  let handle = hm && !['i', 'web'].includes(hm[1]) ? hm[1] : '';        // /i/status/123 and /i/web/status/123 carry no name
  if (!handle && nameEl) { const at = /@([A-Za-z0-9_]{1,15})/.exec(nameEl.textContent || ''); if (at) handle = at[1]; }
  const textEl = a.querySelector('[data-testid="tweetText"]');
  const nameSpan = nameEl && nameEl.querySelector('span');
  const timeEl = a.querySelector('time');
  const when = timeEl ? timeEl.getAttribute('datetime') : null;
  const media = [];
  a.querySelectorAll('[data-testid="tweetPhoto"] img').forEach((img) => {
    const u = photoUrl(img.getAttribute('src') || '');
    if (u && !media.some(x => x.url === u)) media.push({ kind: 'photo', url: u, ext: extOfUrl(u) });
  });
  if (a.querySelector('[data-testid="videoPlayer"], video')) media.push({ kind: 'video', url: null, ext: 'mp4' });
  return {
    id: idm[1], handle, name: nameSpan ? (nameSpan.textContent || '').trim() : '',
    text: textEl ? textOf(textEl) : '', createdAt: when ? Date.parse(when) || null : null, media
  };
}

// What an unreadable tweet looks like: link patterns (names blanked) and part names only, for diagnostics.
function describeArticle(a) {
  const hrefs = [...new Set([...a.querySelectorAll('a[href]')].map(x => (x.getAttribute('href') || '').replace(/^\/(?!i\/)[^/?#]+/, '/@').replace(/\d{5,}/g, '#')))].slice(0, 8);
  const testids = [...new Set([...a.querySelectorAll('[data-testid]')].map(x => x.getAttribute('data-testid')))].slice(0, 20);
  return { hrefs, testids, time: !!a.querySelector('time'), imgs: a.querySelectorAll('img').length, video: !!a.querySelector('video') };
}

function scrapeNow() {
  const scr = bookmarksScreen();
  const articles = document.querySelectorAll('article');
  const fresh = [];
  let miss = null;
  if (scr.ok) {
    for (const a of articles) {
      const t = readArticle(a);
      if (t) { if (!readIds.has(t.id)) { readIds.add(t.id); fresh.push(t); } }
      else if (!miss) miss = describeArticle(a);
    }
  }
  if (fresh.length) {
    captures++;
    chrome.runtime.sendMessage({ type: 'domCaptured', tweets: fresh }).catch(() => {});
  }
  chrome.storage.local.set({ dom: { tab: scr.label, tabs: scr.tabs, onScreen: articles.length, read: readIds.size, active: scr.ok, miss, at: Date.now() } });
}

const toPage = (cmd) => window.postMessage({ __obkCmd: cmd }, window.location.origin);

async function autoScroll() {
  if (scrolling) return;
  scrolling = true;
  toPage('reader:on');
  let stale = 0;
  let last = captures;
  while (scrolling) {
    scrapeNow();
    // small steps: X only keeps the tweets near the screen, so jumping to the bottom would skip most of them
    window.scrollBy(0, Math.round(window.innerHeight * 0.9));
    await sleep(1300 + Math.random() * 1200);
    scrapeNow();
    if (captures === last) stale++; else { stale = 0; last = captures; }
    const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8;
    if (stale >= 8 && atBottom) break;       // nothing new and nothing left to scroll
    if (stale >= 25) break;                  // never loop forever
  }
  scrolling = false;
  scrapeNow();
  setTimeout(() => toPage('reader:off'), 4000);
  chrome.runtime.sendMessage({ type: 'process' }).catch(() => {});
}

/* ---------- a "Save" button on every tweet you can see (click to save just that one) ---------- */
const BTN = 'obk-btn';
let decTimer = null;
const sendBg = (m) => { try { return chrome.runtime.sendMessage(m); } catch (e) { return Promise.reject(e); } };

function setBtn(btn, state, info) {
  btn.dataset.state = state;
  btn.textContent = state === 'saved' ? '✓ Saved' : state === 'saving' ? 'Saving…' : state === 'error' ? 'Reload page' : 'Save';
  btn.title = info || (state === 'error' ? 'The extension was updated or stopped: reload this tab' : 'Save this tweet to your library');
  btn.style.background = state === 'saved' ? '#2e7d32' : state === 'error' ? '#b3261e' : '#1f6f8b';
}

async function onBtn(btn, a) {
  const t = readArticle(a);
  if (!t || btn.dataset.state === 'saving') return;
  if (btn.dataset.state === 'saved') { sendBg({ type: 'openLibrary', id: t.id }).catch(() => {}); return; }      // show it in the library
  setBtn(btn, 'saving');
  try {
    const r = await sendBg({ type: 'saveOne', tweet: t });
    if (!r || r.error) throw new Error((r && r.error) || 'no reply');
    setBtn(btn, 'saved', (r.added ? 'Saved just now' : 'Already in your library') + '. Click to find it in your library');
    setTimeout(() => toPage('emitFull:' + t.id), 400);      // if the page also loaded the tweet's full data (video files), upgrade the copy
  } catch (e) { setBtn(btn, 'error', 'Could not save: ' + String((e && e.message) || e)); }
}

function decorate() {
  decTimer = null;
  if (!chrome.runtime || !chrome.runtime.id) return;
  const fresh = [];
  for (const a of document.querySelectorAll('article')) {
    if (a.querySelector(':scope > .' + BTN)) continue;
    const t = readArticle(a);
    if (!t) continue;
    if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN;
    btn.style.cssText = 'position:absolute;top:4px;right:104px;z-index:5;border:0;border-radius:11px;padding:1px 9px;font:600 12px/18px system-ui,sans-serif;color:#fff;cursor:pointer;opacity:.85';
    setBtn(btn, 'idle');
    btn.dataset.state = 'idle';
    btn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); onBtn(btn, a); }, true);
    a.appendChild(btn);
    fresh.push([t.id, btn]);
  }
  if (!fresh.length) return;
  sendBg({ type: 'have', ids: fresh.map(f => f[0]) }).then((r) => {
    for (const [id, btn] of fresh) if (r && r.have && r.have[id] && btn.dataset.state === 'idle') setBtn(btn, 'saved', 'Already in your library. Click to find it there');
  }).catch(() => {});
}

try {
  new MutationObserver(() => { if (!decTimer) decTimer = setTimeout(decorate, 400); }).observe(document, { childList: true, subtree: true });
} catch (e) {}

chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg.type === 'scroll:start') { autoScroll(); send({ ok: true }); }
  else if (msg.type === 'scroll:stop') { scrolling = false; send({ ok: true }); }
  else if (msg.type === 'scroll:status') { send({ scrolling }); }
  else if (msg.type === 'fast:start') { toPage('fast:start'); send({ ok: true }); }
  else if (msg.type === 'fast:stop') { toPage('fast:stop'); send({ ok: true }); }
});

})();
