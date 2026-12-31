import { parseSongs, tidy, singOrder, indexSongs, search, songId, sortTitle, plain } from './songs.js';

const DAY = 24 * 3600 * 1000;
const db = !window.PTL_PREVIEW;   // the preview file has no server behind it
const app = document.getElementById('app');
const store = {
  get(k, d) { try { return localStorage.getItem('ptl-' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ptl-' + k, v); } catch { /* private mode */ } }
};

let fileSongs = [], dbSongs = [], songs = new Map(), index = indexSongs([]);
let session = [];             // [{song_id, added_at}] in the order they were added
let shown = new Set();        // session songs already drawn, so only new ones slide in
let loaded = false, loadFailed = false, admin = false, noDatabase = false;
let lang = store.get('lang', 'en'), query = '', homeScroll = 0;
let size = Number(store.get('size', 23)) || 23;

/* ---------- small helpers ---------- */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
const PATHS = { plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5', x: 'M6 6l12 12M18 6L6 18', back: 'M15 5l-7 7 7 7', play: 'M8 5l11 7-11 7z', pause: 'M8 5v14M16 5v14', minus: 'M5 12h14' };
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', PATHS[name]); s.append(p);
  return s;
}
let toastTimer;
function toast(text, label, action) {
  const t = document.getElementById('toast');
  t.replaceChildren(el('span', { textContent: text }), label ? el('button', { textContent: label, onclick() { t.hidden = true; action(); } }) : '');
  t.hidden = false; clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, label ? 7000 : 3500);
}
async function api(path, options) {
  const r = await fetch('/api/ptl' + path, options), data = await r.json().catch(() => ({ error: 'server' }));
  if (r.ok) return data;
  noDatabase = data.error === 'not_connected';
  if (data.error === 'sign_in') { admin = false; store.set('token', ''); }
  throw Object.assign(new Error(data.error), { status: r.status });
}
const ask = (get, fresh) => api(`?get=${get}${fresh ? '&t=' + Date.now() : ''}`);
const send = (action, body = {}) => api('', { method: 'POST', body: JSON.stringify({ action, ...body }),
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + store.get('token', '') } });

/* ---------- songs ---------- */
function rebuild() {
  songs = new Map(fileSongs.map(s => [s.id, s]));
  for (const s of dbSongs) if (s.hidden) songs.delete(s.id); else songs.set(s.id, s);
  index = indexSongs([...songs.values()].filter(s => s.lang === lang));
}
const LANGS = { ro: 'Română', en: 'English' };
function setLang(k) { lang = k; store.set('lang', k); homeScroll = 0; rebuild(); home(); }

async function loadFile() {
  const r = await fetch('/songs.txt', { cache: 'no-cache' });
  if (!r.ok) throw new Error('songs.txt ' + r.status);
  fileSongs = parseSongs(await r.text());
}
async function loadDb(fresh) { if (db) dbSongs = await ask('songs', fresh); }
async function loadSongs() {
  const done = await Promise.allSettled([loadFile(), loadDb()]);
  loaded = true; loadFailed = done[0].status === 'rejected' && !dbSongs.length && !fileSongs.length;
  rebuild();
}

/* ---------- today's session ---------- */
const live = () => session.filter(s => songs.has(s.song_id) && Date.now() - Date.parse(s.added_at) < DAY);
const inSession = id => live().some(s => s.song_id === id);
let ticket = 0, busy = 0, quietUntil = 0, looked = '';
async function setSession(rows) {
  if (JSON.stringify(rows) === JSON.stringify(session)) return;
  session = rows;
  // Someone added a song that was put in the app after this phone opened it.
  const missing = rows.map(s => s.song_id).filter(id => !songs.has(id)).join();
  if (loaded && missing && missing !== looked) { looked = missing; try { await loadDb(); rebuild(); if (page === 'home') drawList(); } catch { /* next time */ } }
  drawSession();
}
async function loadSession() {
  if (!db || busy || Date.now() < quietUntil) return;
  const mine = ++ticket;
  try { const rows = await ask('session'); if (mine === ticket && !busy) await setSession(rows); } catch { /* the next check will pick it up */ }
}
async function change(action, id, failText) {
  const before = session; busy++; ticket++;
  if (action === 'add') session = [...session.filter(s => s.song_id !== id), { song_id: id, added_at: new Date().toISOString() }];
  if (action === 'remove') session = session.filter(s => s.song_id !== id);
  drawSession();
  let ok = true, latest = null;
  try { if (db) latest = (await send(action, { id })).session; }
  catch (e) {
    ok = false; session = before; drawSession();
    toast(e.message === 'session_full' ? "Today's session is full. Remove a song first." : failText);
  }
  busy--; ticket++;
  quietUntil = Date.now() + 4000;   // shared answers can be a few seconds old
  if (latest && !busy) await setSession(latest);
  return ok;
}
async function addSong(id) {
  if (await change('add', id, "That song wasn't added. Check your connection and try again."))
    toast("Added to today's session", 'Undo', () => change('remove', id, "That didn't undo. Check your connection and try again."));
}
async function removeSong(id) {
  const old = session.find(s => s.song_id === id);
  if (await change('remove', id, "That song wasn't removed. Check your connection and try again."))
    toast("Removed from today's session", 'Undo', async () => {
      if (!db) { session = [...session, old].sort((a, b) => a.added_at < b.added_at ? -1 : 1); drawSession(); return; }
      change('undo', id, "That didn't undo. Check your connection and try again.");
    });
}

/* ---------- home ---------- */
const open = id => { location.hash = '#/song/' + encodeURIComponent(id); };
function marked(text, q) {
  const words = plain(q).split(' ').filter(Boolean);
  return text.split(/(\s+)/).map(w => { const p = plain(w); return p && words.some(x => p.startsWith(x)) ? el('mark', { textContent: w }) : w; });
}
function addButton(id) {
  const on = inSession(id), title = songs.get(id).title;
  return el('button', { className: 'icon', 'data-add': id, 'aria-label': on ? `Remove ${title} from today's session` : `Add ${title} to today's session`,
    onclick() { inSession(id) ? removeSong(id) : addSong(id); } }, icon(on ? 'check' : 'plus'));
}
function songRow({ song, line }) {
  return el('div', { className: 'song' },
    el('button', { className: 'go', onclick() { open(song.id); } },
      el('strong', {}, query ? marked(song.title, query) : song.title), line && el('em', {}, marked(line, query))),
    addButton(song.id));
}
function drawList() {
  const list = document.getElementById('list');
  if (!list) return;
  document.getElementById('clear').hidden = !query;
  document.getElementById('board').hidden = !!query || !live().length;
  if (!loaded) return list.replaceChildren(el('p', { className: 'count', textContent: 'Loading songs…' }));
  if (loadFailed) return list.replaceChildren(el('div', { className: 'pad' }, el('p', { textContent: "The songs didn't load. Check your connection." }),
    el('button', { className: 'btn main', textContent: 'Try again', async onclick() { await loadSongs(); route(); } })));
  const found = search(index, query);
  if (!index.list.length) return list.replaceChildren(el('div', { className: 'pad' }, el('p', { textContent: `No ${lang === 'ro' ? 'Romanian' : 'English'} songs here yet.` }),
    el('button', { className: 'btn main', textContent: 'Suggest a song', onclick() { suggest(query.trim()); } })));
  if (query && plain(query)) {
    const other = lang === 'ro' ? 'en' : 'ro';
    const there = found.length ? 0 : search(indexSongs([...songs.values()].filter(s => s.lang === other)), query).length;
    return list.replaceChildren(...(found.length
      ? [el('p', { className: 'count', textContent: found.length === 1 ? '1 song' : found.length + ' songs' }), ...found.map(songRow)]
      : [el('div', { className: 'pad' }, el('p', { textContent: `No songs match “${query.trim()}”. Try two or three words you remember from any line.` }),
          there ? el('p', {}, el('button', { className: 'btn', textContent: `Show ${there} in ${LANGS[other]}`, onclick() { setLang(other); } })) : null,
          el('button', { className: 'btn main', textContent: 'Suggest this song', onclick() { suggest(query.trim()); } }))]));
  }
  const rows = []; let last = '';
  for (const f of found) {
    const c = sortTitle(f.song)[0].toUpperCase(), letter = /[A-Z]/.test(c) ? c : '#';
    if (letter !== last) rows.push(el('h2', { className: 'letter', textContent: last = letter }));
    rows.push(songRow(f));
  }
  list.replaceChildren(...rows);
}
function drawBoard() {
  const b = document.getElementById('board');
  if (!b) return;
  const now = live();
  b.hidden = !!query || !now.length;
  b.replaceChildren(el('h2', { textContent: "Today's session" }), el('ol', {}, now.map((s, i) => {
    const song = songs.get(s.song_id);
    return el('li', { className: shown.has(s.song_id) ? '' : 'new' },
      el('button', { className: 'go', onclick() { open(song.id); } }, el('b', { textContent: i + 1 }), el('span', { textContent: song.title })),
      el('button', { className: 'icon', 'aria-label': `Remove ${song.title} from today's session`, onclick() { removeSong(song.id); } }, icon('x')));
  })));
  shown = new Set(now.map(s => s.song_id));
}
// Redraw only what the session touches, so nobody loses their place.
function drawSession() {
  const list = document.getElementById('board'), before = list?.offsetHeight || 0, past = list && scrollY > list.offsetTop + before;
  drawBoard();
  if (list && past) scrollBy(0, list.offsetHeight - before);
  document.querySelectorAll('[data-add]').forEach(b => b.replaceWith(addButton(b.dataset.add)));
  const page = document.getElementById('toggle');
  if (page) page.replaceWith(toggle(page.dataset.id));
}
function home() {
  const typing = document.activeElement?.id === 'q';
  document.title = 'PTL';
  const input = el('input', { type: 'search', id: 'q', value: query, placeholder: 'Title or any words you remember', autocomplete: 'off', 'aria-label': 'Search songs', enterKeyHint: 'search',
    oninput() { query = input.value; drawList(); if (scrollY) scrollTo(0, 0); }, onkeydown(e) { if (e.key === 'Enter') input.blur(); } });
  app.replaceChildren(
    el('header', { className: 'top' },
      el('div', { className: 'brand' }, el('h1', { textContent: 'PTL' }), el('button', { textContent: 'Suggest a song', onclick() { suggest(); } })),
      el('div', { className: 'langs', role: 'group', 'aria-label': 'Song language' }, Object.entries(LANGS).map(([k, n]) =>
        el('button', { textContent: n, lang: k, 'aria-pressed': String(lang === k), onclick() { setLang(k); } }))),
      el('div', { className: 'find' }, input, el('button', { id: 'clear', 'aria-label': 'Clear search', className: 'icon', hidden: !query, onclick() { query = input.value = ''; drawList(); drawBoard(); input.focus(); } }, icon('x')))),
    db && !noDatabase ? '' : el('p', { className: 'note', textContent: db ? "Today's session and suggestions are off until the database is connected." : "Preview: today's session stays on this phone until the app is live." }),
    el('section', { id: 'board', className: 'board', 'aria-label': "Today's session" }),
    el('div', { id: 'list' }),
    el('footer', { className: 'foot' }, el('span', { className: 'soft', textContent: 'Praise the Lord' }), el('a', { href: '#/admin', textContent: admin ? 'Manage songs' : 'Admin' })));
  drawBoard(); drawList();
  scrollTo(0, homeScroll);
  if (typing) input.focus();
}

/* ---------- one song ---------- */
function toggle(id) {
  const on = inSession(id);
  return el('button', { id: 'toggle', 'data-id': id, className: on ? 'btn' : 'btn main', textContent: on ? "Remove from today's session" : "Add to today's session",
    onclick() { on ? removeSong(id) : addSong(id); } });
}
function songPage(id) {
  const song = songs.get(id);
  if (!song) return app.replaceChildren(bar(), el('p', { className: 'pad', textContent: loaded ? "This song isn't in the app anymore." : 'Loading song…' }));
  document.title = song.title + ' | PTL';
  const words = el('div', { className: 'words', lang: song.lang }, singOrder(song.lyrics).map(s =>
    el('section', { className: s.chorus ? 'chorus' : '' }, s.label && el('h2', { textContent: s.label }), s.lines.map(l => el('p', { textContent: l })))));
  const small = el('button', { className: 'small', textContent: 'A', 'aria-label': 'Smaller text', onclick() { resize(-3); } });
  const big = el('button', { className: 'big', textContent: 'A', 'aria-label': 'Larger text', onclick() { resize(3); } });
  function resize(by) {
    size = Math.min(44, Math.max(17, size + by)); store.set('size', size);
    words.style.setProperty('--size', size + 'px'); small.disabled = size <= 17; big.disabled = size >= 44;
  }
  app.replaceChildren(bar(admin && el('button', { textContent: 'Edit', onclick() { location.hash = '#/edit/' + encodeURIComponent(id); } }), small, big),
    el('article', { className: 'lyric' }, el('h1', { textContent: song.title, lang: song.lang }), el('p', { className: 'by', textContent: song.author }), toggle(id), words), el('div', { id: 'scroller' }));
  resize(0); scrollTo(0, 0); stayAwake(); drawScroll();
}
function bar(...extra) {
  return el('nav', { className: 'bar' }, el('button', { onclick() { location.hash = '#/'; } }, icon('back'), 'Songs'), ...extra);
}
let lock;
async function stayAwake() {
  try { if (location.hash.startsWith('#/song/') && !document.hidden && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen'); } catch { /* low battery */ }
}

/* ---------- auto scroll ---------- */
// Speed is in lyric lines, not pixels, so it still fits when someone makes the text bigger.
const SECONDS_PER_LINE = [10, 8, 6.5, 5.3, 4.3, 3.5, 2.8, 2.2, 1.7];
let speed = Math.min(9, Math.max(1, Number(store.get('speed', 5)) || 5)), scroller = null;
function stopScroll() { if (scroller) { cancelAnimationFrame(scroller.frame); scroller = null; } drawScroll(); }
function startScroll() {
  const run = scroller = { at: scrollY, last: 0, wait: 0, held: false, frame: 0 };
  const step = now => {
    if (scroller !== run) return;
    const passed = Math.min(100, now - (run.last || now)); run.last = now;
    if (run.held || now < run.wait) run.at = scrollY;   // a finger is moving the page: follow it, then carry on
    else {
      if (Math.abs(scrollY - run.at) > 3) run.at = scrollY;
      run.at += passed / 1000 * size * 1.38 / SECONDS_PER_LINE[speed - 1];
      scrollTo(0, run.at);
      if (run.at >= document.documentElement.scrollHeight - innerHeight - 1) return stopScroll();
    }
    run.frame = requestAnimationFrame(step);
  };
  run.frame = requestAnimationFrame(step); drawScroll();
}
function drawScroll() {
  const box = document.getElementById('scroller');
  if (!box) return;
  const pace = (by, name, label) => el('button', { 'aria-label': label, disabled: speed + by < 1 || speed + by > 9, onclick() { speed += by; store.set('speed', speed); drawScroll(); } }, icon(name));
  box.replaceChildren(el('button', { className: 'go', onclick() { scroller ? stopScroll() : startScroll(); } }, icon(scroller ? 'pause' : 'play'), scroller ? 'Pause' : 'Auto scroll'),
    ...(scroller ? [pace(-1, 'minus', 'Slower'), el('span', { textContent: 'Speed ' + speed }), pace(1, 'plus', 'Faster')] : []));
}
const hold = e => { if (scroller && !e.target.closest?.('#scroller')) scroller.held = true; };
const letGo = () => { if (scroller?.held) { scroller.held = false; scroller.wait = performance.now() + 1200; } };
addEventListener('touchstart', hold, { passive: true });
addEventListener('touchend', letGo); addEventListener('touchcancel', letGo);
addEventListener('wheel', () => { if (scroller) scroller.wait = performance.now() + 800; }, { passive: true });

/* ---------- suggest a song ---------- */
function suggest(title = '') {
  const t = el('input', { value: title, maxLength: 200, required: true }), n = el('input', { maxLength: 500 }), err = el('p', { className: 'err', hidden: true });
  const go = el('button', { className: 'btn main', textContent: 'Send suggestion' });
  const d = el('dialog', { onclose() { d.remove(); } }, el('form', { async onsubmit(e) {
    e.preventDefault(); err.hidden = true;
    if (!t.value.trim()) { t.focus(); return; }
    if (!db) { err.textContent = "Suggestions can't be sent from the preview."; err.hidden = false; return; }
    go.disabled = true;
    try { await send('suggest', { title: t.value, note: n.value, lang }); d.close(); toast('Suggestion sent. Thank you!'); }
    catch (e) { err.textContent = e.status === 429 ? "That's a lot of suggestions at once. Try again in an hour." : "The suggestion wasn't sent. Check your connection and try again."; err.hidden = false; }
    go.disabled = false;
  } }, el('h2', { textContent: 'Suggest a song' }), el('label', {}, 'Song title', t), el('label', {}, 'Artist or link (optional)', n), err,
    el('div', { className: 'row' }, go, el('button', { type: 'button', className: 'btn', textContent: 'Cancel', onclick() { d.close(); } }))));
  document.body.append(d); d.showModal(); (title ? n : t).focus();
}

/* ---------- admin ---------- */
async function checkAdmin() {
  if (!db || !store.get('token', '')) return;
  try { await send('check'); admin = true; } catch (e) { admin = e.status === undefined && admin; }
}
const adminBody = (...kids) => app.replaceChildren(bar(), el('div', { className: 'pad admin' }, ...kids));

async function adminPage() {
  document.title = 'Manage songs | PTL';
  if (!db) return adminBody(el('h1', { textContent: 'Manage songs' }), el('p', { textContent: "Songs can't be managed from the preview." }));
  if (!admin) return signIn();

  const asked = el('div', {}, el('p', { className: 'soft', textContent: 'Loading suggestions…' }));
  const text = el('textarea', { spellcheck: false, placeholder: '# Song title\n1. First line\nSecond line\n\nR: Chorus line\n\n2. First line\n\n--------\n\n# Next song' });
  const batchLang = el('select', { onchange() { check(); } }, el('option', { value: 'ro', textContent: 'Romanian' }), el('option', { value: 'en', textContent: 'English' })); batchLang.value = lang;
  const HELP = 'Put a row of dashes between songs. Start a song with # and a title, or leave that out everywhere to use first lines as titles.';
  const preview = el('p', { className: 'soft', textContent: HELP });
  const save = el('button', { className: 'btn main', textContent: 'Add songs', disabled: true, async onclick() {
    const list = readBatch(); save.disabled = true;
    if (await saveSongs(list)) { text.value = ''; check(); toast(list.length === 1 ? 'Added 1 song' : `Added ${list.length} songs`); } else save.disabled = false;
  } });
  const readBatch = () => [...new Map(parseSongs(text.value, batchLang.value).filter(s => s.lyrics).map(s => [s.id, s])).values()];
  function check() {
    const list = readBatch(), old = list.filter(s => songs.has(s.id)), empty = parseSongs(text.value, batchLang.value).filter(s => !s.lyrics);
    save.disabled = !list.length;
    preview.textContent = !text.value.trim() ? HELP
      : !list.length ? "No songs found yet. Each one needs a line starting with # and its title, then the lyrics."
      : `Found ${list.length}: ${list.map(s => s.title).join(', ')}.` + (old.length ? ` This replaces what's already in the app for ${old.map(s => s.title).join(', ')}.` : '')
        + (empty.length ? ` Skipping ${empty.map(s => s.title).join(', ')} (no lyrics).` : '');
  }
  text.addEventListener('input', check);
  adminBody(el('h1', { textContent: 'Manage songs' }), el('p', { className: 'soft', textContent: 'To change or delete a song, open it and tap Edit.' }),
    el('button', { className: 'btn main', textContent: 'Add one song', onclick() { location.hash = '#/edit/'; } }),
    el('h2', { textContent: 'Suggestions' }), asked,
    el('h2', { textContent: 'Add several at once' }), el('label', {}, 'Language', batchLang), el('label', {}, 'Paste songs here', text), preview, save,
    el('h2', { textContent: 'Your login' }), el('p', { textContent: 'You stay signed in on this device for 90 days.' }), signOutButton());
  try {
    const rows = (await send('suggestions')).suggestions;
    const none = () => el('p', { className: 'soft', textContent: 'No suggestions waiting.' });
    asked.replaceChildren(...(rows.length ? rows.map(r => {
      const box = el('div', { className: 'asked' }, el('strong', { textContent: r.title }),
        el('p', { className: 'soft', textContent: [r.note, new Date(r.created_at).toLocaleDateString()].filter(Boolean).join(', ') }),
        el('div', { className: 'row' }, el('button', { className: 'btn', textContent: 'Add this song', onclick() { draft = { title: r.title, lang: r.lang }; location.hash = '#/edit/'; } }),
          el('button', { className: 'btn', textContent: 'Clear', async onclick() {
            try { await send('clear', { id: r.id }); box.remove(); if (!asked.children.length) asked.append(none()); }
            catch { toast("That suggestion wasn't cleared. Try again."); }
          } })));
      return box;
    }) : [none()]));
  } catch { asked.replaceChildren(el('p', { textContent: "Suggestions didn't load. Check your connection and reopen this page." })); }
}
const signOutButton = () => el('button', { className: 'btn', textContent: 'Sign out', onclick() { store.set('token', ''); admin = false; route(); } });
function signIn() {
  const pass = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = el('p', { className: 'err', hidden: true }), go = el('button', { className: 'btn main', textContent: 'Sign in' });
  adminBody(el('h1', { textContent: 'Admin sign in' }), el('p', { className: 'soft', textContent: 'Only for the person who manages the songs. Everyone else can use PTL without a login.' }),
    el('form', { async onsubmit(e) {
      e.preventDefault(); go.disabled = true; err.hidden = true;
      try { store.set('token', (await send('login', { password: pass.value })).token); admin = true; route(); }
      catch (e) {
        err.textContent = { wrong_password: "That password isn't right.", slow_down: 'Too many tries. Wait 15 minutes, then try again.',
          no_password: 'No admin password is set. In Vercel, add ADMIN_PASSWORD (at least 10 characters) and redeploy.',
          not_connected: "The database isn't connected. In Vercel, add Neon under Storage and redeploy." }[e.message] || "Sign in didn't work. Check your connection and try again.";
        err.hidden = false; go.disabled = false;
      }
    } }, el('label', {}, 'Password', pass), err, go));
}
async function saveSongs(list) {
  try {
    await send('save', { songs: list });
    await loadDb(true); rebuild(); return true;
  } catch { toast("That wasn't saved. Check your connection, or sign in again from the Admin page."); return false; }
}
let draft = null;
function editPage(id) {
  if (!admin) { location.replace('#/admin'); return; }
  const song = songs.get(id) || { title: '', lang, author: '', lyrics: '', ...draft }, isNew = !songs.has(id); draft = null;
  const title = el('input', { value: song.title, required: true, maxLength: 200 }), author = el('input', { value: song.author, maxLength: 300 });
  const language = el('select', {}, el('option', { value: 'en', textContent: 'English' }), el('option', { value: 'ro', textContent: 'Romanian' })); language.value = song.lang;
  const lyrics = el('textarea', { value: song.lyrics, required: true, maxLength: 20000, rows: 16, placeholder: 'Verse 1\nFirst line\nSecond line\n\nChorus\nFirst line' });
  const save = el('button', { className: 'btn main', textContent: 'Save song' });
  adminBody(el('h1', { textContent: isNew ? 'Add a song' : 'Edit song' }), el('form', { async onsubmit(e) {
    e.preventDefault();
    const newId = isNew ? songId(title.value, language.value) : id;
    if (!plain(title.value)) { title.focus(); return; }
    if (isNew && songs.has(newId) && !confirm(`${songs.get(newId).title} is already in the app. Replace it?`)) return;
    save.disabled = true;
    if (await saveSongs([{ id: newId, title: title.value.trim(), lang: language.value, author: author.value.trim(), lyrics: tidy(lyrics.value.trim(), language.value) }])) { toast('Song saved'); location.hash = '#/song/' + encodeURIComponent(newId); }
    save.disabled = false;
  } }, el('label', {}, 'Title', title), el('label', {}, 'Author (optional)', author), el('label', {}, 'Language', language), el('label', {}, 'Lyrics', lyrics),
    el('p', { className: 'soft', textContent: 'Leave a blank line between verses. Type the chorus once, after verse 1, and the app repeats it after each verse.' }),
    el('div', { className: 'row' }, save, !isNew && el('button', { type: 'button', className: 'btn bad', textContent: 'Delete song', async onclick() {
      if (!confirm(`Delete ${song.title} from the app for everyone?`)) return;
      try {
        // A song from songs.txt can't be erased from here, so it is marked hidden instead.
        if (fileSongs.some(s => s.id === id)) await send('save', { songs: [{ id, title: song.title, lang: song.lang, author: song.author, lyrics: '', hidden: true }] });
        else await send('delete', { id });
        await loadDb(true); rebuild(); toast('Song deleted'); location.hash = '#/';
      } catch { toast("The song wasn't deleted. Check your connection and try again."); }
    } }))));
  scrollTo(0, 0);
}

/* ---------- pages ---------- */
let page = 'home';
function route() {
  const [, name = '', id = ''] = location.hash.split('/');
  const next = name === 'song' ? 'song' : name === 'edit' ? 'edit' : name === 'admin' ? 'admin' : 'home';
  if (next !== 'song') { lock?.release?.().catch(() => {}); lock = null; }
  page = next; stopScroll(); document.body.classList.toggle('on-song', next === 'song');
  if (next === 'song') songPage(decodeURIComponent(id));
  else if (next === 'edit') editPage(decodeURIComponent(id));
  else if (next === 'admin') { scrollTo(0, 0); adminPage(); }
  else home();
}
addEventListener('scroll', () => { if (page === 'home' && document.getElementById('list')) homeScroll = scrollY; }, { passive: true });
addEventListener('hashchange', route);
history.scrollRestoration = 'manual';

route();
await Promise.all([loadSongs(), loadSession(), checkAdmin()]);
route();

// Other phones' changes show up within about 5 seconds, or 15 while reading a song.
// This is also what drops songs once their 24 hours are up.
let tick = 0;
setInterval(() => {
  if (document.hidden) return;
  if (page !== 'song' || ++tick % 3 === 0) loadSession();
  if (page === 'home' && document.querySelectorAll('.board li').length !== live().length) drawSession();
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadSession(); stayAwake(); } });
