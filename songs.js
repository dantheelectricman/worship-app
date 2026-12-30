// Song text format, and search. No page code in here, so it can be tested on its own.

const LABEL = /^(verse|chorus|refrain|bridge|pre-chorus|intro|ending|tag|strofa|cor|refren)\s*\d*\s*:?$/i;
const CHORUS = /^(chorus|refrain|cor|refren)\b/i;

export const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/['’‘`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export const songId = (title, lang = 'en') => (lang === 'en' ? '' : lang + '-') + plain(title).replace(/ /g, '-');

// Many songs in one text: each starts with "# Title".
export function parseSongs(text) {
  return text.replace(/\r\n?/g, '\n').split(/^#[ \t]+/m).slice(1).map(chunk => {
    const lines = chunk.split('\n');
    const song = { title: lines.shift().trim(), lang: 'en', author: '', lyrics: '' };
    while (lines.length) {
      const m = lines[0].match(/^(author|language)\s*:\s*(.*)$/i);
      if (m) {
        if (m[1].toLowerCase() === 'author') song.author = m[2].trim();
        else song.lang = /^ro/i.test(m[2].trim()) ? 'ro' : 'en';
      } else if (lines[0].trim()) break;
      lines.shift();
    }
    song.lyrics = lines.map(l => l.trimEnd()).join('\n').trim();
    song.id = songId(song.title, song.lang);
    return song;
  }).filter(s => s.id && s.title);
}

export function stanzas(lyrics) {
  return lyrics.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean).map(b => {
    const lines = b.split('\n').map(l => l.trim());
    const label = LABEL.test(lines[0]) ? lines.shift().replace(/\s*:$/, '') : '';
    return { label, lines, chorus: CHORUS.test(label) };
  }).filter(s => s.lines.length);
}

// A chorus written once is shown after every verse, so nobody has to scroll back up.
export function singOrder(lyrics) {
  const all = stanzas(lyrics), at = all.findIndex(s => s.chorus);
  const simple = all.filter(s => s.chorus).length === 1 && at === 1
    && all.every(s => s.chorus || /^(verse|strofa)/i.test(s.label));
  if (!simple) return all;
  return all.filter(s => !s.chorus).flatMap(v => [v, all[at]]);
}

export const sortTitle = s => plain(s.title);

export function indexSongs(songs) {
  const list = songs.map(song => {
    const lines = stanzas(song.lyrics).flatMap(s => s.lines);
    return { song, lines, title: ' ' + plain(song.title), body: ' ' + lines.map(plain).join(' '), sort: sortTitle(song) };
  }).sort((a, b) => a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0);
  const vocab = new Set(list.flatMap(e => (e.title + e.body).split(' ')).filter(Boolean));
  return { list, vocab: [...vocab] };
}

function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = [], prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = prev; prev = row;
  }
  return prev[b.length];
}

// Returns [{song, line}], best match first. `line` is the lyric that matched, if the title didn't.
export function search(index, query) {
  const q = plain(query);
  if (!q) return index.list.map(e => ({ song: e.song, line: '' }));
  const words = [...new Set(q.split(' '))].map(w => {
    if (w.length < 4 || index.vocab.some(v => v.startsWith(w))) return [w];
    const max = w.length >= 8 ? 2 : 1;
    const near = index.vocab.map(v => [distance(w, v, max), v]).filter(([d]) => d <= max).sort((a, b) => a[0] - b[0]);
    return near.length ? near.filter(([d]) => d === near[0][0]).map(([, v]) => v) : [w];
  });
  const has = (text, alts) => alts.some(w => text.includes(' ' + w));
  const need = words.length < 3 ? words.length : Math.ceil(words.length * 0.6);
  const found = [];
  for (const e of index.list) {
    const inTitle = words.filter(w => has(e.title, w)).length;
    const hit = words.filter(w => has(e.title, w) || has(e.body, w)).length;
    if (hit < need) continue;
    let score = hit / words.length * 100 + inTitle / words.length * 40;
    if (e.title.startsWith(' ' + q)) score += 60;
    else if (e.title.includes(' ' + q)) score += 50;
    if (e.body.includes(' ' + q)) score += 45;
    let line = '', best = 0;
    if (inTitle < words.length) for (let i = 0; i < e.lines.length; i++) {
      const one = ' ' + plain(e.lines[i]), two = one + ' ' + plain(e.lines[i + 1] || '');
      const n = words.filter(w => has(one, w)).length + (one.includes(' ' + q) ? 2 : two.includes(' ' + q) ? 1 : 0);
      if (n > best) { best = n; line = e.lines[i]; }
    }
    score += Math.min(best, words.length) / words.length * 20;
    found.push({ song: e.song, line, score, full: hit === words.length });
  }
  const exact = found.filter(f => f.full);
  return (exact.length ? exact : found).sort((a, b) => b.score - a.score).slice(0, 60);
}
