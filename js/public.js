// APIs públicas e gratuitas (sem chave): Lichess, Chess.com, base de mestres do Lichess e Open Library.

async function getJson(url, opts) {
  let r;
  try { r = await fetch(url, opts); } catch { throw new Error('Sem conexão com o serviço. Verifique a internet.'); }
  if (r.status === 404) throw new Error('Jogador não encontrado.');
  if (r.status === 429) throw new Error('Muitas buscas seguidas. Aguarde um minuto.');
  if (!r.ok) throw new Error(`O serviço respondeu com erro ${r.status}.`);
  return r;
}

const pgnHeader = (pgn, k) => (pgn.match(new RegExp(`\\[${k} "([^"]*)"\\]`)) || [])[1] || '';

/* ---------- Lichess ---------- */
export async function lichessGames({ user, vs, perf, max = 30 }) {
  const p = new URLSearchParams({ max, opening: 'true', pgnInJson: 'true', clocks: 'false', evals: 'false' });
  if (vs) p.set('vs', vs);
  if (perf) p.set('perfType', perf);
  const r = await getJson(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?${p}`, { headers: { Accept: 'application/x-ndjson' } });
  const text = await r.text();
  return text.split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(g => g.variant === 'standard' || g.variant === 'fromPosition').map(g => {
    const name = s => s.user?.name || (s.aiLevel ? `Stockfish nível ${s.aiLevel}` : 'Anônimo');
    const rating = s => s.rating ? ` (${s.rating})` : '';
    return {
      type: 'game',
      white: name(g.players.white) + rating(g.players.white),
      black: name(g.players.black) + rating(g.players.black),
      event: `Lichess · ${g.speed}`,
      year: new Date(g.createdAt).toLocaleDateString('pt-BR'),
      result: g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : g.status === 'draw' || g.status === 'stalemate' ? '1/2-1/2' : '*',
      opening: g.opening?.name || '',
      pgn: g.pgn || g.moves || '',
      source: `https://lichess.org/${g.id}`,
    };
  });
}

export async function lichessAutocomplete(term) {
  if (term.length < 3) return [];
  const r = await fetch(`https://lichess.org/api/player/autocomplete?term=${encodeURIComponent(term)}&object=true`);
  if (!r.ok) return [];
  return (await r.json()).result.map(u => u.name);
}

/* ---------- Chess.com ---------- */
export async function chesscomGames({ user, vs, perf, max = 30, months = 12 }) {
  const u = user.toLowerCase().trim();
  const r = await getJson(`https://api.chess.com/pub/player/${encodeURIComponent(u)}/games/archives`);
  const archives = (await r.json()).archives.slice().reverse().slice(0, months);
  const out = [];
  for (const url of archives) {
    const { games = [] } = await (await getJson(url)).json();
    for (const g of games.slice().reverse()) {
      if (g.rules !== 'chess') continue;
      if (perf && g.time_class !== perf) continue;
      const w = g.white.username, b = g.black.username;
      if (vs && ![w, b].some(n => n.toLowerCase() === vs.toLowerCase().trim())) continue;
      const res = g.white.result === 'win' ? '1-0' : g.black.result === 'win' ? '0-1' : '1/2-1/2';
      out.push({
        type: 'game',
        white: `${w} (${g.white.rating})`, black: `${b} (${g.black.rating})`,
        event: `Chess.com · ${g.time_class}`,
        year: new Date(g.end_time * 1000).toLocaleDateString('pt-BR'),
        result: res,
        opening: decodeURIComponent((pgnHeader(g.pgn, 'ECOUrl').split('/openings/')[1] || '').replace(/-/g, ' ')).slice(0, 60),
        pgn: g.pgn, source: g.url,
      });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/* ---------- Base de mestres do Lichess (por posição) ---------- */
export async function mastersAtPosition(fen) {
  const r = await getJson(`https://explorer.lichess.ovh/masters?fen=${encodeURIComponent(fen)}&moves=10&topGames=15`);
  return r.json();
}

export async function mastersPgn(id) {
  const r = await getJson(`https://explorer.lichess.ovh/masters/pgn/${id}`);
  return r.text();
}

/* ---------- Livros: Open Library + BrasilAPI (ISBN brasileiro) ---------- */

// Livros de xadrez conhecidos em português, com o título original (quando é tradução).
export const PT_CATALOG = [
  { title: 'Meu Sistema', author: 'Aron Nimzowitsch', original: 'My System' },
  { title: 'Fundamentos do Xadrez', author: 'José Raúl Capablanca', original: 'Chess Fundamentals' },
  { title: 'Bobby Fischer Ensina Xadrez', author: 'Bobby Fischer', original: 'Bobby Fischer Teaches Chess' },
  { title: 'Pense como um Grande Mestre', author: 'Alexander Kotov', original: 'Think Like a Grandmaster' },
  { title: 'Xadrez para Leigos', author: 'James Eade', original: 'Chess for Dummies' },
  { title: 'Xadrez Básico', author: "Orfeu Gilberto D'Agostini", original: '' },
  { title: 'Aprenda Xadrez com Garry Kasparov', author: 'Garry Kasparov', original: '' },
  { title: 'Manual de Aberturas de Xadrez', author: 'Márcio Lazzarotto', original: '' },
];

const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const SMALL = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'o', 'a', 'os', 'as', 'em', 'no', 'na', 'com', 'para', 'por', 'um', 'uma']);
const titleCase = s => s === s.toUpperCase()
  ? s.toLowerCase().split(' ').map((w, i) => i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
  : s;

export const isIsbn = q => /^[\d\s-]{9,17}[\dXx]$/.test(q.trim()) && [10, 13].includes(q.replace(/[^\dXx]/g, '').length);

function matchCatalog(q) {
  const n = norm(q);
  return PT_CATALOG.find(c => n.includes(norm(c.title)) || (c.original && n.includes(norm(c.original))));
}

async function olSearch(q, extra = {}) {
  const p = new URLSearchParams({ q, limit: '10', fields: 'key,title,author_name,first_publish_year,cover_i,subject,language,isbn', ...extra });
  const r = await getJson(`https://openlibrary.org/search.json?${p}`);
  return (await r.json()).docs || [];
}

const olToBook = d => ({
  key: d.key,
  title: d.title,
  author: (d.author_name || []).slice(0, 2).join(', '),
  year: d.first_publish_year ? String(d.first_publish_year) : '',
  cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
  url: `https://openlibrary.org${d.key}`,
  pt: (d.language || []).includes('por'),
  chess: /chess|xadrez|ajedrez|échecs|schach|xeque/i.test([d.title, ...(d.subject || [])].join(' ')),
});

/** Busca por título/autor, priorizando edições em português e livros de xadrez. */
export async function bookSearch(q) {
  if (isIsbn(q)) return [await isbnLookup(q)];
  const cat = matchCatalog(q);
  const jobs = [olSearch(q, { language: 'por' }), olSearch(q)];
  if (cat?.original) jobs.push(olSearch(`${cat.original} ${cat.author.split(' ').pop()}`));
  let docs = (await Promise.allSettled(jobs)).flatMap(r => r.status === 'fulfilled' ? r.value : []);
  if (!docs.some(d => olToBook(d).chess)) {
    // Sem livro de xadrez: tenta palavra a palavra (geralmente acha pelo autor).
    const words = norm(q).split(' ').filter(w => w.length >= 5 && !['xadrez', 'chess', 'livro', 'manual'].includes(w)).slice(0, 2);
    const more = await Promise.allSettled(words.map(w => olSearch(`${w} subject:chess`)));
    docs = docs.concat(more.flatMap(r => r.status === 'fulfilled' ? r.value : []));
  }
  const seen = new Set();
  const books = docs.map(olToBook).filter(b => !seen.has(b.key) && seen.add(b.key));
  if (cat) {
    // A edição em português pode não estar na Open Library: mostra o livro do catálogo primeiro,
    // usando a capa da obra original quando houver.
    const orig = cat.original && books.find(b => norm(b.title).startsWith(norm(cat.original)));
    books.unshift({ key: 'cat:' + cat.title, title: cat.title, author: cat.author, year: '', cover: orig?.cover || '', url: orig?.url || '', pt: true, chess: true, original: cat.original });
  }
  const score = b => (b.chess ? 4 : 0) + (b.pt ? 2 : 0) + (b.cover ? 1 : 0);
  return books.filter(b => b.chess || b.pt).sort((a, b) => score(b) - score(a)).slice(0, 12);
}

/** Livro pelo ISBN: BrasilAPI (CBL/Mercado Editorial — ótima para livros brasileiros), depois Open Library. */
export async function isbnLookup(raw) {
  const isbn = raw.replace(/[^\dXx]/g, '');
  const olCover = `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
  try {
    const r = await fetch(`https://brasilapi.com.br/api/isbn/v1/${isbn}`);
    if (r.ok) {
      const d = await r.json();
      return {
        key: 'isbn:' + isbn, isbn, title: titleCase(d.title + (d.subtitle ? `: ${d.subtitle}` : '')),
        author: (d.authors || []).map(titleCase).join(', '), year: d.year ? String(d.year) : '',
        publisher: d.publisher || '', cover: d.cover_url || olCover, url: '', pt: isbn.startsWith('97885') || isbn.startsWith('85'), chess: true,
      };
    }
  } catch { /* tenta a Open Library */ }
  const r = await fetch(`https://openlibrary.org/isbn/${isbn}.json`);
  if (!r.ok) throw new Error('ISBN não encontrado. Confira os números ou procure pelo título.');
  const d = await r.json();
  return {
    key: 'isbn:' + isbn, isbn, title: d.title, author: d.by_statement || '', year: (d.publish_date || '').slice(-4),
    publisher: (d.publishers || [])[0] || '', cover: olCover, url: `https://openlibrary.org${d.key}`,
    pt: (d.languages || []).some(l => l.key.endsWith('/por')), chess: true,
  };
}

/** Lê o código de barras (ISBN) de uma foto, quando o navegador suporta (Chrome no Android). */
export const canScanBarcode = () => 'BarcodeDetector' in window;
export async function readIsbnFromImage(file) {
  const det = new window.BarcodeDetector({ formats: ['ean_13'] });
  const codes = await det.detect(await createImageBitmap(file));
  const isbn = codes.map(c => c.rawValue).find(v => /^97[89]\d{10}$/.test(v));
  if (!isbn) throw new Error('Não achei um código de barras de livro na foto. Tente mais perto e com boa luz.');
  return isbn;
}
