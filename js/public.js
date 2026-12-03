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

/* ---------- Open Library (livros) ---------- */
export async function openLibrarySearch(q) {
  const p = new URLSearchParams({ q, limit: '8', fields: 'key,title,author_name,first_publish_year,cover_i,subject' });
  const r = await getJson(`https://openlibrary.org/search.json?${p}`);
  const { docs = [] } = await r.json();
  return docs.map(d => ({
    title: d.title,
    author: (d.author_name || []).slice(0, 2).join(', '),
    year: d.first_publish_year ? String(d.first_publish_year) : '',
    cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
    url: `https://openlibrary.org${d.key}`,
    chess: (d.subject || []).some(s => /chess|xadrez|ajedrez|échecs|schach/i.test(s)),
  })).sort((a, b) => b.chess - a.chess);
}
