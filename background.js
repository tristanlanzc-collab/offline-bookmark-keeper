import { get, put, all, byIndex, countBy } from './db.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ---------- parsing X's GraphQL response ---------- */
function findKey(o, key, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 8) return null;
  if (Array.isArray(o[key])) return o[key];
  for (const k in o) { const r = findKey(o[k], key, depth + 1); if (r) return r; }
  return null;
}

const unwrap = (r) => (r && r.__typename === 'TweetWithVisibilityResults' ? r.tweet : r);

function extOf(url, fallback) {
  const m = /\.([a-z0-9]{3,4})(\?|$)/i.exec(url || '');
  return m ? m[1].toLowerCase() : fallback;
}

let mediaShapeNote = null;       // key names of a picture/video we found no file for (shown in Diagnostics)

/* ---- finding pictures and video files wherever X keeps them (its field names keep changing) ---- */
function deepStrings(o, out = [], path = '', depth = 0) {
  if (out.length >= 300 || depth > 9 || o === null || o === undefined) return out;
  if (typeof o === 'string') { out.push([path, o]); return out; }
  if (typeof o !== 'object') return out;
  const keys = Array.isArray(o) ? o.map((_, i) => i) : Object.keys(o);
  for (const k of keys) deepStrings(o[k], out, path ? path + '.' + k : String(k), depth + 1);
  return out;
}

// where web addresses sit inside a media object (key path -> host/path, long ids blanked), for diagnostics
function urlHints(o, only) {
  return deepStrings(o).filter(([, s]) => /^https?:\/\//i.test(s) && (!only || only.test(s))).slice(0, 12).map(([p, s]) => {
    try { const u = new URL(s); return p + ' = ' + u.host + u.pathname.replace(/[A-Za-z0-9_-]{8,}/g, '*'); } catch (e) { return p + ' = (address)'; }
  });
}

const IMG_RE = /^https?:\/\/pbs\.twimg\.com\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//i;
const MP4_RE = /^https?:\/\/video\.twimg\.com\/.+\.mp4(\?|$)/i;

function pickPicture(m) {
  const direct = m.media_url_https || m.media_url || m.preview_image_url || '';
  if (direct && /^https?:/i.test(direct)) return direct;
  const urls = deepStrings(m).map(x => x[1]).filter(s => IMG_RE.test(s));
  return urls.find(s => /\/media\//i.test(s)) || urls[0] || '';
}

// objects that look like { url, content_type, ... } anywhere inside the media object
function findVariants(m) {
  const out = [];
  (function walk(o, depth) {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (!Array.isArray(o) && typeof o.url === 'string' && typeof o.content_type === 'string') { out.push(o); return; }
    for (const k in o) walk(o[k], depth + 1);
  })(m, 0);
  return out;
}

const pixelsOf = (u) => { const m = /\/(\d{2,4})x(\d{2,4})\//.exec(u); return m ? m[1] * m[2] : 0; };

// The tweet's media items: the classic place first, otherwise anything that looks like a media item
function mediaListOf(r) {
  const l = (r && r.legacy) || {};
  const list = (l.extended_entities && l.extended_entities.media) || (l.entities && l.entities.media) || [];
  if (list.length) return list;
  const found = [], seen = new Set();
  (function walk(o, depth) {
    if (!o || typeof o !== 'object' || depth > 9) return;
    if (!Array.isArray(o) && typeof o.media_key === 'string' && (o.type || o.media_url_https || o.media_info || /^Api/.test(o.__typename || ''))) {
      if (!seen.has(o.media_key)) { seen.add(o.media_key); found.push(o); }
      return;
    }
    for (const k in o) { if (k === 'quoted_status_result' || k === 'retweeted_status_result') continue; walk(o[k], depth + 1); }
  })(r, 0);
  return found;
}

const noFileReason = (m) => m.hls ? 'only a streaming (HLS) version exists'
  : (m.kind === 'photo' ? 'no picture address found in the data' : 'no downloadable video variant');

// Every picture / video address found anywhere in a tweet (not inside a quoted or reposted tweet).
// Profile pictures, banners and link-card images are not included.
function mediaPool(r) {
  const imgs = [], thumbs = [], mp4s = [], hls = [];
  (function walk(o, depth) {
    if (o === null || o === undefined || depth > 12) return;
    if (typeof o === 'string') {
      if (IMG_RE.test(o)) { if (/\/media\//i.test(o)) imgs.push(o); else thumbs.push(o); }
      else if (MP4_RE.test(o)) mp4s.push(o);
      else if (/^https?:\/\/video\.twimg\.com\/.+\.m3u8(\?|$)/i.test(o)) hls.push(o);
      return;
    }
    if (typeof o !== 'object') return;
    for (const k of Object.keys(o)) { if (k === 'quoted_status_result' || k === 'retweeted_status_result') continue; walk(o[k], depth + 1); }
  })(r, 0);
  const uniq = (arr, key) => { const seen = new Set(); return arr.filter(u => { const k = key(u); if (seen.has(k)) return false; seen.add(k); return true; }); };
  const base = (u) => u.split('?')[0].replace(/\.(jpe?g|png|webp|gif)$/i, '');
  return { imgs: uniq(imgs, base), thumbs: uniq(thumbs, base), mp4s: uniq(mp4s, u => u.split('?')[0]), hls: uniq(hls, u => u.split('?')[0]) };
}

// what to show in Diagnostics when a picture/video still has no address: layout only, never content
function shapeFor(m, src) {
  const lines = skeleton(m).concat(['-- web addresses inside --'], urlHints(m));
  if (src) lines.push('-- tweet-level keys --', Object.keys(src).join(', '), '-- twimg addresses anywhere in the tweet --', ...urlHints(src, /twimg\.com/i));
  return lines;
}

function mediaFrom(list, prefix, quoted, src) {
  const out = [];
  const ctx = { photos: 0, videoDone: false };
  let pool = null;
  const getPool = () => pool || (pool = mediaPool(src));
  (list || []).forEach((m, i) => {
    if (!m || typeof m !== 'object') return;
    const key = `${prefix}_${quoted ? 'q' : ''}${i}`;
    const vi = m.video_info || (m.video && m.video.video_info) || null;
    let all = (vi && vi.variants) || [];
    if (!all.length) all = findVariants(m);
    const pic = pickPicture(m);
    const kindWords = [m.type, m.__typename, m.media_info && m.media_info.__typename].filter(Boolean).join(' ');

    // X's slim lists keep only a link like ".../photo/1" or ".../video/1" for each item; the real addresses sit elsewhere in the tweet
    if (src && !pic && !all.length && !/video|gif/i.test(kindWords)) {
      const P = getPool();
      const ex = String(m.expanded_url || '');
      const num = /\/(?:photo|video)\/(\d+)/.exec(ex);
      const wantsVideo = /\/video\/\d+/.test(ex);
      if ((wantsVideo || !P.imgs.length) && !ctx.videoDone && (P.mp4s.length || P.hls.length)) {
        ctx.videoDone = true;
        const mp4 = P.mp4s.slice().sort((a, b) => pixelsOf(b) - pixelsOf(a));
        out.push({ key, kind: mp4[0] && /\/tweet_video\//i.test(mp4[0]) ? 'gif' : 'video', quoted, ext: 'mp4', url: mp4[0] || null, alts: mp4.slice(1), hls: P.hls[0] || null });
        if (!mp4[0] && P.thumbs[0]) out.push({ key: key + 't', kind: 'photo', quoted, ext: extOf(P.thumbs[0], 'jpg'), url: P.thumbs[0] });
        return;
      }
      if (!wantsVideo) {
        const idx = num ? Number(num[1]) - 1 : ctx.photos;
        ctx.photos++;
        const u = P.imgs[idx];
        if (u) { out.push({ key, kind: 'photo', quoted, ext: extOf(u, 'jpg'), url: u }); return; }
      }
    }

    // anything that has no video data but has a picture address is a photo
    const isVideo = /video|gif/i.test(kindWords) || all.length > 0;
    if (!isVideo) {
      out.push({ key, kind: 'photo', quoted, ext: extOf(pic, 'jpg'), url: pic || null });
      if (!pic && !mediaShapeNote) mediaShapeNote = shapeFor(m, src);
      return;
    }
    let mp4 = all.filter(v => v && v.content_type === 'video/mp4').sort((a, b) => (b.bitrate || b.bit_rate || 0) - (a.bitrate || a.bit_rate || 0));
    let hls = all.find(v => /mpegurl/i.test((v && v.content_type) || ''));
    if (!mp4.length) {                       // no tidy variants list: use any .mp4 address we can find, biggest picture first
      const strs = deepStrings(m).map(x => x[1]);
      mp4 = strs.filter(s => MP4_RE.test(s)).sort((a, b) => pixelsOf(b) - pixelsOf(a)).map(url => ({ url }));
      if (!hls) { const h = strs.find(s => /\.m3u8(\?|$)/i.test(s)); if (h) hls = { url: h }; }
    }
    out.push({
      key, kind: /gif/i.test(kindWords) ? 'gif' : 'video', quoted, ext: 'mp4',
      url: mp4[0] ? mp4[0].url : null, alts: mp4.slice(1).map(v => v.url), hls: hls ? hls.url : null
    });
    if (!mp4[0]) {
      if (!hls && !mediaShapeNote) mediaShapeNote = shapeFor(m, src);
      if (pic) out.push({ key: key + 't', kind: 'photo', quoted, ext: extOf(pic, 'jpg'), url: pic });   // no file to fetch: keep at least the preview picture
    }
  });
  return out;
}

// A tweet's id contains the time it was posted (used when X leaves the date out)
function snowflakeTime(id) {
  try { return Number((BigInt(id) >> 22n) + 1288834974657n); } catch (e) { return null; }
}

function parseTweet(raw, isQuoted = false) {
  const r = unwrap(raw);
  if (!r) return null;
  if (r.__typename === 'TweetTombstone' || r.__typename === 'TweetUnavailable') return { tombstone: true };
  const noteRes = r.note_tweet && r.note_tweet.note_tweet_results && r.note_tweet.note_tweet_results.result;
  if (!r.legacy && !(noteRes && noteRes.text)) return null;
  const l = r.legacy || {};
  const id = r.rest_id || l.id_str;
  if (!id) return null;
  const u = r.core && r.core.user_results && r.core.user_results.result;
  // X moved name/screen_name from user.legacy to user.core and is removing legacy altogether: look in every place
  const ul = (u && u.legacy) || {};
  const uc = (u && u.core) || {};
  const handle = uc.screen_name || ul.screen_name || (u && u.screen_name) || '';
  const name = uc.name || ul.name || (u && u.name) || '';

  let text = (noteRes && noteRes.text) || l.full_text || '';
  const urlEnts = ((noteRes && noteRes.entity_set && noteRes.entity_set.urls) || []).concat((l.entities && l.entities.urls) || []);
  for (const e of urlEnts) if (e && e.url && e.expanded_url) text = text.split(e.url).join(e.expanded_url);
  const mediaList = mediaListOf(r);
  for (const m of mediaList) if (m && typeof m.url === 'string' && /^https?:\/\/t\.co\//i.test(m.url)) text = text.split(m.url).join('');
  // a tweet with pictures ends in X's short link to them; the stubs in slim lists don't carry it, so remove what is left
  if (mediaList.length) text = text.replace(/\s*https:\/\/t\.co\/\w+\s*$/i, '');
  text = text.trim();

  const out = {
    id,
    url: `https://x.com/${handle || 'i'}/status/${id}`,
    text,
    author: { id: (u && u.rest_id) || l.user_id_str || '', handle, name },
    createdAt: (l.created_at && Date.parse(l.created_at)) || snowflakeTime(id),
    media: mediaFrom(mediaList, id, false, r),
    quoted: null
  };

  if (!isQuoted && r.quoted_status_result && r.quoted_status_result.result) {
    const q = parseTweet(r.quoted_status_result.result, true);
    if (q && !q.tombstone) {
      out.quoted = { id: q.id, url: q.url, text: q.text, author: q.author };
      const qr = unwrap(r.quoted_status_result.result);
      out.media.push(...mediaFrom(mediaListOf(qr), id, true, qr));
    }
  }
  return out;
}

/* ---------- saving ---------- */
// ---- reading tweet data without depending on how X names its wrapper keys ----
function isTweetLike(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const t = o.__typename;
  if (t === 'Tweet' || t === 'TweetWithVisibilityResults' || t === 'TweetTombstone' || t === 'TweetUnavailable') return true;
  // Tolerate tweets without "legacy" (X has been dropping it from user objects, and may do so for tweets)
  return typeof o.rest_id === 'string' && ((!!o.legacy && typeof o.legacy.full_text === 'string') || !!o.note_tweet || (!!o.core && !!o.core.user_results));
}
function findTweets(o, out = [], depth = 0) {
  if (!o || typeof o !== 'object' || depth > 10) return out;
  if (isTweetLike(o)) { out.push(o); return out; }          // outermost only: a quoted tweet stays inside its parent
  for (const k in o) findTweets(o[k], out, depth + 1);
  return out;
}
// A key-names-only outline of a data structure, for diagnostics. Values are never included,
// except a few harmless type labels (and entry ids with their digits blanked out).
const SHOW = new Set(['__typename', 'entryType', 'itemType', 'cursorType', 'displayType', 'type']);
function skeleton(o, path = '', depth = 0, out = []) {
  if (out.length >= 45 || depth > 7) return out;
  if (Array.isArray(o)) {
    out.push(path + '[' + o.length + ']');
    if (o.length && o[0] && typeof o[0] === 'object') skeleton(o[0], path + '[0]', depth + 1, out);
    return out;
  }
  if (o && typeof o === 'object') {
    for (const k of Object.keys(o).slice(0, 30)) {
      if (out.length >= 45) break;
      const v = o[k], p = path ? path + '.' + k : k;
      if (v && typeof v === 'object') { out.push(p + (Array.isArray(v) ? '[' + v.length + ']' : '')); skeleton(v, p, depth + 1, out); }
      else if (SHOW.has(k) && typeof v === 'string') out.push(p + '=' + v);
      else if (k === 'entryId' && typeof v === 'string') out.push(p + '=' + v.replace(/\d+/g, '#'));
      else out.push(p + ':' + typeof v);
    }
  }
  return out;
}

// one capture at a time, so the screen reader and the full-detail capture can never trample each other
let capChain = Promise.resolve();
function serial(fn) { const run = capChain.then(fn); capChain = run.catch(() => {}); return run; }

async function onDomCaptured(list) {
  const label = ((await chrome.storage.local.get('label')).label || 'default').trim() || 'default';
  const stats = { at: Date.now(), seen: 0, added: 0, existing: 0, replaced: 0, repaired: 0 };
  for (const t of list || []) {
    if (!t || !/^\d+$/.test(String(t.id))) continue;
    stats.seen++;
    const existing = await get('tweets', t.id);
    const placeholder = existing && existing.status === 'gone' && !existing.text && !existing.author && !(existing.media || []).length;
    if (existing && !placeholder) {
      stats.existing++;
      let changed = false;
      if (!existing.accounts.includes(label)) { existing.accounts.push(label); changed = true; }
      // repair: the saved copy is missing pictures that are visible on screen right now
      const shown = (t.media || []).filter(m => m.kind === 'photo' && m.url);
      if (shown.length) {
        existing.media = existing.media || [];
        const photos = existing.media.filter(x => x.kind === 'photo');
        let k = 0;
        for (const x of photos) {
          const rec = await get('media', x.key);
          if (rec && (rec.blob || rec.status === 'pending' || (rec.status === 'failed' && rec.url))) { k++; continue; }   // already fine: keep the order
          const s = shown[k++];
          if (!s) break;
          x.url = s.url; x.ext = s.ext;
          await put('media', { key: x.key, tweetId: t.id, kind: 'photo', ext: s.ext, url: s.url, status: 'pending', tries: 0, blob: null, error: null });
          stats.repaired++; changed = true;
        }
        if (!existing.media.length) {          // the saved copy has no media entries at all
          for (let i = 0; i < shown.length; i++) {
            const key = `${t.id}_${i}`;
            existing.media.push({ key, kind: 'photo', ext: shown[i].ext, url: shown[i].url, quoted: false });
            await put('media', { key, tweetId: t.id, kind: 'photo', ext: shown[i].ext, url: shown[i].url, status: 'pending', tries: 0, blob: null, error: null });
            stats.repaired++; changed = true;
          }
        }
      }
      if (changed) await put('tweets', existing);
      continue;
    }
    const media = (t.media || []).map((m, i) => ({ key: `${t.id}_${i}`, kind: m.kind, ext: m.ext || (m.kind === 'video' ? 'mp4' : 'jpg'), url: m.url || null, quoted: false }));
    await put('tweets', {
      id: t.id, url: `https://x.com/${t.handle || 'i'}/status/${t.id}`, text: t.text || '',
      author: { id: '', handle: t.handle || '', name: t.name || '' }, createdAt: t.createdAt || null,
      media, quoted: null, source: 'page', status: 'ok',
      savedAt: placeholder ? existing.savedAt : Date.now(),
      accounts: placeholder ? [...new Set([...(existing.accounts || []), label])] : [label],
      ...(placeholder && existing.tags ? { tags: existing.tags } : {})
    });
    if (placeholder) stats.replaced++; else stats.added++;
    for (const m of media) {
      if (!m.url) continue;                      // a video seen only as a preview: nothing to download
      await put('media', { key: m.key, tweetId: t.id, kind: m.kind, ext: m.ext, url: m.url, status: 'pending', tries: 0, blob: null, error: null });
    }
  }
  await chrome.storage.local.set({ lastDom: stats });
  if (stats.added || stats.replaced) await chrome.storage.local.set({ lastAdded: Date.now() });
  processPending();
  scheduleHydrate();
  return stats;
}

async function onCaptured(body) {
  let json;
  try { json = JSON.parse(body); } catch (e) { return; }
  const instructions = findKey(json, 'instructions') || [];
  const label = ((await chrome.storage.local.get('label')).label || 'default').trim() || 'default';
  // A plain-language summary of what was in this response, shown in the popup's Diagnostics.
  const diag = { at: Date.now(), entries: 0, tweetEntries: 0, noResult: 0, unparsed: 0, tombstones: 0, parsed: 0, added: 0, existing: 0, upgraded: 0, types: {} };

  for (const ins of instructions) {
    for (const e of (ins.entries || []).concat(ins.entry ? [ins.entry] : [])) {
      diag.entries++;
      const eid = e.entryId || e.entry_id || '';
      if (/^cursor-/i.test(eid) || (e.content && (e.content.cursorType || e.content.cursor_type || e.content.__typename === 'TimelineTimelineCursor'))) continue;      // paging markers, not tweets
      // look for tweet objects anywhere inside the entry, whatever X calls the wrapper keys
      const found = findTweets(e.content !== undefined ? e.content : e);
      if (!found.length) {
        diag.noResult++;
        if (!diag.shape) diag.shape = 'Entry (no tweet recognised):\n' + skeleton(e).join('\n');
        continue;
      }
      diag.tweetEntries++;
      const entryId = eid.replace(/^[a-z]+-/i, '');

      for (const res of found) {
        const type = (unwrap(res) && unwrap(res).__typename) || res.__typename || '?';
        diag.types[type] = (diag.types[type] || 0) + 1;

        let p;
        try { p = parseTweet(res); }
        catch (err) { diag.errors = (diag.errors || 0) + 1; if (!diag.errMsg) diag.errMsg = String((err && err.message) || err).slice(0, 120); continue; }
        // Data we can't read is NOT the same as a deleted tweet: skip it and change nothing.
        if (!p) {
          diag.unparsed++;
          if (!diag.shape) diag.shape = 'Tweet object (could not be read):\n' + skeleton(res).join('\n');
          continue;
        }
        const id = (p.tombstone ? '' : p.id) || (found.length === 1 && /^\d+$/.test(entryId) ? entryId : '') || res.rest_id || '';
        if (!id) { diag.unparsed++; continue; }
        const existing = await get('tweets', id);

        if (p.tombstone) {
          diag.tombstones++;
          if (existing) {
            if (existing.status !== 'gone' && !existing.ignoreGone) { existing.status = 'gone'; existing.goneAt = Date.now(); await put('tweets', existing); }
          } else {
            await put('tweets', {
              id, url: `https://x.com/i/status/${id}`, text: '', author: null, media: [], quoted: null,
              status: 'gone', goneAt: Date.now(), savedAt: Date.now(), accounts: [label],
              note: 'Already deleted or unavailable when first synced, so there was nothing left to save.'
            });
          }
          continue;
        }

        diag.parsed++;
        if (p.createdAt) { diag.from = Math.min(diag.from || Infinity, p.createdAt); diag.to = Math.max(diag.to || 0, p.createdAt); }
        // an empty "already deleted" placeholder (no text, author or media) must not block real content
        const placeholder = existing && existing.status === 'gone' && !existing.text && !existing.author && !(existing.media || []).length;
        // saved earlier from what was visible on screen: the full data replaces it (tags, accounts, save date kept)
        const upgrade = !!existing && existing.source === 'page';
        if (existing && !placeholder && !upgrade) {
          diag.existing++;
          let changed = false;
          if (!existing.accounts.includes(label)) { existing.accounts.push(label); changed = true; }
          // repair: pictures/videos that could not be saved earlier but can be read now
          for (const m of p.media) {
            if (!m.url) continue;
            const rec = await get('media', m.key);
            if (rec && (rec.blob || rec.status === 'pending' || (rec.status === 'failed' && rec.url === m.url))) continue;
            await put('media', { key: m.key, tweetId: id, kind: m.kind, ext: m.ext, url: m.url, alts: m.alts || [], hls: m.hls || null, status: 'pending', tries: 0, blob: null, error: null });
            existing.media = existing.media || [];
            const at = existing.media.findIndex(x => x.key === m.key);
            if (at < 0) existing.media.push(m); else existing.media[at] = m;
            changed = true; diag.repaired = (diag.repaired || 0) + 1;
          }
          if (changed) await put('tweets', existing);
          continue;
        }
        const base = (placeholder || upgrade) ? existing : null;
        if (upgrade) diag.upgraded++; else diag.added++;
        if (upgrade) {          // keep what the page copy already had when the full data can't improve on it
          const merged = [];
          for (const m of p.media) {
            const old = (existing.media || []).find(x => x.key === m.key);
            const oldRec = old ? await get('media', old.key) : null;
            merged.push(old && !m.url && oldRec && oldRec.blob ? old : m);
          }
          for (const old of existing.media || []) if (!merged.some(x => x.key === old.key)) merged.push(old);
          p.media = merged;
          if (!p.text && existing.text) p.text = existing.text;
        }
        await put('tweets', {
          ...p, status: 'ok',
          savedAt: base ? base.savedAt : Date.now(),
          accounts: base ? [...new Set([...(base.accounts || []), label])] : [label],
          ...(base && base.tags ? { tags: base.tags } : {})
        });
        for (const m of p.media) {
          const have = await get('media', m.key);
          if (have && have.blob) continue;       // already downloaded: keep it
          await put('media', { key: m.key, tweetId: id, kind: m.kind, ext: m.ext, url: m.url, alts: m.alts || [], hls: m.hls || null, status: m.url ? 'pending' : 'skipped', tries: 0, blob: null, error: m.url ? null : noFileReason(m) });
        }
      }
    }
  }
  // Don't let the empty last page overwrite the useful summary.
  if (mediaShapeNote) { diag.mediaShape = mediaShapeNote; mediaShapeNote = null; }
  if (diag.added || diag.upgraded) await chrome.storage.local.set({ lastAdded: Date.now() });
  if (diag.tweetEntries > 0 || diag.unparsed > 0 || diag.noResult > 0 || diag.errors > 0 || diag.repaired || diag.mediaShape) await chrome.storage.local.set({ lastCapture: diag });
  processPending();
  scheduleHydrate();
}

/* ---------- pictures and videos X's bookmark list no longer includes: look them up one tweet at a time ----------
   X's public embed service (the one behind embedded tweets) needs no login and no signature. */
const SYND = 'https://cdn.syndication.twimg.com/tweet-result';
const syndToken = (id) => ((Number(id) / 1e15) * Math.PI).toString(6 ** 2).replace(/(0+|\.)/g, '');

// tweets whose saved copy lacks a picture/video address (or is blank), and have not been looked up yet
const needsHydration = (t) => !!t && t.status === 'ok' && !t.hydratedAt && (
  (t.media || []).some(m => !m.url) || (!(t.text || '').trim() && !(t.media || []).length) || t.source === 'page');

async function embedLookup(id) {
  let r;
  try { r = await fetch(`${SYND}?id=${id}&lang=en&token=${syndToken(id)}`, { credentials: 'omit' }); }
  catch (e) { return { error: 'network error', transient: true }; }
  if (r.status === 404) return { unavailable: true, error: 'HTTP 404' };
  if (r.status === 429) return { rateLimited: true, error: 'HTTP 429', transient: true };
  if (!r.ok) return { error: 'HTTP ' + r.status };
  let j;
  try { j = await r.json(); } catch (e) { return { error: 'unreadable reply' }; }
  if (!j || typeof j !== 'object') return { error: 'unreadable reply' };
  if (j.__typename === 'TweetTombstone') return { unavailable: true, error: 'tweet unavailable' };
  if (!j.id_str && !j.text && !j.mediaDetails) return { error: 'empty reply' };
  return { data: j };
}

function embedText(j) {
  let text = String(j.text || '');
  for (const e of (j.entities && j.entities.urls) || []) if (e && e.url && e.expanded_url) text = text.split(e.url).join(e.expanded_url);
  for (const m of j.mediaDetails || []) if (m && typeof m.url === 'string' && /^https?:\/\/t\.co\//i.test(m.url)) text = text.split(m.url).join('');
  return text.trim();
}

// merge what the embed service knows into the saved copy; returns how many media items were filled in
async function applyEmbed(t, j) {
  let filled = 0;
  t.media = t.media || [];
  const sets = [mediaFrom(Array.isArray(j.mediaDetails) ? j.mediaDetails : [], t.id, false)];
  if (j.quoted_tweet && Array.isArray(j.quoted_tweet.mediaDetails)) sets.push(mediaFrom(j.quoted_tweet.mediaDetails, t.id, true));
  for (const m of [].concat(...sets)) {
    if (!m.url) continue;
    const rec = await get('media', m.key);
    if (rec && rec.blob) continue;                       // already downloaded: keep it
    await put('media', { key: m.key, tweetId: t.id, kind: m.kind, ext: m.ext, url: m.url, alts: m.alts || [], hls: m.hls || null, status: 'pending', tries: 0, blob: null, error: null, resolvedVia: 'embed' });
    const at = t.media.findIndex(x => x.key === m.key);
    if (at < 0) t.media.push(m); else t.media[at] = m;
    filled++;
  }
  if (!(t.text || '').trim()) { const tx = embedText(j); if (tx) t.text = tx; }
  if ((!t.author || !t.author.handle) && j.user && j.user.screen_name) t.author = { id: j.user.id_str || '', handle: j.user.screen_name, name: j.user.name || '' };
  if (!t.createdAt && j.created_at && Date.parse(j.created_at)) t.createdAt = Date.parse(j.created_at);
  t.hydratedAt = Date.now(); t.hydratedVia = 'embed';
  await put('tweets', t);
  return filled;
}

let hydrating = false, hydTimer = null;
async function hydrateMissing(limit = 40) {
  if (hydrating) return null;
  const todo = (await all('tweets')).filter(needsHydration);
  if (!todo.length) return { tried: 0, remaining: 0 };
  hydrating = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  const st = { tried: 0, found: 0, filled: 0, none: 0, unavailable: 0, errors: {} };
  try {
    // Canary: a tweet that certainly exists. If the service is down or changed, don't mark anything.
    const canary = await embedLookup('20');
    if (!canary.data) {
      st.errors['service check: ' + canary.error] = 1;
      await recordEmbed(st, todo.length);
      return st;
    }
    for (const t of todo.slice(0, limit)) {
      const r = await embedLookup(t.id);
      st.tried++;
      if (r.rateLimited) { st.errors[r.error] = (st.errors[r.error] || 0) + 1; break; }
      if (r.unavailable) {                               // deleted or protected: note it, don't keep asking
        st.unavailable++; t.hydratedAt = Date.now(); t.hydratedVia = 'embed-unavailable'; await put('tweets', t);
      } else if (r.error) {
        st.errors[r.error] = (st.errors[r.error] || 0) + 1;
        if (!r.transient) {                              // a few tries, then stop asking about this one
          t.hydrateTries = (t.hydrateTries || 0) + 1;
          if (t.hydrateTries >= 3) { t.hydratedAt = Date.now(); t.hydratedVia = 'embed-error'; }
          await put('tweets', t);
        }
      } else {
        const n = await applyEmbed(t, r.data);
        st.found++; st.filled += n; if (!n) st.none++;
      }
      await sleep(350);
    }
    await recordEmbed(st, todo.length - st.found - st.unavailable);
  } finally { clearInterval(ka); hydrating = false; }
  if (st.filled) processPending();
  return st;
}

// running totals shown in the popup's Diagnostics
async function recordEmbed(st, remaining) {
  const old = (await chrome.storage.local.get('embedStats')).embedStats || {};
  const errors = { ...(old.errors || {}) };
  for (const [k, v] of Object.entries(st.errors)) errors[k] = (errors[k] || 0) + v;
  await chrome.storage.local.set({ embedStats: {
    at: Date.now(), tried: (old.tried || 0) + st.tried, found: (old.found || 0) + st.found, filled: (old.filled || 0) + st.filled,
    none: (old.none || 0) + st.none, unavailable: (old.unavailable || 0) + st.unavailable, errors, lastErrors: st.errors, remaining: Math.max(0, remaining)
  } });
}

// shortly after new tweets are saved, and once a minute, look up the ones that are missing pictures
function scheduleHydrate() {
  if (hydTimer) return;
  hydTimer = setTimeout(async () => {
    hydTimer = null;
    const { autoLookup } = await chrome.storage.local.get('autoLookup');
    if (autoLookup !== false) hydrateMissing(40).catch(() => {});
  }, 4000);
}

/* ---------- media downloader (resumable) ---------- */
let running = false;

// Every address worth trying for one media item, best first.
function mediaCandidates(m) {
  const out = [];
  const push = (u) => { if (u && !out.includes(u)) out.push(u); };
  if (m.kind === 'photo') {
    let base = String(m.url || ''), q = '';
    const qi = base.indexOf('?');
    if (qi >= 0) { q = base.slice(qi + 1).split('?')[0]; base = base.slice(0, qi); }     // tolerate "?a=b?c=d"
    const params = new URLSearchParams(q);
    const hasExt = /\.[a-z0-9]{3,4}$/i.test(base);
    const fmt = params.get('format') || (hasExt ? '' : (m.ext && m.ext !== 'jpeg' ? m.ext : 'jpg'));
    const formats = hasExt ? ['', fmt] : [fmt];            // an address that already ends in .jpg: try the plain form first
    for (const name of ['orig', 'large', 'medium', 'small', '']) {
      for (const f of formats) {
        const p = new URLSearchParams();
        if (f) p.set('format', f);
        if (name) p.set('name', name);
        push(base + (p.toString() ? '?' + p.toString() : ''));
      }
    }
    push(m.url);
  } else {
    push(m.url);
    for (const a of m.alts || []) push(a);
  }
  return out;
}

// host + path with long ids blanked out, so a failure can be described without exposing anything
function urlPattern(u) {
  try {
    const x = new URL(u);
    return x.host + x.pathname.replace(/[A-Za-z0-9_-]{8,}/g, '*') + (x.search ? '?' + [...x.searchParams.keys()].join('&') : '');
  } catch (e) { return ''; }
}

async function fetchMedia(m) {
  let first = null, last = null;
  for (const u of mediaCandidates(m)) {
    try {
      const r = await fetch(u, { credentials: 'omit' });
      if (r.ok) return await r.blob();
      last = new Error('HTTP ' + r.status);
    } catch (e) { last = e; }
    first = first || last;
  }
  throw first || last || new Error('no address to download');
}

async function downloadOne(m) {
  try {
    const blob = await fetchMedia(m);
    m.blob = blob; m.size = blob.size; m.mime = blob.type; m.status = 'done'; m.error = null; m.errorUrl = null;
  } catch (e) {
    m.tries = (m.tries || 0) + 1;
    m.error = String((e && e.message) || e);
    m.errorUrl = urlPattern(m.url);
    m.status = (m.tries >= 4 || /HTTP (404|403|410)/.test(m.error)) ? 'failed' : 'pending';
  }
  await put('media', m);
}

async function processPending() {
  if (running) return;
  running = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    for (;;) {
      const queue = await byIndex('media', 'status', 'pending');
      if (!queue.length) break;
      const worker = async () => { while (queue.length) await downloadOne(queue.shift()); };
      await Promise.all([worker(), worker(), worker()]);
      await sleep(1500);
    }
  } finally { clearInterval(ka); running = false; }
}

/* ---------- "is it gone?" checker ---------- */
let checking = false;
const setCheck = (o) => chrome.storage.local.set({ check: { ...o, at: Date.now() } });
const oembed = (handle, id) =>
  fetch('https://publish.twitter.com/oembed?omit_script=1&url=' + encodeURIComponent(`https://twitter.com/${handle}/status/${id}`), { credentials: 'omit' });

async function checkDeleted() {
  if (checking) return;
  checking = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    // Canary: a tweet that certainly exists. If this fails, the check service is down; don't mark anything.
    let canary;
    try { canary = await oembed('jack', '20'); } catch (e) { canary = null; }
    if (!canary || canary.status !== 200) {
      await setCheck({ state: 'unavailable', msg: 'The check service did not respond properly. Nothing was changed. Try again later.' });
      return;
    }
    const todo = (await all('tweets')).filter(t => t.status === 'ok' && !t.ignoreGone && (!t.lastChecked || Date.now() - t.lastChecked > 864e5));
    let done = 0, gone = 0, skipped = 0;
    for (const t of todo) {
      let r;
      try { r = await oembed((t.author && t.author.handle) || 'i', t.id); } catch (e) { await sleep(2000); continue; }
      if (r.status === 429) { await setCheck({ state: 'paused', msg: 'Rate limited by X. Run the check again in a few minutes.', done, total: todo.length, gone, skipped }); return; }
      if (r.status === 404) { t.status = 'gone'; t.goneAt = Date.now(); t.goneVia = 'check'; gone++; }
      else if (r.status === 403) { skipped++; t.checkNote = 'embed refused (403)'; }   // private or restricted: can't tell, so leave it alone
      if ([200, 404, 403].includes(r.status)) { t.lastChecked = Date.now(); await put('tweets', t); }
      done++;
      if (done % 5 === 0) await setCheck({ state: 'running', done, total: todo.length, gone, skipped });
      await sleep(700);
    }
    await setCheck({ state: 'finished', done, total: todo.length, gone, skipped });
  } finally { clearInterval(ka); checking = false; }
}

/* ---------- re-test tweets that the check flagged ---------- */
async function recheckFlagged() {
  if (checking) return;
  checking = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    let canary;
    try { canary = await oembed('jack', '20'); } catch (e) { canary = null; }
    if (!canary || canary.status !== 200) {
      await setCheck({ state: 'unavailable', msg: 'The check service did not respond properly. Nothing was changed. Try again later.' });
      return;
    }
    const todo = (await all('tweets')).filter(t => t.status === 'gone' && !t.ignoreGone && (t.text || (t.media && t.media.length)));
    let done = 0, cleared = 0, confirmed = 0;
    for (const t of todo) {
      let r;
      try { r = await oembed((t.author && t.author.handle) || 'i', t.id); } catch (e) { await sleep(2000); continue; }
      if (r.status === 429) {
        await setCheck({ state: 'paused', msg: `Rate limited by X. ${cleared} flags removed so far. Run it again in a few minutes.`, done, total: todo.length });
        return;
      }
      if (r.status === 200 || r.status === 403) {          // still there, or private: not proven missing
        t.status = 'ok'; delete t.goneAt; delete t.goneVia; t.lastChecked = Date.now();
        if (r.status === 403) t.checkNote = 'embed refused (403)';
        await put('tweets', t); cleared++;
      } else if (r.status === 404) {
        t.lastChecked = Date.now(); await put('tweets', t); confirmed++;
      }
      done++;
      if (done % 5 === 0) await setCheck({ state: 'running', done, total: todo.length });
      await sleep(700);
    }
    await setCheck({ state: 'finished', msg: `Recheck finished: ${cleared} flags removed (still there, or private so they can't be confirmed missing), ${confirmed} confirmed missing.`, done, total: todo.length });
  } finally { clearInterval(ka); checking = false; }
}

/* ---------- one-time media clean-up after the downloader improved ---------- */
let migrated = false;
async function migrateMedia() {
  if (migrated) return;
  migrated = true;
  const { mediaMigrated } = await chrome.storage.local.get('mediaMigrated');
  if (mediaMigrated === '1.12.2') return;
  for (const m of await byIndex('media', 'status', 'failed')) {
    if (!m.url) { m.status = 'skipped'; m.error = m.error || (m.kind === 'photo' ? 'no picture address found in the data' : 'no downloadable video variant'); }
    else { m.status = 'pending'; m.tries = 0; m.error = null; }
    await put('media', m);
  }
  await chrome.storage.local.set({ mediaMigrated: '1.12.2' });
  processPending();
}

// Why downloads failed, grouped: shown in the popup's Diagnostics.
async function mediaReport() {
  const groups = new Map();
  for (const m of await byIndex('media', 'status', 'failed')) {
    const reason = String(m.error || 'unknown').replace(/\s+/g, ' ').slice(0, 60);
    const g = groups.get(reason) || { reason, count: 0, sample: m.errorUrl || '' };
    g.count++;
    groups.set(reason, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 5);
}

/* ---------- stats + messaging ---------- */
async function stats() {
  await migrateMedia();
  const tweets = await all('tweets');
  return {
    tweets: tweets.length,
    gone: tweets.filter(t => t.status === 'gone').length,
    mediaDone: await countBy('media', 'status', 'done'),
    mediaPending: await countBy('media', 'status', 'pending'),
    mediaFailed: await countBy('media', 'status', 'failed'),
    mediaSkipped: await countBy('media', 'status', 'skipped'),
    mediaReport: await mediaReport(),
    needHydrate: tweets.filter(needsHydration).length,
    needPage: tweets.filter(t => t.status === 'ok' && t.hydratedAt && (t.media || []).some(m => !m.url && !m.hls)).length,
    embed: (await chrome.storage.local.get('embedStats')).embedStats || null,
    lookingUp: hydrating,
    check: (await chrome.storage.local.get('check')).check || null,
    checking
  };
}

async function retryFailed() {
  for (const m of await byIndex('media', 'status', 'failed')) {
    if (!m.url) continue;
    m.status = 'pending'; m.tries = 0; await put('media', m);
  }
  processPending();
}

chrome.runtime.onMessage.addListener((msg, _s, send) => {
  (async () => {
    switch (msg.type) {
      case 'captured': await serial(() => onCaptured(msg.body)); return { ok: true };
      case 'domCaptured': await serial(() => onDomCaptured(msg.tweets)); return { ok: true };
      case 'saveOne': {
        let st = null;
        await serial(async () => { st = await onDomCaptured([msg.tweet]); });
        return { ok: true, added: !!(st && (st.added || st.replaced)), existing: !!(st && st.existing) };
      }
      case 'openLibrary': chrome.tabs.create({ url: chrome.runtime.getURL('library.html#id=' + String(msg.id).replace(/\D/g, '')) }); return { ok: true };
      case 'have': {
        const out = {};
        for (const id of (msg.ids || []).slice(0, 100)) {
          const t = await get('tweets', String(id));
          if (t && !(t.status === 'gone' && !t.text && !t.author)) out[id] = { at: t.savedAt, source: t.source || 'full' };
        }
        return { have: out };
      }
      case 'process': processPending(); return { ok: true };
      case 'check': checkDeleted(); return { ok: true };
      case 'recheck': recheckFlagged(); return { ok: true };
      case 'retry': await retryFailed(); return { ok: true };
      case 'hydrate': { const st = await hydrateMissing(Infinity); return { ok: true, started: !!st }; }
      case 'stats': return stats();
    }
  })().then(send).catch(e => send({ error: String(e) }));
  return true;
});

chrome.alarms.create('resume', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'resume') { processPending(); scheduleHydrate(); } });
chrome.runtime.onStartup.addListener(() => { migrateMedia(); processPending(); scheduleHydrate(); });
chrome.runtime.onInstalled.addListener(() => { migrateMedia(); processPending(); scheduleHydrate(); });
