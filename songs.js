// Song text format, and search. No page code in here, so it can be tested on its own.

const LABEL = /^(verse|chorus|refrain|bridge|pre-chorus|intro|ending|tag|strofa|cor|refren|final)\s*\d*\s*(\(x\d\))?\s*:?$/i;
const CHORUS = /^(chorus|refrain|cor|refren)\b/i;

export const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/['’‘`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export const songId = (title, lang = 'en') => (lang === 'en' ? '' : lang + '-') + plain(title).replace(/ /g, '-');

// Turns songbook style (1. / R: / C: / "/: ... :/") into labelled verses. Safe to run twice.
export function tidy(lyrics, lang = 'en') {
  const word = lang === 'ro' ? { verse: 'Strofa', chorus: 'Refren', end: 'Final' } : { verse: 'Verse', chorus: 'Chorus', end: 'Ending' };
  let text = lyrics.replace(/\r\n?/g, '\n');
  if (lang === 'ro') text = text.replace(/ş/g, 'ș').replace(/Ş/g, 'Ș').replace(/ţ/g, 'ț').replace(/Ţ/g, 'Ț');
  const blocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const hasR = blocks.some(b => /^(R|Ref|Refren|Cor|Chorus)\s*[:.]/i.test(b));
  const out = blocks.map(b => {
    let label = '', body = b, m;
    if (LABEL.test(b.split('\n')[0].trim())) return { body: b, done: true };
    if ((m = b.match(/^(\d{1,2})\s*[.)]\s*/))) { label = `${word.verse} ${m[1]}`; body = b.slice(m[0].length); }
    else if ((m = b.match(/^(R|Ref|Refren|Cor|Chorus)\s*[:.]\s*/i))) { label = word.chorus; body = b.slice(m[0].length); }
    else if ((m = b.match(/^C\s*:\s*/))) { label = hasR ? word.end : word.chorus; body = b.slice(m[0].length); }
    const twice = body.match(/^[\/|]{1,2}:\s*([\s\S]*?)\s*:[\/|]{1,2}\s*$/);
    if (twice && label) { label += ' (x2)'; body = twice[1]; }
    return { label, body };
  });
  // The first verse is often left without its number.
  if (out[0] && !out[0].done && !out[0].label && out.some(o => o.label === word.verse + ' 2')) out[0].label = word.verse + ' 1';
  return out.map(o => (o.label ? o.label + '\n' : '') + o.body).join('\n\n');
}

// Many songs in one text: each starts with "# Title". With no # lines, songs are split
// by a row of dashes and named after their first line.
export function parseSongs(text, defaultLang = 'en') {
  text = text.replace(/\r\n?/g, '\n');
  if (!/^#[ \t]+/m.test(text)) text = text.split(/^\s*[-_=*]{3,}\s*$/m).map(c => c.trim()).filter(Boolean).map(c => {
    const first = c.split('\n').map(l => l.trim()).find(l => l && !LABEL.test(l)) || '';
    return `# ${first.replace(/^(\d{1,2}\s*[.)]|R\s*:)\s*/, '').replace(/^[\/|]+:\s*/, '').replace(/[\s,.;:!?]+$/, '').slice(0, 200)}\n\n${c}`;
  }).join('\n\n');
  return text.split(/^#[ \t]+/m).slice(1).map(chunk => {
    const lines = chunk.split('\n');
    const song = { title: lines.shift().trim(), lang: defaultLang, author: '', lyrics: '' };
    while (lines.length) {
      const m = lines[0].match(/^(author|language)\s*:\s*(.*)$/i);
      if (m) {
        if (m[1].toLowerCase() === 'author') song.author = m[2].trim();
        else song.lang = /^ro/i.test(m[2].trim()) ? 'ro' : 'en';
      } else if (lines[0].trim()) break;
      lines.shift();
    }
    song.lyrics = tidy(lines.map(l => l.trimEnd()).filter(l => !/^\s*[-_=*]{3,}\s*$/.test(l)).join('\n').trim(), song.lang);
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
  const verse = s => /^(verse|strofa)/i.test(s.label), last = all.at(-1);
  const end = last && /^(ending|final)/i.test(last.label) ? [last] : [], body = end.length ? all.slice(0, -1) : all;
  const simple = body.filter(s => s.chorus).length === 1 && at === 1 && body.every(s => s.chorus || verse(s));
  if (!simple) return all;
  return [...body.filter(verse).flatMap(v => [v, all[at]]), ...end];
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
