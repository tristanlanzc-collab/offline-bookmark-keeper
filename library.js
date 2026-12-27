import { get, put, all } from './db.js';

const $ = (s) => document.querySelector(s);
const PAGE = 60;
let tweets = [], list = [], shown = 0, urls = [];

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) if (k != null) n.append(k);
  return n;
}
const fmt = (ms) => ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

function linkify(text) {
  const frag = document.createDocumentFragment();
  text.split(/(https?:\/\/\S+)/g).forEach((part, i) =>
    frag.append(i % 2 ? el('a', { href: part, textContent: part, target: '_blank', rel: 'noopener noreferrer' }) : document.createTextNode(part)));
  return frag;
}

async function card(t) {
  const a = el('article', { className: t.status === 'gone' ? 'gone' : '' });
  let who;
  if (t.author && (t.author.handle || t.author.name)) {
    who = el('span', {}, el('strong', { textContent: t.author.name || '' }), ' ');
    if (t.author.handle) {
      const hb = el('button', { className: 'linkbtn', textContent: '@' + t.author.handle, title: 'Show everything saved from this account' });
      hb.addEventListener('click', () => { $('#q').value = 'from:' + t.author.handle; render(true); window.scrollTo(0, 0); });
      who.append(hb);
    }
  } else who = el('span', { textContent: 'Unknown author' });
  a.append(el('div', { className: 'who' }, who, el('span', { textContent: fmt(t.createdAt) })));

  if (t.status === 'gone') {
    const flag = el('div', { className: 'flag' });
    const rm = el('button', { className: 'x', textContent: '×', title: 'Remove this flag (the tweet is still on X)' });
    rm.setAttribute('aria-label', 'Remove the No longer on X flag');
    const note = t.goneAt ? el('div', { className: 'note', textContent: 'Noticed on ' + fmt(t.goneAt) + '. This is your saved copy.' }) : null;
    flag.append(el('span', { className: 'badge', textContent: 'No longer on X' }), rm);
    rm.addEventListener('click', async () => {
      const fresh = await get('tweets', t.id);
      fresh.status = 'ok'; fresh.ignoreGone = true; delete fresh.goneAt;
      await put('tweets', fresh);
      t.status = 'ok'; t.ignoreGone = true; delete t.goneAt;
      flag.remove(); if (note) note.remove(); a.classList.remove('gone');
    });
    a.append(flag);
    if (note) a.append(note);
  }
  if (t.note) a.append(el('div', { className: 'note', textContent: t.note }));
  if (t.text) a.append(el('div', { className: 'text' }, linkify(t.text)));

  if (t.quoted) {
    a.append(el('div', { className: 'quote' },
      el('div', { className: 'note', textContent: 'Quoted @' + (t.quoted.author && t.quoted.author.handle || 'unknown') }),
      el('div', {}, linkify(t.quoted.text || ''))));
  }

  const mediaBox = el('div', { className: 'media' });
  for (const m of t.media || []) {
    const rec = await get('media', m.key);
    if (rec && rec.blob) {
      const u = URL.createObjectURL(rec.blob); urls.push(u);
      mediaBox.append(m.kind === 'photo'
        ? el('img', { src: u, loading: 'lazy', alt: '' })
        : el('video', { src: u, controls: true, preload: 'metadata', loop: m.kind === 'gif', muted: m.kind === 'gif' }));
    } else {
      mediaBox.append(el('div', { className: 'note', textContent: `A ${m.kind} was not saved (${rec ? rec.status : 'missing'}${rec && rec.error ? ': ' + rec.error : ''}).` }));
    }
  }
  a.append(mediaBox);

  a.append(tagRow(t));
  a.append(el('div', { className: 'foot' },
    el('a', { href: t.url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open on X' }),
    el('span', { textContent: 'Saved ' + fmt(t.savedAt) }),
    t.source === 'page' ? el('span', { textContent: 'Saved from page view', title: 'Text and images only; videos can be missing' }) : null,
    el('span', { textContent: (t.accounts || []).join(', ') })));
  return a;
}

function filtered() {
  const q = $('#q').value.trim().toLowerCase();
  const f = $('#filter').value, acc = $('#acct').value, tg = $('#tagf').value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return tweets.filter(t => {
    if (f === 'gone' && t.status !== 'gone') return false;
    if (f === 'untagged' && (t.tags || []).length) return false;
    if (f === 'media' && !(t.media && t.media.length)) return false;
    if (acc && !(t.accounts || []).includes(acc)) return false;
    const tags = t.tags || [];
    for (const term of tg) {                       // every term must match (AND)
      if (term.startsWith('group:')) {
        const gn = term.slice(6).trim();
        if (!tags.some(g => groupOf(g).toLowerCase() === gn)) return false;
        continue;
      }
      if (knownTags.has(term)) { if (!tags.some(g => g.toLowerCase() === term)) return false; }
      else if (!tags.some(g => g.toLowerCase().includes(term))) return false;
    }
    if (!q) return true;
    const im = /^id:(\d+)$/.exec(q);
    if (im) return t.id === im[1];
    const fm = /^from:@?(\S+)$/.exec(q);
    if (fm) return ((t.author && t.author.handle) || '').toLowerCase() === fm[1];
    const hay = [tags.join(' '), t.text, t.author && t.author.handle, t.author && t.author.name, t.quoted && t.quoted.text].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

async function render(reset = true) {
  const grid = $('#grid');
  if (reset) {
    urls.forEach(URL.revokeObjectURL); urls = [];
    grid.replaceChildren(); shown = 0; list = filtered();
    if ($('#sortby').value === 'saved') list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    $('#count').textContent = `${list.length} of ${tweets.length}`;
    updateBulkBar().catch(() => {});
    if (!list.length) grid.append(el('p', { className: 'empty', textContent: tweets.length ? (/^id:/.test($('#q').value.trim()) ? 'No saved tweet with that id is in the database.' : 'Nothing matches these filters.') : 'Nothing saved yet. Open x.com/i/bookmarks and use the extension button to start.' }));
  }
  const next = list.slice(shown, shown + PAGE);
  for (const t of next) {
    try { grid.append(await card(t)); }
    catch (e) { grid.append(el('article', { className: 'gone' }, el('div', { className: 'note', textContent: 'Could not show saved tweet ' + t.id + ': ' + ((e && e.message) || e) }))); }
  }
  shown += next.length;
  $('#more').hidden = shown >= list.length;
}

/* ---------- export ---------- */
const stripMedia = (t) => ({ ...t });
function saveBlob(blob, name) {
  const u = URL.createObjectURL(blob);
  el('a', { href: u, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(u), 30000);
}

function download(url, filename) {
  return new Promise((resolve) => {
    chrome.downloads.download({ url, filename, conflictAction: 'overwrite' }, (id) => {
      if (id === undefined) return resolve();
      const done = (d) => { if (d.id === id && d.state && d.state.current !== 'in_progress') { chrome.downloads.onChanged.removeListener(done); resolve(); } };
      chrome.downloads.onChanged.addListener(done);
      chrome.downloads.search({ id }, (r) => { if (r[0] && r[0].state !== 'in_progress') { chrome.downloads.onChanged.removeListener(done); resolve(); } });
    });
  });
}

const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const VIEWER_CSS = String.raw`
:root{--ink:#14202b;--paper:#eef1f3;--card:#fbfcfc;--line:#cbd3d9;--accent:#1f6f8b;--bad:#b3261e;--mute:#5b6b78;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--ink:#e6edf2;--paper:#0f1418;--card:#171e24;--line:#2c3640;--accent:#6bb7d1;--bad:#ff8a80;--mute:#93a3b0}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--paper);border-bottom:1px solid var(--line);padding:14px 20px 10px}
h1{margin:0 0 10px;font:600 20px/1.2 Georgia,serif}h1 small{font:400 14px system-ui,sans-serif;color:var(--mute);margin-left:8px}
.tools{display:flex;flex-wrap:wrap;gap:8px}.tools input{flex:1 1 240px}
input,select,button{padding:7px 10px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:inherit;font:inherit}
button{cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
main{columns:340px;column-gap:14px;padding:16px 20px}
article{break-inside:avoid;background:var(--card);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:4px;padding:12px 14px;margin:0 0 14px}
article.gone{border-left-color:var(--bad)}
.who{display:flex;justify-content:space-between;gap:8px;font-size:13px;color:var(--mute)}.who strong{color:var(--ink)}
.text{font:16px/1.5 Georgia,serif;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}.text a,.foot a{color:var(--accent)}
.quote{border:1px solid var(--line);border-radius:4px;padding:8px 10px;margin:8px 0;font-size:14px}
.media img,.media video{width:100%;border-radius:3px;margin-top:6px;display:block}
.badge{display:inline-block;font-size:12px;font-weight:600;color:var(--bad);border:1px solid var(--bad);border-radius:3px;padding:0 6px;margin-bottom:6px}
.note{font-size:13px;color:var(--mute)}.foot{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:8px;font-size:13px;color:var(--mute)}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.chip{font-size:12px;border:1px solid var(--accent);color:var(--accent);background:transparent;border-radius:3px;padding:0 7px}
.empty{padding:40px 20px;color:var(--mute)}.more{text-align:center;padding-bottom:30px}
#tagf{flex:0 1 230px}.grouphead{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 8px 2px;border-top:1px solid var(--line);margin-top:4px}.grouphead .note{margin-right:auto}.grouphead button{padding:2px 8px;font-size:12px}.addbox{display:flex;align-items:center;gap:4px;font-size:13px;white-space:nowrap}.addbox input{padding:0}
dialog{width:min(520px,92vw);max-height:82vh;padding:0;border:1px solid var(--line);border-radius:6px;background:var(--paper);color:inherit}
dialog::backdrop{background:rgba(0,0,0,.5)}.dlg{display:flex;flex-direction:column;max-height:82vh}
.dlghead{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid var(--line)}.dlghead h2{margin:0;font:600 18px Georgia,serif}
.dlgtools{display:flex;gap:8px;padding:10px 16px 4px}.dlgtools input{flex:1}.dlgsum{padding:2px 16px 6px;color:var(--mute);font-size:13px}
#tagbox{list-style:none;margin:0;padding:0 8px 12px;overflow:auto}#tagbox li{padding:2px 8px}
.tagname{width:100%;text-align:left;border-color:transparent;background:transparent}.tagname:hover{border-color:var(--accent)}.tagname span{color:var(--mute);margin-left:8px}
`;

const VIEWER_JS = String.raw`
(function () {
  var DATA = JSON.parse(document.getElementById('data').textContent);
  DATA.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
  var PAGE = 60, list = [], shown = 0;
  function $(s) { return document.querySelector(s); }
  function el(tag, props) {
    var n = document.createElement(tag);
    if (props) Object.assign(n, props);
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) n.append(arguments[i]);
    return n;
  }
  function fmt(ms) { return ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : ''; }
  function linkify(text) {
    var f = document.createDocumentFragment();
    String(text || '').split(/(https?:\/\/\S+)/g).forEach(function (p, i) {
      f.append(i % 2 ? el('a', { href: p, textContent: p, target: '_blank', rel: 'noopener noreferrer' }) : document.createTextNode(p));
    });
    return f;
  }
  function uniq(getter) {
    var m = {};
    DATA.forEach(function (t) { (getter(t) || []).forEach(function (g) { if (!m[g.toLowerCase()]) m[g.toLowerCase()] = g; }); });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return a.localeCompare(b); });
  }
  var counts = {};
  DATA.forEach(function (t) { (t.tags || []).forEach(function (g) { var k = g.toLowerCase(); if (!counts[k]) counts[k] = { name: g, count: 0 }; counts[k].count++; }); });
  var tagList = Object.keys(counts).map(function (k) { return counts[k]; });
  var tagGroup = {};
  DATA.forEach(function (t) { var gs = t.groups || {}; Object.keys(gs).forEach(function (k) { tagGroup[k.toLowerCase()] = gs[k]; }); });
  var groupNames = {};
  tagList.forEach(function (x) { var g = tagGroup[x.name.toLowerCase()]; if (g) groupNames[g] = 1; });
  Object.keys(groupNames).sort().forEach(function (g) { $('#tl').append(el('option', { value: 'group:' + g })); });
  tagList.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (x) { $('#tl').append(el('option', { value: x.name })); });
  uniq(function (t) { return t.accounts; }).forEach(function (g) { $('#acct').append(el('option', { value: g, textContent: g })); });

  function has(arr, v) { return (arr || []).some(function (g) { return g.toLowerCase() === v.toLowerCase(); }); }
  function filtered() {
    var q = $('#q').value.trim().toLowerCase(), f = $('#filter').value, tg = $('#tagf').value.split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean), ac = $('#acct').value;
    return DATA.filter(function (t) {
      if (f === 'gone' && t.status !== 'gone') return false;
      if (f === 'untagged' && (t.tags || []).length) return false;
      if (f === 'media' && !(t.media && t.media.length)) return false;
      if (ac && !has(t.accounts, ac)) return false;
      var tags = t.tags || [];
      for (var i = 0; i < tg.length; i++) {
        var term = tg[i];
        if (term.indexOf('group:') === 0) {
          var gn = term.slice(6).trim();
          if (!tags.some(function (g) { return (tagGroup[g.toLowerCase()] || '').toLowerCase() === gn; })) return false;
          continue;
        }
        if (counts[term]) { if (!has(tags, term)) return false; }
        else if (!tags.some(function (g) { return g.toLowerCase().indexOf(term) !== -1; })) return false;
      }
      if (!q) return true;
      var fm = /^from:@?(\S+)$/.exec(q);
      if (fm) return ((t.author && t.author.handle) || '').toLowerCase() === fm[1];
      var hay = [tags.join(' '), t.text, t.author && t.author.handle, t.author && t.author.name, t.quoted && t.quoted.text].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }

  function card(t) {
    var a = el('article', { className: t.status === 'gone' ? 'gone' : '' });
    var au = t.author;
    var who = (au && (au.handle || au.name))
      ? el('span', {}, el('strong', { textContent: au.name || '' }), ' @' + (au.handle || 'unknown'))
      : el('span', { textContent: 'Unknown author' });
    a.append(el('div', { className: 'who' }, who, el('span', { textContent: fmt(t.createdAt) })));
    if (t.status === 'gone') {
      a.append(el('div', { className: 'badge', textContent: 'No longer on X' }));
      if (t.goneAt) a.append(el('div', { className: 'note', textContent: 'Noticed on ' + fmt(t.goneAt) + '. This is the saved copy.' }));
    }
    if (t.note) a.append(el('div', { className: 'note', textContent: t.note }));
    if (t.text) a.append(el('div', { className: 'text' }, linkify(t.text)));
    if (t.quoted) {
      a.append(el('div', { className: 'quote' },
        el('div', { className: 'note', textContent: 'Quoted @' + ((t.quoted.author && t.quoted.author.handle) || 'unknown') }),
        el('div', {}, linkify(t.quoted.text || ''))));
    }
    var box = el('div', { className: 'media' });
    (t.media || []).forEach(function (m) {
      if (!m.saved) { box.append(el('div', { className: 'note', textContent: 'A ' + m.kind + ' was not saved.' })); return; }
      var src = 'media/' + m.key + '.' + m.ext;
      box.append(m.kind === 'photo'
        ? el('img', { src: src, loading: 'lazy', alt: '' })
        : el('video', { src: src, controls: true, preload: 'metadata', loop: m.kind === 'gif', muted: m.kind === 'gif' }));
    });
    a.append(box);
    if (t.tags && t.tags.length) {
      var row = el('div', { className: 'tags' });
      t.tags.forEach(function (g) {
        var c = el('button', { className: 'chip', textContent: g, title: 'Show only this tag' });
        c.addEventListener('click', function () { $('#tagf').value = g; render(true); window.scrollTo(0, 0); });
        row.append(c);
      });
      a.append(row);
    }
    a.append(el('div', { className: 'foot' },
      el('a', { href: t.url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open on X' }),
      el('span', { textContent: 'Saved ' + fmt(t.savedAt) }),
      el('span', { textContent: (t.accounts || []).join(', ') })));
    return a;
  }

  function render(reset) {
    var grid = $('#grid');
    if (reset) {
      grid.replaceChildren(); shown = 0; list = filtered();
      $('#count').textContent = list.length + ' of ' + DATA.length;
      if (!list.length) grid.append(el('p', { className: 'empty', textContent: 'Nothing matches these filters.' }));
    }
    list.slice(shown, shown + PAGE).forEach(function (t) { grid.append(card(t)); });
    shown = Math.min(list.length, shown + PAGE);
    $('#more').hidden = shown >= list.length;
  }
  ['#q', '#filter', '#acct', '#tagf'].forEach(function (s) { $(s).addEventListener('input', function () { render(true); }); });
  $('#more').addEventListener('click', function () { render(false); });
  function setTag(name, add) {
    var cur = $('#tagf').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (add && cur.length) {
      if (!has(cur, name)) cur.push(name);
      $('#tagf').value = cur.join(', ');
    } else $('#tagf').value = name;
  }
  function tagDialog() {
    var q = $('#tagsearch').value.trim().toLowerCase(), byCount = $('#tagsort').value === 'count';
    var sections = {};
    tagList.forEach(function (x) {
      var g = tagGroup[x.name.toLowerCase()] || '';
      if (q && x.name.toLowerCase().indexOf(q) === -1 && g.toLowerCase().indexOf(q) === -1) return;
      (sections[g] = sections[g] || []).push(x);
    });
    var names = Object.keys(sections).sort(function (a, b) { if (!a) return 1; if (!b) return -1; return a.localeCompare(b); });
    var ul = $('#tagbox'); ul.replaceChildren();
    var total = 0, rows = 0;
    names.forEach(function (g) {
      var arr = sections[g];
      arr.sort(byCount ? function (a, b) { return b.count - a.count || a.name.localeCompare(b.name); } : function (a, b) { return a.name.localeCompare(b.name); });
      total += arr.length;
      var head = el('li', { className: 'grouphead' }, el('strong', { textContent: g || 'Ungrouped' }), el('span', { className: 'note', textContent: arr.length + (arr.length === 1 ? ' tag' : ' tags') }));
      if (g) {
        var gb = el('button', { textContent: 'Show tweets' });
        gb.addEventListener('click', function () { setTag('group:' + g, $('#tagadd').checked); $('#tagdlg').close(); render(true); window.scrollTo(0, 0); });
        head.append(gb);
      }
      ul.append(head);
      arr.forEach(function (x) {
        if (rows >= 500) return;
        rows++;
        var b = el('button', { className: 'tagname' }, x.name, el('span', { textContent: x.count }));
        b.addEventListener('click', function () { setTag(x.name, $('#tagadd').checked); $('#tagdlg').close(); render(true); window.scrollTo(0, 0); });
        ul.append(el('li', {}, b));
      });
    });
    $('#tagsum').textContent = total + (total === 1 ? ' tag' : ' tags') + (total > 500 ? ' (first 500 shown, search to narrow)' : '');
  }
  $('#tagsBtn').addEventListener('click', function () { tagDialog(); $('#tagdlg').showModal(); });
  $('#tagclose').addEventListener('click', function () { $('#tagdlg').close(); });
  $('#tagsearch').addEventListener('input', tagDialog);
  $('#tagsort').addEventListener('input', tagDialog);
  render(true);
})();
`;

function buildStandaloneHtml(items) {
  const slim = items.map(t => ({
    id: t.id, url: t.url, text: t.text, author: t.author, createdAt: t.createdAt, savedAt: t.savedAt,
    status: t.status, goneAt: t.goneAt, note: t.note, quoted: t.quoted, accounts: t.accounts, tags: t.tags || [], groups: t.groups || {},
    media: (t.media || []).map(m => ({ key: m.key, kind: m.kind, ext: m.ext, saved: !!m.saved }))
  }));
  const data = JSON.stringify(slim).replace(/</g, '\\u003c');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>X bookmarks backup</title><style>' + VIEWER_CSS + '</style></head><body>' +
    '<header><h1>X bookmarks backup <small id="count"></small></h1><div class="tools">' +
    '<input id="q" type="search" placeholder="Search text, @handle, tag…" aria-label="Search">' +
    '<select id="filter" aria-label="Filter"><option value="all">Everything</option><option value="gone">No longer on X</option><option value="media">Has images or video</option><option value="untagged">Untagged</option></select>' +
    '<input id="tagf" type="search" list="tl" placeholder="Tag(s), comma-separated" title="Several tags separated by commas show only tweets with all of them" aria-label="Filter by tag"><datalist id="tl"></datalist><button id="tagsBtn">Tags…</button>' +
    '<select id="acct" aria-label="Account"><option value="">All accounts</option></select>' +
    '</div></header><dialog id="tagdlg"><div class="dlg"><div class="dlghead"><h2>Tags</h2><button id="tagclose">Close</button></div><div class="dlgtools"><input id="tagsearch" type="search" placeholder="Search tags…" aria-label="Search tags"><select id="tagsort" aria-label="Sort"><option value="count">Most used</option><option value="az">A–Z</option></select><label class="addbox"><input type="checkbox" id="tagadd"> Add to filter</label></div><div class="dlgsum" id="tagsum"></div><ul id="tagbox"></ul></div></dialog><main id="grid"></main><div class="more"><button id="more" hidden>Show more</button></div>' +
    '<script id="data" type="application/json">' + data + '</script><script>' + VIEWER_JS + '</script></body></html>';
}

async function exportFolder() {
  const btn = $('#expFolder'); btn.disabled = true;
  const root = 'X-Bookmarks-Backup';
  const items = JSON.parse(JSON.stringify(tweets.map(decorate)));
  let n = 0, total = items.reduce((s, t) => s + (t.media || []).length, 0);
  for (const t of items) {
    for (const m of t.media || []) {
      const rec = await get('media', m.key);
      m.saved = !!(rec && rec.blob);
      if (m.saved) {
        const u = URL.createObjectURL(rec.blob);
        await download(u, `${root}/media/${m.key}.${m.ext}`);
        URL.revokeObjectURL(u);
      }
      $('#status').textContent = `Exporting media ${++n} of ${total}…`;
    }
  }
  const j = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
  await download(j, `${root}/bookmarks.json`);
  const h = URL.createObjectURL(new Blob([buildStandaloneHtml(items)], { type: 'text/html' }));
  await download(h, `${root}/index.html`);
  $('#status').textContent = `Done. Saved to your Downloads folder in "${root}". Open index.html to browse it without the extension.`;
  btn.disabled = false;
}


/* ---------- import ---------- */
async function importBackup(files) {
  const arr = [...files];
  const jf = arr.find(f => (f.webkitRelativePath || f.name).split('/').pop() === 'bookmarks.json') || arr.find(f => /\.json$/i.test(f.name));
  if (!jf) { $('#status').textContent = 'No bookmarks.json found. Pick the X-Bookmarks-Backup folder (or a JSON file).'; return; }
  let items;
  try { items = JSON.parse(await jf.text()); } catch (e) { $('#status').textContent = 'That JSON file could not be read.'; return; }
  if (!Array.isArray(items)) { $('#status').textContent = 'That file does not look like a bookmarks export.'; return; }

  const mediaFiles = new Map();
  for (const f of arr) if ((f.webkitRelativePath || '').includes('/media/')) mediaFiles.set(f.name, f);

  let n = 0, added = 0, restored = 0, queued = 0, groupsChanged = false;
  for (const t of items) {
    if (!t || !t.id) continue;
    t.media = (t.media || []).map(({ saved, ...m }) => m);
    t.tags = (t.tags || []).map(g => String(g).replace(/,/g, ' ').trim()).filter(Boolean);
    for (const [tag, grp] of Object.entries(t.groups || {})) {
      const gname = cleanGroup(grp);
      if (gname && !groupOf(tag)) { setGroup(tag, gname); groupsChanged = true; }
    }
    delete t.groups;
    const ex = await get('tweets', t.id);
    if (!ex) { await put('tweets', t); added++; }
    else {
      let changed = false;
      const mergedTags = [...(ex.tags || [])];
      for (const g of t.tags || []) if (!mergedTags.some(x => x.toLowerCase() === g.toLowerCase())) { mergedTags.push(g); changed = true; }
      for (const a of t.accounts || []) if (!ex.accounts.includes(a)) { ex.accounts.push(a); changed = true; }
      if (!ex.text && t.text) { Object.assign(ex, t, { accounts: ex.accounts }); changed = true; }
      else if (t.status === 'gone' && ex.status !== 'gone' && !ex.ignoreGone && !t.ignoreGone) { ex.status = 'gone'; ex.goneAt = t.goneAt || Date.now(); changed = true; }
      ex.tags = mergedTags;
      if (changed) await put('tweets', ex);
    }
    for (const m of t.media) {
      const have = await get('media', m.key);
      if (have && have.blob) continue;
      const file = mediaFiles.get(`${m.key}.${m.ext}`);
      if (file) {
        await put('media', { key: m.key, tweetId: t.id, kind: m.kind, ext: m.ext, url: m.url, status: 'done', tries: 0, blob: file.slice(0, file.size, file.type), size: file.size, mime: file.type, error: null });
        restored++;
      } else {
        await put('media', { key: m.key, tweetId: t.id, kind: m.kind, ext: m.ext, url: m.url, status: m.url ? 'pending' : 'failed', tries: 0, blob: null, error: m.url ? null : (m.kind === 'photo' ? 'no picture address found in the data' : 'no downloadable video variant') });
        if (m.url) queued++;
      }
    }
    if (++n % 25 === 0) $('#status').textContent = `Importing… ${n} of ${items.length}`;
  }
  if (groupsChanged) await saveGroups();
  chrome.runtime.sendMessage({ type: 'process' }).catch(() => {});
  $('#status').textContent = `Import finished: ${added} new tweets, ${restored} files restored` +
    (queued ? `, ${queued} files re-downloading from X in the background.` : '.');
  await reload();
}

async function reload() {
  tweets = (await all('tweets')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const sel = $('#acct'), cur = sel.value;
  sel.replaceChildren(el('option', { value: '', textContent: 'All accounts' }));
  for (const a of [...new Set(tweets.flatMap(t => t.accounts || []))].sort()) sel.append(el('option', { value: a, textContent: a }));
  sel.value = cur;
  refreshTagFilter();
  await render(true);
}


/* ---------- incremental backup into a folder you choose ---------- */
function metaDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('obk-meta', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kvGet(k) {
  const d = await metaDb();
  return new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
async function kvSet(k, v) {
  const d = await metaDb();
  return new Promise((res, rej) => { const q = d.transaction('kv', 'readwrite').objectStore('kv').put(v, k); q.onsuccess = () => res(); q.onerror = () => rej(q.error); });
}
const pickFolder = async () => {
  const h = await window.showDirectoryPicker({ mode: 'readwrite', id: 'obk-backup' });
  await kvSet('backupDir', h);
  return h;
};
async function getFolder(forceNew) {
  if (forceNew) return pickFolder();
  const h = await kvGet('backupDir');
  if (!h) return pickFolder();
  let perm = await h.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') perm = await h.requestPermission({ mode: 'readwrite' });
  return perm === 'granted' ? h : pickFolder();
}
async function writeFile(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}

async function updateFolder(forceNew) {
  if (!window.showDirectoryPicker) {
    $('#status').textContent = 'This browser has folder access turned off (Brave does this by default). Use "Export full backup to Downloads" instead.';
    return;
  }
  const btns = [$('#updFolder'), $('#chgFolder')];
  btns.forEach(b => b.disabled = true);
  try {
    const root = await getFolder(forceNew);
    const mediaDir = await root.getDirectoryHandle('media', { create: true });
    const have = new Set();
    for await (const [name] of mediaDir.entries()) have.add(name);

    const items = (await all('tweets')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map(decorate);
    let wrote = 0, had = 0, notSaved = 0;
    for (const t of items) {
      for (const m of t.media || []) {
        const name = `${m.key}.${m.ext}`;
        const rec = await get('media', m.key);
        m.saved = !!(rec && rec.blob);
        if (!m.saved) { notSaved++; continue; }
        if (have.has(name)) { had++; continue; }
        await writeFile(mediaDir, name, rec.blob);
        have.add(name); wrote++;
        if (wrote % 10 === 0) $('#status').textContent = `Updating "${root.name}"… ${wrote} new files written`;
      }
    }
    await writeFile(root, 'bookmarks.json', JSON.stringify(items, null, 2));
    await writeFile(root, 'index.html', buildStandaloneHtml(items));
    $('#status').textContent = `Backup folder "${root.name}" is up to date: ${wrote} new files written, ${had} already there, ${items.length} tweets listed.` +
      (notSaved ? ` ${notSaved} images/videos are not downloaded yet, so they will be added next time.` : '');
  } catch (e) {
    $('#status').textContent = e && e.name === 'AbortError' ? 'Cancelled.' : 'Backup failed: ' + (e && e.message || e);
  } finally { btns.forEach(b => b.disabled = false); }
}


/* ---------- tags ---------- */
async function changeTags(t, fn) {
  const fresh = await get('tweets', t.id);        // re-read so we never overwrite a background update
  fresh.tags = fn(fresh.tags || []);
  await put('tweets', fresh);
  t.tags = fresh.tags;
}

function tagRow(t) {
  const row = el('div', { className: 'tags' });
  const list = el('span', { className: 'taglist' });
  const input = el('input', { className: 'taginput', placeholder: '+ tag', maxLength: 40 });
  input.setAttribute('list', 'alltags');
  input.setAttribute('aria-label', 'Add a tag');

  const draw = () => {
    list.replaceChildren();
    for (const tag of t.tags || []) {
      const x = el('button', { className: 'x', textContent: '×', title: 'Remove tag' });
      x.setAttribute('aria-label', 'Remove tag ' + tag);
      x.addEventListener('click', async () => {
        await changeTags(t, tags => tags.filter(g => g.toLowerCase() !== tag.toLowerCase()));
        draw(); refreshTagFilter();
      });
      list.append(el('span', { className: 'chip', title: groupOf(tag) ? 'Group: ' + groupOf(tag) : '' }, tag, x));
    }
  };
  input.addEventListener('keydown', async (e) => {
    if (e.key === ',') { e.preventDefault(); return; }
    if (e.key !== 'Enter') return;
    const v = input.value.replace(/,/g, ' ').trim();
    if (!v) return;
    input.value = '';
    await changeTags(t, tags => tags.some(g => g.toLowerCase() === v.toLowerCase()) ? tags : [...tags, v]);
    draw(); refreshTagFilter();
  });
  input.addEventListener('input', () => { if (input.value.includes(',')) input.value = input.value.replace(/,/g, ''); });
  draw();
  row.append(list, input);
  return row;
}


/* ---------- tag browser ---------- */
let knownTags = new Set();

function tagCounts() {
  const m = new Map();
  for (const t of tweets) for (const g of t.tags || []) {
    const k = g.toLowerCase(), e = m.get(k);
    if (e) e.count++; else m.set(k, { name: g, count: 1 });
  }
  return [...m.values()];
}

/* ---------- tag groups (each tag belongs to at most one group) ---------- */
let tagGroups = {};       // lowercase tag -> group name
let lastGroup = '';

const groupOf = (tag) => tagGroups[String(tag).toLowerCase()] || '';
const groupList = () => [...new Set(Object.values(tagGroups))].sort((a, b) => a.localeCompare(b));

function cleanGroup(raw, except) {
  const g = String(raw || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!g) return '';
  const same = groupList().find(x => x.toLowerCase() === g.toLowerCase() && (!except || x.toLowerCase() !== except.toLowerCase()));
  return same || g;
}

async function saveGroups() {
  await kvSet('tagGroups', tagGroups);
  await kvSet('lastGroup', lastGroup);
}

function setGroup(tag, group) {
  const k = String(tag).toLowerCase();
  if (group) tagGroups[k] = group; else delete tagGroups[k];
}

function moveGroupMapping(oldName, newName) {
  const o = oldName.toLowerCase(), n = newName.toLowerCase();
  if (o === n || !tagGroups[o]) return;
  if (!tagGroups[n]) tagGroups[n] = tagGroups[o];
  delete tagGroups[o];
}

// Exports carry each tweet's groups so bookmarks.json stays a plain array and old files keep working.
function decorate(t) {
  const groups = {};
  for (const tag of t.tags || []) { const g = groupOf(tag); if (g) groups[tag] = g; }
  return Object.keys(groups).length ? { ...t, groups } : { ...t };
}

function groupHint() {
  const ex = groupList();
  return ex.length ? `\n\nExisting groups: ${ex.slice(0, 8).join(', ')}${ex.length > 8 ? ', …' : ''}` : '';
}

async function offerGroup(name) {
  const raw = prompt(`Put the tag "${name}" in a group? Type a group name, or leave empty to skip.${groupHint()}`, lastGroup);
  const g = cleanGroup(raw);
  if (!g) return;
  setGroup(name, g);
  lastGroup = g;
  await saveGroups();
  refreshTagFilter();
}

async function moveTagsToGroup(names) {
  if (!names.length) return;
  const raw = prompt(`Move ${plural(names.length, 'tag')} to which group? Leave empty to take them out of any group.${groupHint()}`, lastGroup);
  if (raw === null) return;
  const g = cleanGroup(raw);
  if (!confirm(g ? `Move ${plural(names.length, 'tag')} to the group "${g}"?` : `Take ${plural(names.length, 'tag')} out of their groups?`)) return;
  for (const n of names) setGroup(n, g);
  if (g) lastGroup = g;
  await saveGroups();
  selectedTags.clear();
  refreshTagFilter();
  renderTagList();
}

async function renameGroup(old) {
  const raw = prompt(`Rename group "${old}" to (an existing group's name merges them):`, old);
  if (raw === null) return;
  const nn = cleanGroup(raw, old);
  if (!nn || nn === old) return;
  const lo = old.toLowerCase();
  for (const k of Object.keys(tagGroups)) if (tagGroups[k].toLowerCase() === lo) tagGroups[k] = nn;
  dropFromTagFilter('group:' + old);
  await saveGroups();
  refreshTagFilter();
  renderTagList();
  await render(true);
}

async function ungroup(name) {
  const lo = name.toLowerCase();
  const keys = Object.keys(tagGroups).filter(k => tagGroups[k].toLowerCase() === lo);
  if (!confirm(`Take ${plural(keys.length, 'tag')} out of the group "${name}"? The tags and tweets stay.`)) return;
  for (const k of keys) delete tagGroups[k];
  dropFromTagFilter('group:' + name);
  await saveGroups();
  refreshTagFilter();
  renderTagList();
  await render(true);
}

/* ---------- tag page (grouped) ---------- */
const selectedTags = new Set();
const collapsedGroups = new Set();
let shownTagNames = [];

function refreshTagFilter() {
  const c = tagCounts().sort((a, b) => a.name.localeCompare(b.name));
  knownTags = new Set(c.map(x => x.name.toLowerCase()));
  const groups = [...new Set(c.map(x => groupOf(x.name)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  $('#alltags').replaceChildren(...groups.map(g => el('option', { value: 'group:' + g })), ...c.map(x => el('option', { value: x.name })));
}

function renderTagList() {
  const q = $('#tagsearch').value.trim().toLowerCase();
  const byCount = $('#tagsort').value === 'count';
  const sections = new Map();
  let total = 0;
  for (const x of tagCounts()) {
    const g = groupOf(x.name);
    if (q && !x.name.toLowerCase().includes(q) && !g.toLowerCase().includes(q)) continue;
    if (!sections.has(g)) sections.set(g, []);
    sections.get(g).push(x);
    total++;
  }
  shownTagNames = [...sections.values()].flat().map(x => x.name);
  const order = [...sections.keys()].sort((a, b) => !a ? 1 : !b ? -1 : a.localeCompare(b));
  const ul = $('#taglistbox');
  ul.replaceChildren();
  let rows = 0;
  for (const g of order) {
    const arr = sections.get(g);
    arr.sort(byCount ? (a, b) => b.count - a.count || a.name.localeCompare(b.name) : (a, b) => a.name.localeCompare(b.name));
    const collapsed = collapsedGroups.has(g) && !q;           // searching always expands
    const head = el('li', { className: 'grouphead' });
    const tog = el('button', { className: 'x', textContent: collapsed ? '▸' : '▾', title: collapsed ? 'Expand' : 'Collapse' });
    tog.setAttribute('aria-label', (collapsed ? 'Expand ' : 'Collapse ') + (g || 'Ungrouped'));
    tog.addEventListener('click', () => { if (collapsed) collapsedGroups.delete(g); else collapsedGroups.add(g); renderTagList(); });
    head.append(tog, el('strong', { textContent: g || 'Ungrouped' }), el('span', { className: 'note', textContent: plural(arr.length, 'tag') }));
    if (g) {
      const show = el('button', { textContent: 'Show tweets', title: 'Tweets that have any tag in this group' });
      show.addEventListener('click', () => { setTagFilter('group:' + g, $('#tagadd').checked); $('#tagdlg').close(); render(true); window.scrollTo(0, 0); });
      const ren = el('button', { textContent: 'Rename group' });
      ren.addEventListener('click', () => renameGroup(g));
      const ung = el('button', { textContent: 'Ungroup' });
      ung.addEventListener('click', () => ungroup(g));
      head.append(show, ren, ung);
    }
    ul.append(head);
    if (collapsed) continue;
    for (const x of arr) {
      if (rows >= 500) break;
      rows++;
      const lo = x.name.toLowerCase();
      const cb = el('input', { type: 'checkbox', checked: selectedTags.has(lo) });
      cb.setAttribute('aria-label', 'Select tag ' + x.name);
      cb.addEventListener('change', () => { if (cb.checked) selectedTags.add(lo); else selectedTags.delete(lo); $('#tagMoveSel').disabled = !selectedTags.size; });
      const pick = el('button', { className: 'tagname', title: 'Show tweets with this tag' }, x.name, el('span', { textContent: x.count }));
      pick.addEventListener('click', () => { setTagFilter(x.name, $('#tagadd').checked); $('#tagdlg').close(); render(true); window.scrollTo(0, 0); });
      const grp = el('button', { textContent: 'Group…' });
      grp.addEventListener('click', () => moveTagsToGroup([x.name]));
      const ren = el('button', { textContent: 'Rename' });
      ren.addEventListener('click', () => renameTag(x.name));
      const del = el('button', { textContent: 'Delete' });
      del.addEventListener('click', () => deleteTag(x.name, x.count));
      ul.append(el('li', { className: 'tagrow' }, cb, pick, grp, ren, del));
    }
  }
  $('#tagsummary').textContent = plural(total, 'tag') + (total > 500 ? ' (first 500 rows shown, search to narrow)' : '');
  $('#tagMoveSel').disabled = !selectedTags.size;
  $('#tagMoveShown').disabled = !q || !total;
}

function setTagFilter(name, add) {
  const cur = $('#tagf').value.split(',').map(s => s.trim()).filter(Boolean);
  if (add && cur.length) {
    if (!cur.some(c => c.toLowerCase() === name.toLowerCase())) cur.push(name);
    $('#tagf').value = cur.join(', ');
  } else $('#tagf').value = name;
}

function dropFromTagFilter(name) {
  const lo = name.toLowerCase();
  $('#tagf').value = $('#tagf').value.split(',').map(s => s.trim()).filter(s => s && s.toLowerCase() !== lo).join(', ');
}

async function massEdit(hasTag, fn) {
  const targets = tweets.filter(hasTag);
  let n = 0;
  for (const t of targets) {
    await changeTags(t, fn);
    if (++n % 25 === 0) $('#tagsummary').textContent = `Updating ${n} of ${targets.length}…`;
  }
  refreshTagFilter();
  renderTagList();
  await render(true);
}

async function renameTag(old) {
  const nn = (prompt(`Rename tag "${old}" to (use an existing tag's name to merge them):`, old) || '').replace(/,/g, ' ').trim();
  if (!nn || nn === old) return;
  const lo = old.toLowerCase();
  dropFromTagFilter(old);
  moveGroupMapping(old, nn);
  await saveGroups();
  await massEdit(t => (t.tags || []).some(g => g.toLowerCase() === lo), tags => {
    const out = [];
    for (const g of tags) {
      const v = g.toLowerCase() === lo ? nn : g;
      if (!out.some(o => o.toLowerCase() === v.toLowerCase())) out.push(v);
    }
    return out;
  });
}

async function deleteTag(name, count) {
  if (!confirm(`Remove the tag "${name}" from ${count} tweet${count === 1 ? '' : 's'}? The tweets themselves stay.`)) return;
  const lo = name.toLowerCase();
  dropFromTagFilter(name);
  setGroup(name, '');
  await saveGroups();
  await massEdit(t => (t.tags || []).some(g => g.toLowerCase() === lo), tags => tags.filter(g => g.toLowerCase() !== lo));
}


/* ---------- bulk tagging (acts on the tweets currently shown) ---------- */
function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

async function updateBulkBar() {
  const n = list.length;
  $('#bulkinfo').textContent = plural(n, 'tweet') + ' shown';
  $('#bulkAdd').disabled = !n;
  $('#bulkRemove').disabled = !n;
  const last = await kvGet('lastBulk');
  $('#bulkUndo').hidden = !last;
  if (last) $('#bulkUndo').textContent = 'Undo: ' + last.label;
}

function firstExactTagInFilter() {
  return $('#tagf').value.split(',').map(s => s.trim()).find(s => knownTags.has(s.toLowerCase())) || '';
}

async function bulkTag(mode) {
  const targets = list.slice();                       // snapshot of what is shown right now
  if (!targets.length) return;
  const adding = mode === 'add';
  const raw = prompt(adding ? `Add which tag to these ${plural(targets.length, 'tweet')}?` : `Remove which tag from these ${plural(targets.length, 'tweet')}?`,
    adding ? '' : firstExactTagInFilter());
  const name = (raw || '').replace(/,/g, ' ').trim().slice(0, 40);
  if (!name) return;
  const lo = name.toLowerCase();
  const hasIt = (t) => (t.tags || []).some(g => g.toLowerCase() === lo);
  const affected = targets.filter(t => adding ? !hasIt(t) : hasIt(t));
  if (!affected.length) {
    $('#status').textContent = adding ? `All ${plural(targets.length, 'tweet')} shown already have "${name}".` : `None of the ${plural(targets.length, 'tweet')} shown have "${name}".`;
    return;
  }
  const everything = affected.length === tweets.length ? '\n\nThis is every saved tweet.' : '';
  if (!confirm(`${adding ? 'Add' : 'Remove'} the tag "${name}" ${adding ? 'to' : 'from'} ${plural(affected.length, 'tweet')}?${everything}\n\nYou can undo this afterwards with the Undo button.`)) return;

  const before = {};
  let n = 0;
  for (const t of affected) {
    before[t.id] = [...(t.tags || [])];
    await changeTags(t, adding ? (tags => [...tags, name]) : (tags => tags.filter(g => g.toLowerCase() !== lo)));
    if (++n % 25 === 0) $('#status').textContent = `Updating ${n} of ${affected.length}…`;
  }
  const label = `${adding ? 'added' : 'removed'} "${name}" ${adding ? 'to' : 'from'} ${plural(affected.length, 'tweet')}`;
  await kvSet('lastBulk', { label, before, at: Date.now() });
  refreshTagFilter();
  await render(true);
  if (adding && !groupOf(name)) await offerGroup(name);
  $('#status').textContent = `Done: ${label}.`;
}

async function undoBulk() {
  const last = await kvGet('lastBulk');
  if (!last) return;
  const ids = Object.keys(last.before);
  if (!confirm(`Undo: ${last.label}?\n\nThis puts the tags on those ${plural(ids.length, 'tweet')} back the way they were. Tag changes you made to those same tweets since then will be lost.`)) return;
  const byId = new Map(tweets.map(t => [t.id, t]));
  for (const id of ids) {
    const fresh = await get('tweets', id);
    if (!fresh) continue;
    fresh.tags = last.before[id];
    await put('tweets', fresh);
    const t = byId.get(id);
    if (t) t.tags = fresh.tags;
  }
  await kvSet('lastBulk', null);
  refreshTagFilter();
  await render(true);
  $('#status').textContent = `Undone: ${last.label}.`;
}

async function init() {
  ['#q', '#filter', '#acct', '#tagf', '#sortby'].forEach(s => $(s).addEventListener('input', () => render(true)));
  $('#more').addEventListener('click', () => render(false));
  $('#expJson').addEventListener('click', () => saveBlob(new Blob([JSON.stringify(tweets.map(decorate), null, 2)], { type: 'application/json' }), 'bookmarks.json'));
  $('#expFolder').addEventListener('click', exportFolder);
  $('#impFolder').addEventListener('click', () => $('#fileFolder').click());
  $('#impJson').addEventListener('click', () => $('#fileJson').click());
  $('#fileFolder').addEventListener('change', (e) => { importBackup(e.target.files); e.target.value = ''; });
  $('#fileJson').addEventListener('change', (e) => { importBackup(e.target.files); e.target.value = ''; });
  $('#updFolder').addEventListener('click', () => updateFolder(false));
  $('#chgFolder').addEventListener('click', () => updateFolder(true));
  $('#tagsBtn').addEventListener('click', () => { selectedTags.clear(); renderTagList(); $('#tagdlg').showModal(); });
  $('#tagclose').addEventListener('click', () => $('#tagdlg').close());
  $('#tagsearch').addEventListener('input', renderTagList);
  $('#tagsort').addEventListener('input', renderTagList);
  $('#bulkAdd').addEventListener('click', () => bulkTag('add'));
  $('#bulkRemove').addEventListener('click', () => bulkTag('remove'));
  $('#bulkUndo').addEventListener('click', undoBulk);
  $('#tagMoveSel').addEventListener('click', () => moveTagsToGroup(tagCounts().filter(x => selectedTags.has(x.name.toLowerCase())).map(x => x.name)));
  $('#tagMoveShown').addEventListener('click', () => moveTagsToGroup(shownTagNames.slice()));
  tagGroups = (await kvGet('tagGroups')) || {};
  lastGroup = (await kvGet('lastGroup')) || '';
  const hm = /#id=(\d+)/.exec(location.hash);
  if (hm) $('#q').value = 'id:' + hm[1];
  await reload();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    try { if ((await all('tweets')).length !== tweets.length) await reload(); } catch (e) {}
  });
}
init();
