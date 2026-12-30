// Everything the app can ask the server to do. `q(text, params)` runs one SQL statement and returns rows.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

const TABLES = [
  `create table if not exists songs (
    id text primary key, title text not null, lang text not null default 'en', author text not null default '',
    lyrics text not null default '', hidden boolean not null default false,
    linked_song text, updated_at timestamptz not null default now())`,
  `create table if not exists session_songs (
    song_id text primary key, added_at timestamptz not null default clock_timestamp(), removed_at timestamptz)`,
  `create table if not exists suggestions (
    id bigint generated always as identity primary key, title text not null, note text not null default '',
    lang text not null default 'en', created_at timestamptz not null default now())`,
  `create table if not exists attempts (kind text not null, who text not null, at timestamptz not null default now())`
];
const TOKEN_DAYS = 90, MIN_PASSWORD = 10;

class Problem extends Error { constructor(status, code) { super(code); this.status = status; } }
const json = (body, status = 200, cache = 'no-store') =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': cache } });
const text = (v, max, need = false) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > max || (need && !s)) throw new Problem(400, 'bad_input');
  return s;
};
const language = v => (v === 'ro' ? 'ro' : 'en');
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export function makeHandlers(q, password) {
  let ready;
  const setUp = () => ready ??= (async () => { for (const t of TABLES) await q(t); })().catch(e => { ready = null; throw e; });

  const sign = until => createHmac('sha256', 'ptl-admin:' + password).update(String(until)).digest('base64url');
  const isAdmin = req => {
    const [until, mark] = (req.headers.get('authorization') || '').replace(/^Bearer /, '').split('.');
    return password.length >= MIN_PASSWORD && !!mark && Number(until) > Date.now() && same(mark, sign(until));
  };
  const session = () => q(`select song_id, added_at from session_songs
    where removed_at is null and added_at > now() - interval '24 hours' order by added_at`);

  // Slows down password guessing and suggestion spam, per connection.
  async function limit(req, kind, max, minutes) {
    const ip = req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',')[0] || 'unknown';
    const who = createHash('sha256').update(kind + ip).digest('hex').slice(0, 24);
    await q(`delete from attempts where at < now() - interval '1 day'`);
    const [{ n }] = await q(`select count(*)::int n from attempts where kind = $1 and who = $2 and at > now() - make_interval(mins => $3::int)`, [kind, who, minutes]);
    if (n >= max) throw new Problem(429, 'slow_down');
    return () => q(`insert into attempts (kind, who) values ($1, $2)`, [kind, who]);
  }

  const open = {
    async add({ id }) {
      id = text(id, 200, true);
      await q(`delete from session_songs where added_at <= now() - interval '24 hours'
        or (removed_at is not null and removed_at < now() - interval '1 hour')`);
      await q(`insert into session_songs as s (song_id) select $1::text
        where (select count(*) from session_songs where removed_at is null) < 60
        on conflict (song_id) do update set added_at = clock_timestamp(), removed_at = null where s.removed_at is not null`, [id]);
      const now = await session();
      if (!now.some(s => s.song_id === id)) throw new Problem(409, 'session_full');
      return { session: now };
    },
    async remove({ id }) {
      await q(`update session_songs set removed_at = now() where song_id = $1 and removed_at is null`, [text(id, 200, true)]);
      return { session: await session() };
    },
    // Puts the song back in its old place, with its original 24 hours.
    async undo({ id }) {
      await q(`update session_songs set removed_at = null where song_id = $1`, [text(id, 200, true)]);
      return { session: await session() };
    },
    async suggest({ title, note, lang }, req) {
      title = text(title, 200, true); note = text(note, 500);
      const count = await limit(req, 'suggest', 30, 60);
      await q(`insert into suggestions (title, note, lang) select $1::text, $2::text, $3::text where (select count(*) from suggestions) < 500`, [title, note, language(lang)]);
      await count();
      return {};
    },
    async login({ password: given }, req) {
      if (password.length < MIN_PASSWORD) throw new Problem(503, 'no_password');
      const count = await limit(req, 'login', 10, 15);
      if (typeof given !== 'string' || !same(given, password)) { await count(); throw new Problem(401, 'wrong_password'); }
      const until = Date.now() + TOKEN_DAYS * 864e5;
      return { token: until + '.' + sign(until) };
    }
  };
  const adminOnly = {
    async check() { return {}; },
    async suggestions() { return { suggestions: await q(`select id::text, title, note, lang, created_at from suggestions order by created_at desc`) }; },
    async clear({ id }) { await q(`delete from suggestions where id::text = $1`, [text(id, 30, true)]); return {}; },
    async save({ songs }) {
      if (!Array.isArray(songs) || !songs.length || songs.length > 1000) throw new Problem(400, 'bad_input');
      const rows = songs.map(s => ({ id: text(s?.id, 210, true), title: text(s.title, 200, true), lang: language(s.lang), author: text(s.author, 300), lyrics: text(s.lyrics, 20000), hidden: s.hidden === true }));
      await q(`insert into songs (id, title, lang, author, lyrics, hidden)
        select id, title, lang, author, lyrics, hidden from jsonb_to_recordset($1::text::jsonb) as x(id text, title text, lang text, author text, lyrics text, hidden boolean)
        on conflict (id) do update set title = excluded.title, lang = excluded.lang, author = excluded.author,
          lyrics = excluded.lyrics, hidden = excluded.hidden, updated_at = now()`, [JSON.stringify(rows)]);
      return {};
    },
    async delete({ id }) { await q(`delete from songs where id = $1`, [text(id, 210, true)]); return {}; }
  };

  const run = async work => {
    try {
      if (!q) throw new Problem(503, 'not_connected');
      await setUp();
      return await work();
    } catch (e) {
      if (e instanceof Problem) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'server' }, 500);
    }
  };
  return {
    GET: req => run(async () => {
      const get = new URL(req.url, 'http://ptl').searchParams.get('get');
      // Many phones ask at once, so Vercel shares one answer between them for a few seconds.
      if (get === 'session') return json(await session(), 200, 'public, max-age=0, s-maxage=3');
      if (get === 'songs') return json(await q(`select id, title, lang, author, lyrics, hidden from songs order by id`), 200, 'public, max-age=0, s-maxage=15');
      throw new Problem(404, 'not_found');
    }),
    POST: req => run(async () => {
      let body; try { body = await req.json(); } catch { throw new Problem(400, 'bad_input'); }
      const name = String(body?.action);
      if (Object.hasOwn(open, name)) return json(await open[name](body, req));
      if (!Object.hasOwn(adminOnly, name)) throw new Problem(404, 'not_found');
      if (!isAdmin(req)) throw new Problem(401, 'sign_in');
      return json(await adminOnly[name](body, req));
    })
  };
}
