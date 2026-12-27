(() => {
  if (window.__obkInjected) return;
  window.__obkInjected = true;

  const BM_RE = /\/graphql\/[^/]+\/([A-Za-z0-9_]*bookmark[A-Za-z0-9_]*)(\?|$)/i;   // any operation with "bookmark" in its name
  const OP_RE = /\/graphql\/[^/]+\/([A-Za-z0-9_]+)/;
  const opCounts = new Map();      // request name -> how many times (names only, to explain problems)
  const perfCounts = new Map();
  const API = /\/graphql\/|\/i\/api\//;      // X's API calls (any host)
  const origin = window.location.origin;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const emit = (url, body) => { try { window.postMessage({ __obk: true, url, body }, origin); } catch (e) {} };
  const status = (state, extra = {}) => { try { window.postMessage({ __obkStatus: { state, ...extra, at: Date.now() } }, origin); } catch (e) {} };

  let bmUrl = null;          // the bookmarks request URL the page itself made
  let bmReq = null;          // ...and how it made it: { method, body }
  let auth = null;           // request headers the page uses for X's API (same for every API call)
  let stopFlag = false, running = false;

  /* ---------- per-tweet requests: the History screen fetches tweets one at a time (TweetResultByRestId) ----------
     While the page reader is on, results for tweets that are actually visible on the Bookmarks screen are saved in full. */
  const hydrated = new Map();      // tweet id -> the result exactly as X sent it
  const emittedIds = new Set();
  const fullIds = new Set();        // ids whose data came from a per-tweet request: later, slimmer list copies must not replace it
  let readerOn = false, flushTimer = null;

  function bookmarksScreen() {
    if (!/^\/i\/(history|bookmarks)/.test(location.pathname)) return { ok: false };
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const sel = tabs.find(t => t.getAttribute('aria-selected') === 'true');
    return { ok: !tabs.length || !sel || /bookmark/i.test(sel.textContent || '') };
  }
  function visibleIds() {
    const s = new Set();
    document.querySelectorAll('article a[href*="/status/"]').forEach((a) => {
      const m = /\/status\/(\d+)/.exec(a.getAttribute('href') || '');
      if (m) s.add(m[1]);
    });
    return s;
  }
  function scheduleFlush() {
    if (!readerOn || flushTimer) return;
    flushTimer = setTimeout(() => { flushTimer = null; flushHydrated(); }, 700);
  }
  function flushHydrated() {
    if (!readerOn || !bookmarksScreen().ok) return;
    const vis = visibleIds();
    for (const [id, result] of hydrated) {
      if (!vis.has(id) || emittedIds.has(id)) continue;
      emittedIds.add(id);
      emit('hydrated:' + id, JSON.stringify({ data: { hydrated: { timeline: { instructions: [{ entries: [
        { entryId: 'tweet-' + id, content: { itemContent: { tweet_results: { result } } } }] }] } } } }));
    }
    pushDiag();
  }
  // Keep the full data of tweets seen in ANY timeline/detail response, so a click on "Save" can store them completely (video files too)
  function harvest(text) {
    if (!text || text.length > 3e6 || text.indexOf('rest_id') < 0) return;
    let json;
    try { json = JSON.parse(text); } catch (e) { return; }
    const found = [];
    (function walk(o, depth) {            // whole responses nest tweets deeper than findTweets looks
      if (!o || typeof o !== 'object' || depth > 24) return;
      if (isTweetLike(o)) { found.push(o); return; }
      for (const k in o) walk(o[k], depth + 1);
    })(json, 0);
    for (const t of found) {
      const inner = t.__typename === 'TweetWithVisibilityResults' && t.tweet ? t.tweet : t;
      if (inner && inner.rest_id && !fullIds.has(inner.rest_id)) hydrated.set(inner.rest_id, t);
    }
    while (hydrated.size > 800) hydrated.delete(hydrated.keys().next().value);
  }
  function emitFull(id) {
    const result = hydrated.get(id);
    if (!result) return;
    emit('hydrated:' + id, JSON.stringify({ data: { hydrated: { timeline: { instructions: [{ entries: [
      { entryId: 'tweet-' + id, content: { itemContent: { tweet_results: { result } } } }] }] } } } }));
  }
  function onTweetResult(text) {
    let json;
    try { json = JSON.parse(text); } catch (e) { return; }
    const d = json && json.data;
    let raw = d && ((d.tweetResult && d.tweetResult.result) || (d.tweet_result && d.tweet_result.result) || (d.tweet_results && d.tweet_results.result));
    if (!raw) raw = findTweets(json)[0];
    const r = raw && raw.__typename === 'TweetWithVisibilityResults' && raw.tweet ? raw.tweet : raw;
    const id = r && r.rest_id;
    if (!id) return;
    hydrated.set(id, raw);
    fullIds.add(id);
    if (hydrated.size > 600) hydrated.delete(hydrated.keys().next().value);
    scheduleFlush();
  }
  try { if (document.documentElement) new MutationObserver(scheduleFlush).observe(document.documentElement, { childList: true, subtree: true }); } catch (e) {}

  function opName(url) {
    const m = OP_RE.exec(url);
    if (m) return m[1];
    const p = /\/i\/api\/([^?#]*)/.exec(url);                      // non-GraphQL API calls: path only, ids blanked out
    return p ? 'REST ' + p[1].replace(/\d{5,}/g, '#').replace(/[0-9a-f]{16,}/gi, '#') : null;
  }
  function bump(map, name) { map.set(name, (map.get(name) || 0) + 1); if (map.size > 40) map.delete(map.keys().next().value); }
  const fmtCounts = (map) => [...map.entries()].slice(-15).map(([k, v]) => (v > 1 ? k + '\u00d7' + v : k));

  let bmInfo = null, diagTimer = null;

  // Short report for the popup's Diagnostics (request NAMES only, never content).
  function pushDiag() {
    if (diagTimer) return;
    diagTimer = setTimeout(() => {
      diagTimer = null;
      try {
        window.postMessage({ __obkDiag: { hookOps: fmtCounts(opCounts), perfOps: fmtCounts(perfCounts), hydr: { stored: hydrated.size, emitted: emittedIds.size, readerOn }, bm: bmInfo, hasAuth: !!auth, hasBmUrl: !!bmUrl, host: location.host, path: location.pathname } }, origin);
      } catch (e) {}
    }, 400);
  }

  function noteOp(url) {
    const n = opName(url);
    if (n) { bump(opCounts, n); pushDiag(); }
  }

  // What the browser itself says the page requested, even if X's code got around our hook.
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      new PerformanceObserver((list) => {
        for (const en of list.getEntries()) {
          const n = opName(en.name);
          if (n) { bump(perfCounts, n); pushDiag(); }
        }
      }).observe({ type: 'resource', buffered: true });
    }
  } catch (e) {}

  // Only responses that really are a timeline (have "instructions") count as the bookmarks list.
  function onBookmarkResponse(url, text, req) {
    const op = (OP_RE.exec(url) || [])[1] || '';
    let json;
    try { json = JSON.parse(text); } catch (e) { bmInfo = { op, ok: false, note: 'response was not JSON', at: Date.now() }; pushDiag(); return; }
    const ins = find(json, 'instructions');
    if (!ins) {
      bmInfo = { op, ok: false, note: 'no timeline in the response (data keys: ' + Object.keys(json.data || {}).slice(0, 5).join(', ') + ')', at: Date.now() };
      pushDiag();
      return;
    }
    const entries = entriesOf(json);
    bmInfo = { op, ok: true, entries: entries.length, tweetEntries: entries.filter(hasTweet).length, at: Date.now() };
    bmUrl = url;
    bmReq = req || { method: 'GET', body: null };
    emit(url, text);
    pushDiag();
  }

  pushDiag();     // so the popup can tell the hook is alive even before any request

  function noteHeaders(h) { if (h && h.authorization) auth = { ...h }; }

  function grabHeaders(args) {
    const h = {};
    const init = args[1] || {};
    const src = init.headers || (args[0] && args[0].headers) || null;
    if (!src) return h;
    if (typeof Headers !== 'undefined' && src instanceof Headers) src.forEach((v, k) => { h[k.toLowerCase()] = v; });
    else if (Array.isArray(src)) src.forEach(([k, v]) => { h[String(k).toLowerCase()] = v; });
    else for (const k in src) h[k.toLowerCase()] = src[k];
    return h;
  }

  /* ---------- fetch ---------- */
  async function readRequest(args) {
    const init = args[1] || {};
    const reqObj = args[0] && typeof args[0] === 'object' && typeof args[0].clone === 'function' ? args[0] : null;
    const method = String(init.method || (reqObj && reqObj.method) || 'GET').toUpperCase();
    let body = null;
    if (method !== 'GET' && method !== 'HEAD') {
      if (typeof init.body === 'string') body = init.body;
      else if (!init.body && reqObj) { try { body = await reqObj.clone().text(); } catch (e) {} }
    }
    return { method, body };
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    let url = '';
    let req = null;
    try {
      url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || String(args[0] || '');
      if (API.test(url)) { noteHeaders(grabHeaders(args)); noteOp(url); }
      if (BM_RE.test(url)) req = await readRequest(args);
    } catch (e) {}
    const res = await origFetch.apply(this, args);
    try {
      if (BM_RE.test(url)) res.clone().text().then(t => onBookmarkResponse(url, t, req)).catch(() => {});
      if (/TweetResultByRestId/.test(url)) res.clone().text().then(onTweetResult).catch(() => {});
      if (/\/graphql\//.test(url)) res.clone().text().then(harvest).catch(() => {});
    } catch (e) {}
    return res;
  };

  /* ---------- XMLHttpRequest ---------- */
  const xOpen = XMLHttpRequest.prototype.open;
  const xSet = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      const u = String(url);
      this.__obkH = {};
      if (API.test(u)) {
        noteOp(u);
        this.addEventListener('load', () => {
          try {
            noteHeaders(this.__obkH);
            if (BM_RE.test(u)) onBookmarkResponse(u, this.responseText);
            if (/TweetResultByRestId/.test(u)) onTweetResult(this.responseText);
          } catch (e) {}
        });
      }
    } catch (e) {}
    return xOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    try { if (this.__obkH) this.__obkH[String(k).toLowerCase()] = v; } catch (e) {}
    return xSet.call(this, k, v);
  };

  /* ---------- fast load: repeat the page's own request, following the cursor ---------- */
  function find(o, key, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 8) return null;
    if (Array.isArray(o[key])) return o[key];
    for (const k in o) { const r = find(o[k], key, depth + 1); if (r) return r; }
    return null;
  }
  const entriesOf = (json) => (find(json, 'instructions') || []).flatMap(i => (i.entries || []).concat(i.entry ? [i.entry] : []));

  function isTweetLike(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    const t = o.__typename;
    if (t === 'Tweet' || t === 'TweetWithVisibilityResults' || t === 'TweetTombstone' || t === 'TweetUnavailable') return true;
    // Tolerate tweets without "legacy" (X has been dropping it from user objects, and may do so for tweets)
  return typeof o.rest_id === 'string' && ((!!o.legacy && typeof o.legacy.full_text === 'string') || !!o.note_tweet || (!!o.core && !!o.core.user_results));
  }
  function findTweets(o, out = [], depth = 0) {
    if (!o || typeof o !== 'object' || depth > 10) return out;
    if (isTweetLike(o)) { out.push(o); return out; }
    for (const k in o) findTweets(o[k], out, depth + 1);
    return out;
  }
  // X now sends some responses with snake_case keys (entry_id, cursor_type): accept both spellings
  const entryIdOf = (e) => (e && (e.entryId || e.entry_id)) || '';
  const cursorTypeOf = (c) => (c && (c.cursorType || c.cursor_type)) || '';
  const isCursor = (e) => !!e && (/^cursor-/i.test(entryIdOf(e)) || !!cursorTypeOf(e.content) || !!(e.content && e.content.__typename === 'TimelineTimelineCursor'));
  const hasTweet = (e) => !isCursor(e) && findTweets(e.content !== undefined ? e.content : e).length > 0;
  function bottomCursor(entries) {
    for (const e of entries) { const c = e && e.content; if (c && /^bottom$/i.test(cursorTypeOf(c)) && c.value) return c.value; }
    const e = entries.find(x => /^cursor-bottom/i.test(entryIdOf(x)));
    return e && e.content && e.content.value;
  }

  function buildHeaders() {
    const h = { ...auth };
    delete h['content-length']; delete h['host']; delete h['cookie'];
    if (!h['x-csrf-token']) {
      const m = document.cookie.match(/(?:^|; )ct0=([^;]+)/);
      if (m) h['x-csrf-token'] = m[1];
    }
    return h;
  }

  async function fastLoad() {
    if (running) return;
    if (!bmUrl) {         // the list hasn't loaded yet (e.g. just after a reload): nudge the page and wait up to ~12s
      running = true;
      status('running', { pages: 0, tweets: 0 });
      for (let i = 0; i < 12 && !bmUrl; i++) { try { window.scrollBy(0, 300); } catch (e) {} await sleep(1000); }
      running = false;
    }
    if (!bmUrl) { status('needs-load', { msg: "I haven't seen your bookmarks list load on this page yet. Reload the page (Ctrl+Shift+R), open the Bookmarks tab, scroll down once, then press Fast load. Requests this page has made so far: " + (fmtCounts(opCounts).slice(-12).join(', ') || 'none') + ". Switching to scrolling, which does not need that.", fallback: true }); return; }
    if (!auth) { status('needs-load', { msg: "I can see the list loading but can't copy the page's request details. Switching to scrolling instead.", fallback: true }); return; }
    running = true; stopFlag = false;
    const u = new URL(bmUrl, origin);
    const isPost = !!bmReq && bmReq.method === 'POST';
    let postBody = null;
    if (isPost) { try { postBody = JSON.parse(bmReq.body); } catch (e) {} }
    if (isPost && !postBody) { running = false; status('error', { msg: "Couldn't copy the page's request. Switching to scrolling instead.", fallback: true }); return; }
    const vars = isPost ? (postBody.variables || {}) : JSON.parse(u.searchParams.get('variables') || '{}');
    const headers = buildHeaders();
    if (isPost && !headers['content-type']) headers['content-type'] = 'application/json';
    let cursor = null, pages = 0, tweets = 0, fails = 0;
    status('running', { pages, tweets });
    try {
      while (!stopFlag) {
        if (cursor) vars.cursor = cursor; else delete vars.cursor;
        let reqUrl, init;
        if (isPost) {
          reqUrl = u.toString();
          init = { method: 'POST', headers, credentials: 'include', body: JSON.stringify({ ...postBody, variables: vars }) };
        } else {
          u.searchParams.set('variables', JSON.stringify(vars));
          reqUrl = u.toString();
          init = { headers, credentials: 'include' };
        }
        let res;
        try { res = await origFetch(reqUrl, init); }
        catch (e) { if (++fails > 3) { status('error', { pages, tweets, msg: 'Network error.' }); return; } await sleep(5000); continue; }

        if (res.status === 429) {
          if (++fails > 3) { status('rate-limited', { pages, tweets, msg: 'X is rate limiting this. Wait 15+ minutes and press Fast load again.' }); return; }
          status('waiting', { pages, tweets, msg: 'X asked us to slow down. Waiting 90 seconds…' });
          await sleep(90000); continue;
        }
        if (!res.ok) {
          // X now wants a one-time code (x-client-transaction-id) that only its own page can make, so replays get refused.
          // Hand over to the scroller, which lets the page make its own requests.
          status('error', { pages, tweets, msg: 'X refused the fast request (HTTP ' + res.status + '). Switching to scrolling, which X accepts. Keep this tab open.', fallback: true });
          return;
        }
        fails = 0;

        const text = await res.text();
        emit(reqUrl, text);
        let json; try { json = JSON.parse(text); } catch (e) { status('error', { pages, tweets, msg: 'Unreadable response.' }); return; }
        const entries = entriesOf(json);
        const n = entries.filter(hasTweet).length;
        const nextCursor = bottomCursor(entries);
        pages++; tweets += n;
        status('running', { pages, tweets });
        if (!n || !nextCursor || nextCursor === cursor) { status('finished', { pages, tweets }); return; }
        cursor = nextCursor;
        await sleep(2500 + Math.random() * 3000);
      }
      status('stopped', { pages, tweets });
    } finally { running = false; }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || !e.data.__obkCmd) return;
    if (e.data.__obkCmd === 'fast:start') fastLoad();
    else if (e.data.__obkCmd === 'fast:stop') stopFlag = true;
    else if (e.data.__obkCmd === 'reader:on') { readerOn = true; flushHydrated(); }
    else if (e.data.__obkCmd === 'reader:off') readerOn = false;
    else if (typeof e.data.__obkCmd === 'string' && e.data.__obkCmd.indexOf('emitFull:') === 0) emitFull(e.data.__obkCmd.slice(9));
  });
})();
