import { Chess } from 'https://esm.sh/chess.js@1.0.0';
import { Board, parseFen, mapToFen, miniBoard, pieceUrl, START_FEN } from './board.js';
import { store, uid } from './store.js';
import * as ai from './claude.js';
import * as pub_ from './public.js';
import * as kindle from './kindle.js';

/* ---------------- utilidades ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FIG = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘' };
const fig = san => esc(san).replace(/^[KQRBN]/, m => FIG[m]).replace(/=([QRBN])/, (_, m) => '=' + FIG[m]);
const save = () => store.save();

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}

function modal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  const close = () => { m.hidden = true; m.innerHTML = ''; };
  m.onclick = e => { if (e.target === m || e.target.closest('[data-close]')) close(); };
  return { el: m, close };
}

const thinking = msg => `<div class="thinking"><div class="hop"><i></i><i></i><i></i><i></i><i></i><i></i><img src="${pieceUrl('N')}" alt=""></div><p>${esc(msg)}</p></div>`;

let audio;
function sound(capture) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'triangle'; o.frequency.value = capture ? 180 : 260;
    g.gain.setValueAtTime(0.18, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.09);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.1);
  } catch { /* sem som */ }
}

/* ---------------- PGN ---------------- */
export function parsePgn(pgn = '') {
  const headers = {};
  pgn.replace(/\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]/g, (_, k, v) => { headers[k] = v; });
  let body = pgn.replace(/\[[^\]]*\]/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  let prev;
  do { prev = body; body = body.replace(/\([^()]*\)/g, ' '); } while (body !== prev);
  body = body.replace(/\$\d+/g, ' ').replace(/\d+\.+/g, ' ');
  const sans = body.split(/\s+/)
    .filter(t => t && !/^(1-0|0-1|1\/2-1\/2|½-½|\*)$/.test(t))
    .map(t => t.replace(/e\.?p\.?$/i, '').replace(/[!?+#]+$/, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O'))
    .filter(Boolean);
  // Notação portuguesa (R rei, D dama, T torre, B bispo, C cavalo) → inglesa.
  const pt = sans.some(t => /^[CDT]/.test(t) || /[18]=?[DTC]$/.test(t));
  if (pt) {
    const P = { R: 'K', D: 'Q', T: 'R', B: 'B', C: 'N' };
    for (let i = 0; i < sans.length; i++) {
      sans[i] = sans[i]
        .replace(/^([RDTBC])/, (_, c) => P[c])
        .replace(/([a-h][18])=?([DTBC])$/, (_, sq, c) => `${sq}=${P[c]}`);
    }
  }
  return { headers, sans, pt };
}

function newGame(fen) { try { return new Chess(fen); } catch { return null; } }

function buildLine(startFen, sans) {
  const g = newGame(startFen);
  const line = [{ fen: startFen }];
  if (!g) return { line, failed: sans[0] ?? null };
  line[0].fen = g.fen();
  for (const san of sans) {
    try {
      const m = g.move(san);
      line.push({ fen: g.fen(), san: m.san, from: m.from, to: m.to });
    } catch { return { line, failed: san }; }
  }
  return { line, failed: null };
}

function linePgn(line, headers = {}) {
  const h = { Event: '?', White: '?', Black: '?', Result: '*', ...headers };
  if (line[0].fen !== new Chess().fen()) { h.SetUp = '1'; h.FEN = line[0].fen; }
  const head = Object.entries(h).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n');
  const startTurn = parseFen(line[0].fen).turn;
  let num = +(line[0].fen.split(' ')[5] || 1), s = '';
  for (let i = 1; i < line.length; i++) {
    const white = (i % 2 === 1) === (startTurn === 'w');
    if (white) s += `${num}. `; else if (i === 1) s += `${num}... `;
    s += line[i].san + ' ';
    if (!white) num++;
  }
  return `${head}\n\n${s}${h.Result}`;
}

/** Converte um item vindo do Claude num item da biblioteca (ou null se inútil). */
function normalizeItem(raw, extra = {}) {
  const base = { id: uid(), createdAt: Date.now(), source: raw.source || '', note: raw.note || raw.caption || '', ...extra };
  if (raw.type === 'diagram') {
    const p = parseFen(raw.fen);
    if (!p) return null;
    return { ...base, kind: 'diagram', title: raw.caption?.slice(0, 80) || 'Diagrama', fen: raw.fen.trim(), playable: !!newGame(raw.fen.trim()) };
  }
  const { headers, sans } = parsePgn(raw.pgn || '');
  const start = headers.FEN || START_FEN;
  const { line, failed } = buildLine(start, sans);
  const white = raw.white || headers.White || '?', black = raw.black || headers.Black || '?';
  return {
    ...base, kind: 'game',
    title: `${white} – ${black}`, white, black,
    event: raw.event || headers.Event || '', year: raw.year || (headers.Date || '').slice(0, 4),
    result: raw.result || headers.Result || '', opening: raw.opening || headers.Opening || '',
    pgn: raw.pgn || '', fen: line.at(-1).fen, moves: line.length - 1,
    verified: !!sans.length && !failed, partial: !!failed && line.length > 1,
  };
}

/* ---------------- estudo (tabuleiro) ---------------- */
const S = {
  line: [{ fen: START_FEN }], idx: 0, saved: null, headers: {}, title: 'Posição inicial', sub: '', note: '',
  itemId: null, failed: null,
  editing: false, editMap: {}, editTurn: 'w', tool: 'P', refImage: null, editCaption: '',
};

const board = new Board($('#board'), {
  isEditing: () => S.editing,
  legalTargets: sq => {
    const g = newGame(S.line[S.idx].fen);
    return g ? g.moves({ square: sq, verbose: true }).map(m => m.to) : [];
  },
  onMove,
  onEdit(sq, erase) {
    if (erase || S.tool === 'x' || S.editMap[sq] === S.tool) delete S.editMap[sq];
    else S.editMap[sq] = S.tool;
    board.setMap({ ...S.editMap });
  },
});

function askPromotion(color) {
  return new Promise(resolve => {
    const ps = ['q', 'r', 'b', 'n'].map(p => color === 'w' ? p.toUpperCase() : p);
    const m = modal(`<h3>Promover para</h3><div class="promo">${ps.map(p => `<button data-p="${p.toLowerCase()}"><img src="${pieceUrl(p)}" alt="${p}"></button>`).join('')}</div>`);
    m.el.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { m.close(); resolve(b.dataset.p); });
    const old = m.el.onclick;
    m.el.onclick = e => { if (e.target === m.el) { resolve(null); } old(e); };
  });
}

async function onMove(from, to, promo) {
  const g = newGame(S.line[S.idx].fen);
  if (!g) return;
  const piece = g.get(from);
  let promotion = promo;
  if (!promotion && piece?.type === 'p' && (to[1] === '8' || to[1] === '1')) {
    promotion = await askPromotion(piece.color);
    if (!promotion) { renderStudy(); return; }
  }
  let mv;
  try { mv = g.move({ from, to, promotion }); } catch { return; }
  const next = S.line[S.idx + 1];
  if (next && next.san === mv.san) S.idx++;
  else {
    if (!S.saved && S.line.length > 1) S.saved = { line: S.line, idx: S.idx };
    S.line = S.line.slice(0, S.idx + 1);
    S.line.push({ fen: g.fen(), san: mv.san, from: mv.from, to: mv.to });
    S.idx++;
  }
  sound(!!mv.captured);
  renderStudy();
}

function loadStudy({ startFen = START_FEN, sans = [], headers = {}, title, sub = '', note = '', itemId = null, toEnd = false }) {
  const { line, failed } = buildLine(startFen, sans);
  Object.assign(S, { line, idx: toEnd ? line.length - 1 : 0, saved: null, headers, title: title || 'Estudo', sub, note, itemId, failed, editing: false });
  renderStudy();
}

function openItem(item) {
  if (item.kind === 'diagram') {
    loadStudy({ startFen: item.fen, title: item.title, note: item.note, itemId: item.id });
  } else {
    const { headers, sans } = parsePgn(item.pgn);
    loadStudy({
      startFen: headers.FEN || START_FEN, sans, headers, title: item.title,
      sub: [item.event, item.year, item.result].filter(Boolean).join(' · '), note: item.note, itemId: item.id,
    });
  }
  location.hash = '#/tabuleiro';
}

function go(i) { S.idx = Math.max(0, Math.min(S.line.length - 1, i)); renderStudy(); }

function checkSquare(fen) {
  const g = newGame(fen);
  if (!g || !g.inCheck()) return null;
  const k = g.turn() === 'w' ? 'K' : 'k';
  return Object.entries(parseFen(fen).map).find(([, p]) => p === k)?.[0] ?? null;
}

function statusText(fen) {
  const g = newGame(fen);
  if (!g) return 'Posição não legal para jogar — apenas visualização';
  if (g.isCheckmate()) return `Xeque-mate — ${g.turn() === 'w' ? 'pretas' : 'brancas'} vencem`;
  if (g.isStalemate()) return 'Afogamento — empate';
  if (g.isDraw()) return 'Empate';
  return `${g.turn() === 'w' ? 'Brancas' : 'Pretas'} jogam${g.inCheck() ? ' · xeque!' : ''}`;
}

function renderStudy() {
  const panel = $('#study-panel');
  document.querySelector('.study').classList.toggle('editing', S.editing);
  if (S.editing) { board.setMap({ ...S.editMap }); renderEditor(panel); return; }

  const cur = S.line[S.idx];
  board.setPosition(cur.fen, { last: cur.from ? { from: cur.from, to: cur.to } : null, check: checkSquare(cur.fen) });

  const startTurn = parseFen(S.line[0].fen)?.turn ?? 'w';
  let num = +(S.line[0].fen.split(' ')[5] || 1), moves = '';
  for (let i = 1; i < S.line.length; i++) {
    const white = (i % 2 === 1) === (startTurn === 'w');
    if (white) moves += `<span class="num">${num}.</span>`;
    else if (i === 1) moves += `<span class="num">${num}.</span><span class="dots">…</span>`;
    moves += `<button class="mv${i === S.idx ? ' on' : ''}" data-i="${i}">${fig(S.line[i].san)}</button>`;
    if (!white) num++;
  }
  const res = S.headers.Result && S.headers.Result !== '*' ? `<span class="res">${esc(S.headers.Result)}</span>` : '';

  panel.innerHTML = `
    <header class="study-head">
      <p class="eyebrow">${S.itemId ? 'Da sua biblioteca' : 'Análise livre'}</p>
      <h1>${esc(S.title)}</h1>
      ${S.sub ? `<p class="sub">${esc(S.sub)}</p>` : ''}
    </header>
    <div class="turn-pill"><i class="${(newGame(cur.fen)?.turn() ?? 'w') === 'w' ? 'w' : 'b'}"></i>${esc(statusText(cur.fen))}</div>
    ${S.note ? `<p class="note">${esc(S.note)}</p>` : ''}
    ${S.saved ? `<div class="banner">Você está numa variante. <button data-act="restore">Voltar à partida</button></div>` : ''}
    ${S.failed ? `<div class="banner warn">O PGN parou no lance <b>${esc(S.failed)}</b> (ilegal ou mal transcrito). Mostrando até onde foi possível.</div>` : ''}
    <div class="moves" id="moves">${moves || '<p class="empty">Mova as peças no tabuleiro, cole um PGN ou abra algo da biblioteca.</p>'}${res}</div>
    <div class="actions">
      <button data-act="paste">Colar PGN / FEN</button>
      <button data-act="edit">Editar posição</button>
      <button data-act="new">Nova análise</button>
      <button data-act="save" class="primary">Salvar</button>
    </div>
    <div class="actions small">
      <button data-act="masters">♔ Mestres nesta posição</button>
      <button data-act="copyfen">Copiar FEN</button>
      <button data-act="copypgn">Copiar PGN</button>
      <a href="https://lichess.org/analysis/${cur.fen.replace(/ /g, '_')}" target="_blank" rel="noopener">Analisar com motor ↗</a>
    </div>`;
  panel.querySelector('.mv.on')?.scrollIntoView({ block: 'nearest' });
}

function renderEditor(panel) {
  const tools = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'];
  panel.innerHTML = `
    <header class="study-head"><p class="eyebrow">Editor de posição</p><h1>Monte o diagrama</h1>
      <p class="sub">Escolha uma peça e toque nas casas. Toque de novo (ou botão direito) para apagar.</p></header>
    ${S.refImage ? `<figure class="ref"><img src="${S.refImage}" alt="Foto do diagrama"><figcaption>Compare com a foto</figcaption></figure>` : ''}
    ${S.editCaption ? `<p class="note">${esc(S.editCaption)}</p>` : ''}
    <div class="palette">${tools.map(t => `<button data-tool="${t}" class="${S.tool === t ? 'on' : ''}"><img src="${pieceUrl(t)}" alt="${t}"></button>`).join('')}
      <button data-tool="x" class="eraser ${S.tool === 'x' ? 'on' : ''}" title="Borracha">⌫</button></div>
    <div class="seg"><button data-turn="w" class="${S.editTurn === 'w' ? 'on' : ''}">Brancas jogam</button><button data-turn="b" class="${S.editTurn === 'b' ? 'on' : ''}">Pretas jogam</button></div>
    <div class="actions small"><button data-act="ed-start">Posição inicial</button><button data-act="ed-clear">Limpar</button><button data-act="flip">Virar</button></div>
    <div class="actions"><button data-act="ed-cancel">Cancelar</button><button data-act="ed-done" class="primary">Usar esta posição</button></div>`;
}

function startEditor({ fen = S.line[S.idx].fen, refImage = null, caption = '' } = {}) {
  const p = parseFen(fen) ?? { map: {}, turn: 'w' };
  Object.assign(S, { editing: true, editMap: { ...p.map }, editTurn: p.turn, refImage, editCaption: caption });
  renderStudy();
}

function finishEditor() {
  const fen = mapToFen(S.editMap, S.editTurn);
  const kings = Object.values(S.editMap);
  if (kings.filter(p => p === 'K').length !== 1 || kings.filter(p => p === 'k').length !== 1)
    toast('Atenção: a posição precisa de exatamente um rei de cada cor para ser jogável.', 4000);
  const caption = S.editCaption;
  S.refImage = null;
  loadStudy({ startFen: fen, title: caption ? caption.slice(0, 70) : 'Posição montada', note: caption });
}

function pasteDialog() {
  const m = modal(`<h3>Colar PGN ou FEN</h3><p class="meta">Aceita notação em português (R, D, T, B, C), como nos livros brasileiros: 1. e4 e5 2. Cf3 Cc6 3. Bb5…</p>
    <textarea id="paste-txt" rows="9" placeholder='[White "Morphy"]...\n1. e4 e5 2. Nf3 d6 ...\n\nou uma FEN: r1bqkbnr/pppp1ppp/2n5/...'></textarea>
    <div class="actions"><button data-close>Cancelar</button><button class="primary" id="paste-ok">Carregar</button></div>`);
  $('#paste-txt').focus();
  $('#paste-ok').onclick = () => {
    const txt = $('#paste-txt').value.trim();
    if (!txt) return;
    if (parseFen(txt)) { loadStudy({ startFen: txt, title: 'Posição colada' }); m.close(); return; }
    const { headers, sans } = parsePgn(txt);
    if (!sans.length) { toast('Não reconheci PGN nem FEN.'); return; }
    loadStudy({
      startFen: headers.FEN || START_FEN, sans, headers,
      title: headers.White ? `${headers.White} – ${headers.Black || '?'}` : 'Partida colada',
      sub: [headers.Event, (headers.Date || '').slice(0, 4), headers.Result].filter(v => v && v !== '?').join(' · '),
    });
    m.close();
  };
}

/** Base de mestres do Lichess: lances mais jogados e partidas de mestres na posição atual. */
async function mastersDialog() {
  const fen = S.line[S.idx].fen;
  const m = modal(`<h3>Mestres nesta posição</h3>${thinking('Consultando a base de mestres do Lichess…')}`);
  let data;
  try { data = await pub_.mastersAtPosition(fen); }
  catch (e) { m.el.querySelector('.sheet').innerHTML = `<h3>Mestres nesta posição</h3><div class="banner warn">${esc(e.message)}</div><div class="actions"><button data-close>Fechar</button></div>`; return; }
  const total = data.white + data.draws + data.black;
  const pct = (n, t) => t ? Math.round(n / t * 100) : 0;
  const bar = (w, d, b) => { const t = w + d + b; return `<span class="wdb"><i class="w" style="width:${pct(w, t)}%">${pct(w, t) > 12 ? pct(w, t) + '%' : ''}</i><i class="d" style="width:${pct(d, t)}%">${pct(d, t) > 12 ? pct(d, t) + '%' : ''}</i><i class="b" style="width:${pct(b, t)}%">${pct(b, t) > 12 ? pct(b, t) + '%' : ''}</i></span>`; };
  const res = g => g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '½-½';
  m.el.querySelector('.sheet').classList.add('wide');
  m.el.querySelector('.sheet').innerHTML = `
    <h3>Mestres nesta posição</h3>
    ${data.opening ? `<p class="meta">${esc(data.opening.eco)} · ${esc(data.opening.name)}</p>` : ''}
    ${!total ? '<p class="empty">Nenhuma partida de mestre chegou a esta posição.</p>' : `
    <p class="meta">${total.toLocaleString('pt-BR')} partidas de mestres (2200+ FIDE) · toque num lance para jogá-lo</p>
    <div class="explorer">${data.moves.map(mv => `<button data-san="${esc(mv.san)}"><b>${fig(mv.san)}</b><span class="n">${(mv.white + mv.draws + mv.black).toLocaleString('pt-BR')}</span>${bar(mv.white, mv.draws, mv.black)}</button>`).join('')}</div>
    ${data.topGames?.length ? `<h4>Partidas de destaque</h4><div class="top-games">${data.topGames.map(g => `<button data-game="${g.id}"><span>${esc(g.white.name)} <small>${g.white.rating}</small></span><b>${res(g)}</b><span>${esc(g.black.name)} <small>${g.black.rating}</small></span><em>${g.year}</em></button>`).join('')}</div>` : ''}`}
    <div class="actions"><button data-close>Fechar</button></div>`;
  m.el.querySelector('.sheet').onclick = async e => {
    const san = e.target.closest('[data-san]')?.dataset.san;
    if (san) {
      const g = newGame(fen); const mv = g.move(san);
      m.close(); onMoveSan(mv); return;
    }
    const id = e.target.closest('[data-game]')?.dataset.game;
    if (!id) return;
    e.target.closest('[data-game]').disabled = true;
    try {
      const pgn = await pub_.mastersPgn(id);
      const { headers, sans } = parsePgn(pgn);
      const place = fen.split(' ')[0];
      m.close();
      loadStudy({
        startFen: headers.FEN || START_FEN, sans, headers, title: `${headers.White} – ${headers.Black}`,
        sub: [headers.Event, (headers.Date || '').slice(0, 4), headers.Result].filter(v => v && v !== '?').join(' · '),
      });
      const i = S.line.findIndex(p => p.fen.split(' ')[0] === place);
      if (i > 0) go(i);
    } catch (err) { toast(err.message); }
  };
}

function onMoveSan(mv) { onMove(mv.from, mv.to, mv.promotion); }

function bookOptions(selected) {
  return `<option value="">— Nenhum —</option>` + store.data.books.map(b => `<option value="${b.id}" ${b.id === selected ? 'selected' : ''}>${esc(b.title)}</option>`).join('');
}

function saveDialog() {
  const existing = store.data.items.find(i => i.id === S.itemId);
  const isGame = S.line.length > 1;
  const m = modal(`<h3>Salvar na biblioteca</h3>
    <label>Título<input id="sv-title" value="${esc(S.title === 'Posição inicial' ? '' : S.title)}" placeholder="${isGame ? 'Ex.: Minha análise da Siciliana' : 'Ex.: Mate em 2 — cap. 3'}"></label>
    <label>Livro<select id="sv-book">${bookOptions(existing?.bookId ?? pendingBookForSave)}</select></label>
    <label>Anotação<textarea id="sv-note" rows="3" placeholder="Ideias, planos, página do livro…">${esc(S.note)}</textarea></label>
    <div class="actions"><button data-close>Cancelar</button><button class="primary" id="sv-ok">Salvar</button></div>`);
  $('#sv-ok').onclick = () => {
    const title = $('#sv-title').value.trim() || (isGame ? 'Análise' : 'Diagrama');
    const bookId = $('#sv-book').value || null;
    const note = $('#sv-note').value.trim();
    const item = isGame ? {
      kind: 'game', title, white: S.headers.White || '', black: S.headers.Black || '',
      event: S.headers.Event || '', year: (S.headers.Date || '').slice(0, 4), result: S.headers.Result || '',
      pgn: linePgn(S.line, S.headers), fen: S.line.at(-1).fen, moves: S.line.length - 1, verified: true,
    } : { kind: 'diagram', title, fen: S.line[0].fen, playable: !!newGame(S.line[0].fen) };
    Object.assign(item, { bookId, note });
    if (existing && existing.kind === item.kind) Object.assign(existing, item);
    else { item.id = uid(); item.createdAt = Date.now(); store.data.items.unshift(item); S.itemId = item.id; }
    S.title = title; S.note = note; pendingBookForSave = null;
    save(); m.close(); renderStudy(); toast('Salvo na biblioteca ♜');
  };
}

$('.view[data-view="tabuleiro"]').addEventListener('click', async e => {
  const mv = e.target.closest('.mv');
  if (mv) return go(+mv.dataset.i);
  const tool = e.target.closest('[data-tool]');
  if (tool) { S.tool = tool.dataset.tool; return renderStudy(); }
  const turn = e.target.closest('[data-turn]');
  if (turn) { S.editTurn = turn.dataset.turn; return renderStudy(); }
  const act = e.target.closest('[data-act]')?.dataset.act;
  switch (act) {
    case 'first': return go(0);
    case 'prev': return go(S.idx - 1);
    case 'next': return go(S.idx + 1);
    case 'last': return go(S.line.length - 1);
    case 'flip': board.flip(); return renderStudy();
    case 'restore': Object.assign(S, S.saved, { saved: null }); return renderStudy();
    case 'paste': return pasteDialog();
    case 'edit': return startEditor();
    case 'new': return loadStudy({ title: 'Posição inicial' });
    case 'save': return saveDialog();
    case 'masters': return mastersDialog();
    case 'copyfen': await navigator.clipboard.writeText(S.line[S.idx].fen); return toast('FEN copiada');
    case 'copypgn': await navigator.clipboard.writeText(linePgn(S.line, S.headers)); return toast('PGN copiado');
    case 'ed-start': S.editMap = { ...parseFen(START_FEN).map }; S.editTurn = 'w'; return renderStudy();
    case 'ed-clear': S.editMap = {}; return renderStudy();
    case 'ed-cancel': S.editing = false; S.refImage = null; return renderStudy();
    case 'ed-done': return finishEditor();
  }
});

document.addEventListener('keydown', e => {
  if (current !== 'tabuleiro' || S.editing || e.target.closest('input,textarea,select') || !$('#modal').hidden) return;
  const k = { ArrowLeft: () => go(S.idx - 1), ArrowRight: () => go(S.idx + 1), Home: () => go(0), End: () => go(S.line.length - 1), f: () => { board.flip(); renderStudy(); } }[e.key];
  if (k) { e.preventDefault(); k(); }
});

/* ---------------- cartões ---------------- */
function itemCard(it, { saved = true, idx } = {}) {
  const badge = it.kind === 'diagram'
    ? `<span class="badge">Diagrama</span>`
    : `<span class="badge">${it.moves || 0} lances</span>${it.verified ? '<span class="badge ok">PGN verificado</span>' : it.partial ? '<span class="badge warn">PGN parcial</span>' : '<span class="badge warn">sem lances</span>'}`;
  const meta = it.kind === 'game' ? [it.event, it.year, it.result, it.opening].filter(Boolean).join(' · ') : '';
  const book = saved && it.bookId ? store.data.books.find(b => b.id === it.bookId) : null;
  return `<article class="card" data-id="${it.id}" ${idx != null ? `data-idx="${idx}"` : ''}>
    <button class="card-board" data-open title="Abrir no tabuleiro">${miniBoard(it.fen)}</button>
    <div class="card-body">
      <h3>${esc(it.title)}</h3>
      ${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
      ${it.note ? `<p class="desc">${esc(it.note)}</p>` : ''}
      ${book ? `<p class="meta">📖 ${esc(book.title)}</p>` : ''}
      <div class="badges">${badge}</div>
      <div class="card-actions">
        <button data-open class="primary">Estudar</button>
        ${saved ? '<button data-del>Remover</button>' : '<button data-keep>Salvar</button>'}
        ${it.source ? `<a href="${esc(it.source)}" target="_blank" rel="noopener">Fonte ↗</a>` : ''}
      </div>
    </div>
  </article>`;
}

function bindCards(root, getItem) {
  root.onclick = e => {
    const card = e.target.closest('.card');
    if (!card) return;
    const it = getItem(card);
    if (!it) return;
    if (e.target.closest('[data-open]')) openItem(it);
    else if (e.target.closest('[data-del]')) {
      if (!confirm(`Remover "${it.title}" da biblioteca?`)) return;
      store.data.items = store.data.items.filter(x => x.id !== it.id);
      save(); card.remove(); toast('Removido');
    } else if (e.target.closest('[data-keep]')) {
      if (!store.data.items.some(x => x.id === it.id)) { store.data.items.unshift(it); save(); }
      e.target.closest('[data-keep]').replaceWith(Object.assign(document.createElement('span'), { className: 'badge ok', textContent: 'Salvo ✓' }));
    }
  };
}

/* ---------------- livros ---------------- */
const coverHue = s => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const B = { q: '', busy: false, results: null, error: null };

function bookCover(b) {
  const count = b.status === 'loading' ? '<span class="dot-pulse"></span>' : b.status === 'error' ? 'erro'
    : b.count ? `${b.count} itens` : b.highlights?.length ? `${b.highlights.length} destaques` : '0 itens';
  return `<a class="book ${b.status}${b.cover ? ' has-cover' : ''}" href="#/livros/${b.id}" style="--h:${coverHue(b.title)}">
    ${b.cover ? `<img class="cover-img" src="${esc(b.cover)}" alt="" loading="lazy">` : ''}
    <span class="spine"></span>
    ${b.cover ? '' : `<span class="cover-title">${esc(b.title)}</span><span class="cover-author">${esc(b.author || '')}</span>`}
    ${b.kindle ? '<span class="kd-flag">Kindle</span>' : ''}
    <span class="cover-count">${count}</span>
  </a>`;
}

function renderBooks(arg) {
  const v = $('.view[data-view="livros"]');
  if (arg) return renderBook(v, arg);
  const books = store.data.books;
  const scan = pub_.canScanBarcode();
  v.innerHTML = `
    <header class="page-head"><p class="eyebrow">Estante</p><h1>Seus livros</h1>
      <p class="lede">Digite o título, o autor ou o ISBN, em português ou no original. Eu identifico o livro (Open Library e base brasileira de ISBN, grátis) e, com a chave do Claude, procuro as partidas e diagramas dele.</p></header>
    <form class="search-bar" id="book-form">
      <input name="title" value="${esc(B.q)}" placeholder="Ex.: Meu Sistema, Capablanca ou 978-85-…" autocomplete="off" list="pt-books" required>
      <datalist id="pt-books">${pub_.PT_CATALOG.map(c => `<option value="${esc(c.title)}">${esc(c.author)}</option>`).join('')}</datalist>
      <button class="primary" ${B.busy ? 'disabled' : ''}>Procurar livro</button>
      ${scan ? `<label class="btn scan" title="Fotografe o código de barras na contracapa">▥ Código de barras<input type="file" accept="image/*" capture="environment" id="isbn-photo" hidden></label>` : ''}
    </form>
    <div class="actions small import-row"><button id="kindle-btn" type="button"><span class="kindle-ico">K</span> Importar do Kindle</button>
      <label class="btn" title="Arquivo .pgn com as partidas e diagramas de um livro">♞ Importar arquivo PGN<input type="file" id="pgn-file" accept=".pgn,text/plain,application/x-chess-pgn" hidden></label></div>
    ${B.busy ? thinking('Procurando o livro…') : ''}
    ${B.error ? `<div class="banner warn">${esc(B.error)}</div>` : ''}
    ${B.results ? `
      <section class="pick">
        <h2 class="sec">${B.results.length ? `Qual destes? <span>${B.results.length} resultados</span>` : 'Não encontrei esse livro'}</h2>
        ${B.results.length ? '' : '<p class="src-hint">Tente o ISBN (na contracapa ou na ficha catalográfica), o nome do autor ou o título original. Você também pode adicionar com o nome que digitou.</p>'}
        <div class="pick-list">
          ${B.results.map((r, i) => `<button class="pick-item" data-pick="${i}">
            ${r.cover ? `<img src="${esc(r.cover)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'no-cover',textContent:this.alt}))" >` : `<span class="no-cover" style="--h:${coverHue(r.title)}">${esc(r.title.slice(0, 28))}</span>`}
            <b>${esc(r.title)}</b><small>${esc([r.author, r.publisher, r.year].filter(Boolean).join(' · '))}</small>
            ${r.original ? `<small class="orig">Original: ${esc(r.original)}</small>` : ''}
            <span class="badges">${r.pt ? '<span class="badge pt">português</span>' : ''}${r.chess ? '<span class="badge ok">xadrez</span>' : ''}</span>
          </button>`).join('')}
          <button class="pick-item plain" data-pick="raw"><span class="no-cover">＋</span><b>Usar “${esc(B.q)}”</b><small>adicionar com o nome que digitei</small></button>
        </div>
        <button class="link" data-pick="cancel">Cancelar</button>
      </section>` : ''}
    <div class="shelf">${books.map(bookCover).join('') || '<p class="empty">Sua estante está vazia. Comece procurando um livro acima.</p>'}</div>`;

  $('#kindle-btn').onclick = kindleDialog;
  $('#pgn-file').onchange = e => importPgnFile(e.target.files[0]);
  const search = async q => {
    B.q = q;
    Object.assign(B, { busy: true, error: null, results: null });
    renderBooks();
    try { B.results = await pub_.bookSearch(q); }
    catch (err) { B.error = err.message + ' Você ainda pode adicionar com o nome digitado.'; B.results = []; }
    B.busy = false;
    if (current === 'livros') renderBooks();
  };
  $('#book-form').onsubmit = e => {
    e.preventDefault();
    const q = new FormData(e.target).get('title').trim();
    if (q) search(q);
  };
  $('#isbn-photo')?.addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    try { search(await pub_.readIsbnFromImage(f)); }
    catch (err) { B.error = err.message; renderBooks(); }
  });
  v.querySelector('.pick')?.addEventListener('click', e => {
    const k = e.target.closest('[data-pick]')?.dataset.pick;
    if (!k) return;
    if (k === 'cancel') { B.results = null; return renderBooks(); }
    const r = B.results[+k];
    const meta = k === 'raw' ? { title: B.q } : {
      title: r.title, author: r.author, year: r.year, cover: r.cover, olUrl: r.url,
      original: r.original || '', isbn: r.isbn || '', publisher: r.publisher || '', pt: !!r.pt,
    };
    Object.assign(B, { q: '', results: null, error: null });
    createBook(meta);
  });
}

/* ---------- Kindle ---------- */
function kindleDialog() {
  const m = modal(`
    <h3>Importar do Kindle</h3>
    <p class="meta">A Amazon não oferece acesso direto à sua biblioteca Kindle, então o app lê os arquivos que o próprio Kindle gera. Os livros de xadrez já vêm marcados.</p>
    <div class="kindle-ways">
      <details open><summary><b>Aparelho Kindle</b> — “My Clippings.txt”</summary>
        <p>Ligue o Kindle no computador pelo cabo USB, abra a pasta <code>documents</code> e escolha o arquivo <code>My Clippings.txt</code>. Ele traz os livros em que você fez destaques, junto com os destaques e as notas.</p></details>
      <details><summary><b>App Kindle no celular</b> — caderno exportado</summary>
        <p>No livro, abra o <i>Caderno</i> (ícone de anotações) → <i>Exportar caderno</i> → envie por e-mail para você mesmo e escolha aqui o arquivo HTML recebido. Um livro por vez, com destaques.</p></details>
      <details><summary><b>Kindle para PC/Mac</b> — biblioteca inteira</summary>
        <p>Escolha o arquivo <code>KindleSyncMetadataCache.xml</code>. No Windows ele fica em <code>%LOCALAPPDATA%\\Amazon\\Kindle\\Cache</code>; no Mac, em <code>~/Library/Application Support/Kindle/Cache</code>.</p></details>
      <details><summary><b>Lista de títulos</b> — colar</summary>
        <p>Copie os títulos da página <i>Conteúdo e dispositivos</i> da Amazon (ou digite), um por linha. Pode ser “Título — Autor”.</p>
        <textarea id="kd-list" rows="5" placeholder="Meu Sistema — Aron Nimzowitsch&#10;Fundamentos do Xadrez — Capablanca"></textarea>
        <div class="actions small"><button id="kd-list-ok" type="button">Ler lista</button></div></details>
    </div>
    <label class="drop small">
      <input type="file" id="kd-file" accept=".txt,.html,.htm,.xml,text/plain,text/html,application/xml" hidden>
      <b>Escolher arquivo do Kindle</b><small>My Clippings.txt, caderno .html ou KindleSyncMetadataCache.xml</small>
    </label>
    <div id="kd-step2"></div>
    <div class="actions"><button data-close>Fechar</button></div>`);
  m.el.querySelector('.sheet').classList.add('wide');
  const show = list => {
    if (!list.length) { toast('Não encontrei livros nesse arquivo.'); return; }
    renderKindlePick(m, list);
  };
  $('#kd-file').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try { show(kindle.parseKindleFile(f.name, await f.text())); }
    catch { toast('Não consegui ler esse arquivo.'); }
  };
  $('#kd-list-ok').onclick = () => show(kindle.parseList($('#kd-list').value));
}

function renderKindlePick(m, list) {
  const have = new Set(store.data.books.map(b => b.title.toLowerCase()));
  list.forEach(b => { b.chess = kindle.looksChess(`${b.title} ${b.author}`); b.exists = have.has(b.title.toLowerCase()); });
  list.sort((a, b) => b.chess - a.chess || a.title.localeCompare(b.title));
  const sheet = m.el.querySelector('.sheet');
  sheet.innerHTML = `
    <h3>Escolha os livros</h3>
    <p class="meta">${list.length} livros no arquivo · ${list.filter(b => b.chess).length} parecem de xadrez (já marcados).</p>
    <div class="actions small"><button data-sel="chess" type="button">Só xadrez</button><button data-sel="all" type="button">Todos</button><button data-sel="none" type="button">Nenhum</button></div>
    <div class="kindle-list">${list.map((b, i) => `
      <label class="kd-row"><input type="checkbox" data-i="${i}" ${b.chess ? 'checked' : ''}>
        <span><b>${esc(b.title)}</b><small>${esc([b.author, b.highlights.length ? `${b.highlights.length} destaques` : ''].filter(Boolean).join(' · '))}</small></span>
        ${b.chess ? '<span class="badge ok">xadrez</span>' : ''}${b.exists ? '<span class="badge">já na estante</span>' : ''}
      </label>`).join('')}</div>
    <div class="actions"><button data-close>Cancelar</button><button class="primary" id="kd-go">Importar</button></div>`;
  const boxes = [...sheet.querySelectorAll('.kd-row input')];
  const count = () => { const n = boxes.filter(x => x.checked).length; $('#kd-go').textContent = `Importar ${n} livro${n === 1 ? '' : 's'}`; $('#kd-go').disabled = !n; };
  count();
  sheet.querySelectorAll('[data-sel]').forEach(btn => btn.onclick = () => {
    boxes.forEach(x => { x.checked = btn.dataset.sel === 'all' || (btn.dataset.sel === 'chess' && list[+x.dataset.i].chess); });
    count();
  });
  boxes.forEach(x => x.onchange = count);
  $('#kd-go').onclick = () => {
    const chosen = boxes.filter(x => x.checked).map(x => list[+x.dataset.i]);
    m.close();
    importKindleBooks(chosen);
  };
}

function importKindleBooks(list) {
  let added = 0, merged = 0;
  const fresh = [];
  for (const k of list) {
    const old = store.data.books.find(b => b.title.toLowerCase() === k.title.toLowerCase());
    if (old) {
      // Junta destaques novos sem duplicar.
      const seen = new Set((old.highlights || []).map(h => h.text));
      old.highlights = [...(old.highlights || []), ...k.highlights.filter(h => !seen.has(h.text))];
      old.kindle = true; merged++;
    } else {
      const book = {
        id: uid(), createdAt: Date.now(), status: 'ok', count: 0, kindle: true,
        title: k.title, author: k.author || '', year: k.year || '', publisher: k.publisher || '', asin: k.asin || '',
        highlights: k.highlights,
      };
      store.data.books.unshift(book); fresh.push(book); added++;
    }
  }
  save(); refresh();
  toast(`${added} livro${added === 1 ? '' : 's'} importado${added === 1 ? '' : 's'}${merged ? `, ${merged} atualizado${merged === 1 ? '' : 's'}` : ''} do Kindle`);
  enrichBooks(fresh);
}

/** Busca capa, ano e título original na Open Library para os livros importados (em segundo plano). */
async function enrichBooks(books) {
  const n = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).join(' ');
  for (const b of books) {
    try {
      const res = await pub_.bookSearch(b.title.split(/[:(]/)[0] + (b.author ? ' ' + b.author.split(',')[0] : ''));
      const hit = res.find(r => n(r.title) === n(b.title)) || res.find(r => r.original && n(r.original) === n(b.title));
      if (hit) {
        Object.assign(b, { cover: b.cover || hit.cover, year: b.year || hit.year, olUrl: b.olUrl || hit.url, original: b.original || hit.original || '', author: b.author || hit.author });
        save(); refresh();
      }
    } catch { /* sem capa, tudo bem */ }
  }
}

/* ---------- Arquivo PGN de um livro ---------- */
// Um .pgn com várias partidas. Entradas só com [FEN] e sem lances viram diagramas (legenda no [Event]).
// Cabeçalhos opcionais [BookTitle], [BookAuthor], [BookYear], [BookPublisher], [BookISBN] identificam o livro;
// [Note] vira a nota do item.
export function pgnToItems(text) {
  const parts = text.replace(/^﻿/, '').replace(/\r/g, '').split(/\n(?=\[Event\s)/).map(s => s.trim()).filter(s => /\S/.test(s));
  let meta = null;
  const raws = [];
  for (const g of parts) {
    const { headers, sans } = parsePgn(g);
    if (!meta && headers.BookTitle) {
      meta = { title: headers.BookTitle, author: headers.BookAuthor || '', year: headers.BookYear || '', publisher: headers.BookPublisher || '', isbn: headers.BookISBN || '' };
    }
    const caption = headers.Event && headers.Event !== '?' ? headers.Event : '';
    if (!sans.length && headers.FEN) raws.push({ type: 'diagram', fen: headers.FEN, caption: caption || 'Diagrama', note: headers.Note || '' });
    else if (sans.length) raws.push({ type: 'game', pgn: g.replace(/\[Book\w*\s+"[^"]*"\]\n?/g, ''), note: headers.Note || '' });
  }
  return { meta, raws };
}

async function importPgnFile(file, book) {
  if (!file) return;
  let parsed;
  try { parsed = pgnToItems(await file.text()); } catch { toast('Não consegui ler esse arquivo.'); return; }
  const { meta, raws } = parsed;
  if (!raws.length) { toast('Não encontrei partidas nem diagramas nesse arquivo.'); return; }
  if (!book) {
    const title = meta?.title || file.name.replace(/\.pgn$/i, '');
    book = store.data.books.find(b => b.title.toLowerCase() === title.toLowerCase());
    if (!book) {
      book = { id: uid(), createdAt: Date.now(), status: 'ok', count: 0, title, ...(meta || {}) };
      store.data.books.unshift(book);
    }
  }
  // Não duplica o que já está no livro (mesma posição de diagrama ou mesmo PGN).
  const have = new Set(store.data.items.filter(i => i.bookId === book.id).map(i => i.kind === 'diagram' ? 'd' + i.fen : 'g' + i.white + i.black + i.fen));
  const items = raws.map(r => normalizeItem(r, { bookId: book.id })).filter(Boolean)
    .filter(i => !have.has(i.kind === 'diagram' ? 'd' + i.fen : 'g' + i.white + i.black + i.fen));
  items.forEach(i => { if (i.note === i.title) i.note = ''; });
  store.data.items.push(...items);
  book.count = store.data.items.filter(i => i.bookId === book.id).length;
  save();
  const g = items.filter(i => i.kind === 'game').length, d = items.length - g;
  toast(items.length
    ? `“${book.title}”: ${g} partida${g === 1 ? '' : 's'} e ${d} diagrama${d === 1 ? '' : 's'} importados`
    : `Tudo desse arquivo já estava em “${book.title}”.`);
  if (location.hash === '#/livros/' + book.id) refresh(); else location.hash = '#/livros/' + book.id;
  if (!book.cover) enrichBooks([book]);
}

/** Destaques do Kindle na página do livro; trechos que são lances viram partida no tabuleiro. */
function highlightsHtml(b) {
  const hs = b.highlights || [];
  if (!hs.length) return '';
  return `<h2 class="sec">Destaques do Kindle <span>${hs.length}</span></h2>
    <div class="highlights">${hs.map((h, i) => {
      const playable = movesFromText(h.text);
      return `<blockquote class="hl ${h.type}">
        <p>${esc(h.text)}</p>
        <footer>${esc([h.type === 'note' ? 'Nota' : 'Destaque', h.page && `pág. ${h.page}`, h.loc && `posição ${h.loc}`].filter(Boolean).join(' · '))}
          ${playable ? `<button data-hl="${i}">♟ Ver ${playable} lances no tabuleiro</button>` : ''}</footer>
      </blockquote>`;
    }).join('')}</div>`;
}

function movesFromText(text) {
  if (!/\d+\s*\.\s*\S/.test(text)) return 0;
  const { sans } = parsePgn(text);
  const n = buildLine(START_FEN, sans).line.length - 1;
  return n >= 4 ? n : 0;
}

function bindHighlights(v, b) {
  v.querySelectorAll('[data-hl]').forEach(btn => btn.onclick = () => {
    const h = b.highlights[+btn.dataset.hl];
    const { sans } = parsePgn(h.text);
    loadStudy({ sans, title: b.title, sub: [h.page && `pág. ${h.page}`, h.loc && `posição ${h.loc}`].filter(Boolean).join(' · '), note: h.text.slice(0, 400) });
    location.hash = '#/tabuleiro';
  });
}

function createBook(meta) {
  const book = { id: uid(), createdAt: Date.now(), status: 'ok', count: 0, ...meta };
  store.data.books.unshift(book);
  save();
  location.hash = '#/livros/' + book.id;
  if (store.data.settings.apiKey) findBookContent(book);
}

async function findBookContent(book) {
  Object.assign(book, { status: 'loading', error: null });
  save(); refresh();
  try {
    const r = await ai.findBook(book);
    Object.assign(book, {
      title: book.olUrl || book.isbn || book.original ? book.title : r.book?.title || book.title,
      original: book.original || r.book?.original_title || '',
      author: book.author || r.book?.author || '',
      year: book.year || r.book?.year || '',
      summary: r.book?.summary || book.summary || '', notes: r.notes || '',
    });
    store.data.items = store.data.items.filter(i => !(i.bookId === book.id && i.auto));
    const items = (r.items || []).map(x => normalizeItem(x, { bookId: book.id, auto: true })).filter(Boolean);
    store.data.items.push(...items);
    book.count = items.length; book.status = 'ok';
    toast(`“${book.title}”: ${items.length} itens encontrados`);
  } catch (e) {
    book.status = 'error'; book.error = e.message;
    toast(e.message, 5000);
  }
  save(); refresh();
}

function renderBook(v, id) {
  const b = store.data.books.find(x => x.id === id);
  if (!b) { location.hash = '#/livros'; return; }
  const items = store.data.items.filter(i => i.bookId === id);
  b.count = items.length;
  const games = items.filter(i => i.kind === 'game'), diagrams = items.filter(i => i.kind === 'diagram');
  const hasKey = !!store.data.settings.apiKey;
  v.innerHTML = `
    <a class="back" href="#/livros">← Estante</a>
    <header class="page-head book-head" style="--h:${coverHue(b.title)}">
      <div class="mini-cover">${bookCover(b)}</div>
      <div><p class="eyebrow">${esc([b.author, b.year].filter(Boolean).join(' · ') || 'Livro')}</p><h1>${esc(b.title)}</h1>
        ${b.original || b.isbn || b.publisher ? `<p class="sub">${esc([b.original && `Título original: ${b.original}`, b.publisher, b.isbn && `ISBN ${b.isbn}`].filter(Boolean).join(' · '))}</p>` : ''}
        ${b.summary ? `<p class="lede">${esc(b.summary)}</p>` : ''}
        <div class="actions small">
          <button data-b="find" class="${items.length ? '' : 'primary'}" ${b.status === 'loading' ? 'disabled' : ''}>${b.status === 'loading' ? 'Procurando…' : items.some(i => i.auto) ? 'Procurar de novo' : 'Procurar partidas e diagramas'}</button>
          <a href="#/foto?book=${b.id}">+ Diagrama por foto</a>
          <label class="btn">+ Importar PGN<input type="file" id="pgn-book" accept=".pgn,text/plain,application/x-chess-pgn" hidden></label>
          ${b.olUrl ? `<a href="${esc(b.olUrl)}" target="_blank" rel="noopener">Open Library ↗</a>` : ''}
          <button data-b="delete">Excluir livro</button>
        </div></div>
    </header>
    ${!hasKey && b.status !== 'loading' ? `<div class="banner">Para eu procurar as partidas e diagramas deste livro automaticamente, configure a chave do Claude em <a href="#/ajustes">Ajustes</a>. Sem ela, você pode adicionar diagramas por foto ou salvar partidas da busca.</div>` : ''}
    ${b.status === 'loading' ? thinking('Folheando o livro e procurando partidas e diagramas… isso pode levar 1–2 minutos.') : ''}
    ${b.status === 'error' ? `<div class="banner warn">${esc(b.error)}</div>` : ''}
    ${b.notes ? `<p class="note">${esc(b.notes)}</p>` : ''}
    ${diagrams.length ? `<h2 class="sec">Diagramas <span>${diagrams.length}</span></h2><div class="cards">${diagrams.map(i => itemCard(i)).join('')}</div>` : ''}
    ${games.length ? `<h2 class="sec">Partidas <span>${games.length}</span></h2><div class="cards">${games.map(i => itemCard(i)).join('')}</div>` : ''}
    ${!items.length && b.status === 'ok' && hasKey ? '<p class="empty">Nada encontrado ainda.</p>' : ''}
    ${highlightsHtml(b)}`;
  bindHighlights(v, b);
  $('#pgn-book').onchange = e => importPgnFile(e.target.files[0], b);
  v.querySelector('.mini-cover a').removeAttribute('href');
  v.querySelectorAll('.cards').forEach(c => bindCards(c, card => store.data.items.find(i => i.id === card.dataset.id)));
  v.querySelector('[data-b="find"]').onclick = () => {
    if (!store.data.settings.apiKey) { toast('Configure a chave do Claude em Ajustes primeiro.'); return; }
    findBookContent(b);
  };
  v.querySelector('[data-b="delete"]').onclick = () => {
    if (!confirm(`Excluir "${b.title}" e os itens encontrados automaticamente?`)) return;
    store.data.books = store.data.books.filter(x => x.id !== id);
    store.data.items = store.data.items.filter(i => !(i.bookId === id && i.auto)).map(i => i.bookId === id ? { ...i, bookId: null } : i);
    save(); location.hash = '#/livros';
  };
}

/* ---------------- foto ---------------- */
const P = { dataUrl: null, b64: null, type: null, busy: false, bookId: null, result: null, error: null };

function renderPhoto(arg, query) {
  const v = $('.view[data-view="foto"]');
  if (query?.get('book')) P.bookId = query.get('book');
  v.innerHTML = `
    <header class="page-head"><p class="eyebrow">Câmera</p><h1>Diagrama por foto</h1>
      <p class="lede">Fotografe um diagrama do livro e eu monto a posição no tabuleiro. Você confere e corrige antes de estudar.</p></header>
    <div class="photo-grid">
      <label class="drop ${P.dataUrl ? 'has' : ''}">
        <input type="file" accept="image/*" capture="environment" id="ph-file" hidden>
        ${P.dataUrl ? `<img src="${P.dataUrl}" alt="Foto escolhida">` : `<span class="drop-icon"><img src="${pieceUrl('N')}" alt=""></span><b>Tirar foto ou escolher imagem</b><small>Enquadre só o diagrama, com boa luz e sem reflexo.</small>`}
      </label>
      <div class="photo-side">
        <label>Livro (opcional)<select id="ph-book">${bookOptions(P.bookId)}</select></label>
        <label>Dica (opcional)<input id="ph-hint" placeholder="Ex.: pretas jogam; diagrama 42"></label>
        <div class="actions">
          ${P.dataUrl ? '<button id="ph-change">Trocar foto</button>' : ''}
          <button class="primary" id="ph-go" ${!P.dataUrl || P.busy ? 'disabled' : ''}>Montar no tabuleiro</button>
        </div>
        ${P.busy ? thinking('Lendo o diagrama casa por casa…') : ''}
        ${P.error ? `<div class="banner warn">${esc(P.error)}</div>` : ''}
      </div>
    </div>`;
  const file = $('#ph-file');
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    const r = await shrinkImage(f);
    Object.assign(P, r, { result: null, error: null });
    renderPhoto();
  };
  $('#ph-change')?.addEventListener('click', e => { e.preventDefault(); file.click(); });
  $('#ph-book').onchange = e => (P.bookId = e.target.value || null);
  $('#ph-go').onclick = readPhoto;
}

function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const max = 1568, s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL('image/jpeg', 0.9);
      URL.revokeObjectURL(img.src);
      resolve({ dataUrl, b64: dataUrl.split(',')[1], type: 'image/jpeg' });
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

async function readPhoto() {
  P.busy = true; P.error = null; renderPhoto();
  try {
    const r = await ai.readDiagram(P.b64, P.type, $('#ph-hint')?.value.trim());
    const p = parseFen(r.fen);
    if (!p) throw new Error('A leitura não gerou uma posição válida. Tente uma foto mais nítida.');
    p.turn = r.side_to_move || p.turn;
    P.busy = false;
    const note = [r.caption, r.confidence !== 'alta' ? `Confiança ${r.confidence}: ${r.notes}` : r.notes].filter(Boolean).join(' — ');
    location.hash = '#/tabuleiro';
    S.title = 'Diagrama da foto';
    startEditor({ fen: mapToFen(p.map, p.turn), refImage: P.dataUrl, caption: note });
    pendingBookForSave = P.bookId;
    toast(r.confidence === 'alta' ? 'Posição montada! Confira e toque em “Usar esta posição”.' : 'Confira com atenção — a foto deixou dúvidas.', 4500);
  } catch (e) {
    P.busy = false; P.error = e.message; renderPhoto();
  }
}
let pendingBookForSave = null;

/* ---------------- buscar ---------------- */
const SOURCES = {
  lichess: { label: 'Lichess', icon: 'N', hint: 'Partidas de contas do Lichess (nome de usuário). Grátis, sem chave. Ex.: DrNykterstein (Carlsen), penguingim1, Firouzja2003.', ph: ['Usuário do Lichess', 'Adversário (usuário, opcional)'] },
  chesscom: { label: 'Chess.com', icon: 'P', hint: 'Partidas de contas do Chess.com (nome de usuário), dos últimos 12 meses. Grátis, sem chave. Ex.: Hikaru, MagnusCarlsen, GothamChess.', ph: ['Usuário do Chess.com', 'Adversário (usuário, opcional)'] },
  mestres: { label: 'Mestres históricos', icon: 'K', hint: 'Partidas clássicas pelo nome dos jogadores (ex.: Tal x Botvinnik), pesquisadas na web pelo Claude. Precisa da chave em Ajustes.', ph: ['Jogador (ex.: Tal)', 'Adversário (opcional)'] },
};
const Q = { src: null, white: '', black: '', extra: '', perf: '', busy: false, results: [], notes: '', error: null };

function renderSearch() {
  Q.src ??= store.data.settings.apiKey ? 'mestres' : 'lichess';
  const src = SOURCES[Q.src];
  const pub = Q.src !== 'mestres';
  const v = $('.view[data-view="buscar"]');
  v.innerHTML = `
    <header class="page-head"><p class="eyebrow">Arquivo</p><h1>Buscar partidas</h1>
      <p class="lede">Escreva o nome dos jogadores. Só um nome traz as partidas dele; dois nomes trazem os confrontos diretos.</p></header>
    <div class="src-tabs" role="tablist">${Object.entries(SOURCES).map(([k, s]) => `
      <button role="tab" data-src="${k}" class="${Q.src === k ? 'on' : ''}"><img src="${pieceUrl(s.icon)}" alt="">${s.label}${k === 'mestres' ? '<small>Claude</small>' : '<small>grátis</small>'}</button>`).join('')}</div>
    <p class="src-hint">${esc(src.hint)}</p>
    <form class="versus" id="q-form">
      <label><span class="side w"></span><input name="white" value="${esc(Q.white)}" placeholder="${src.ph[0]}" list="${pub && Q.src === 'lichess' ? 'lichess-users' : ''}" autocomplete="off" required></label>
      <span class="vs">vs</span>
      <label><span class="side b"></span><input name="black" value="${esc(Q.black)}" placeholder="${src.ph[1]}" list="${pub && Q.src === 'lichess' ? 'lichess-users' : ''}" autocomplete="off"></label>
      ${pub
        ? `<select name="perf" class="extra"><option value="">Todos os ritmos</option>${[['bullet', 'Bullet'], ['blitz', 'Blitz'], ['rapid', 'Rápida'], ['classical', 'Clássica'], ['daily', 'Por correspondência']].map(([k, t]) => `<option value="${k}" ${Q.perf === k ? 'selected' : ''}>${t}</option>`).join('')}</select>`
        : `<input name="extra" class="extra" value="${esc(Q.extra)}" placeholder="Filtro opcional: torneio, ano, abertura… (ex.: Mundial 1960)">`}
      <button class="primary" ${Q.busy ? 'disabled' : ''}>Buscar</button>
      <datalist id="lichess-users"></datalist>
    </form>
    ${Q.busy ? thinking(pub ? `Consultando o ${src.label}…` : 'Vasculhando bases de partidas…') : ''}
    ${Q.error ? `<div class="banner warn">${esc(Q.error)}</div>` : ''}
    ${Q.notes ? `<p class="note">${esc(Q.notes)}</p>` : ''}
    <div class="cards" id="q-res">${Q.results.map((it, i) => itemCard(it, { saved: false, idx: i })).join('')}</div>`;

  v.querySelector('.src-tabs').onclick = e => {
    const k = e.target.closest('[data-src]')?.dataset.src;
    if (k && k !== Q.src && !Q.busy) { Object.assign(Q, { src: k, results: [], notes: '', error: null }); renderSearch(); }
  };

  if (Q.src === 'lichess') {
    let t;
    v.querySelectorAll('#q-form input[list]').forEach(inp => inp.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const names = await pub_.lichessAutocomplete(inp.value.trim()).catch(() => []);
        $('#lichess-users').innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
      }, 250);
    }));
  }

  $('#q-form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    Object.assign(Q, {
      white: f.get('white').trim(), black: (f.get('black') || '').trim(),
      extra: (f.get('extra') ?? Q.extra).trim(), perf: f.get('perf') ?? Q.perf,
      busy: true, error: null, results: [], notes: '',
    });
    const src = Q.src;
    renderSearch();
    try {
      let raw;
      if (src === 'lichess') raw = await pub_.lichessGames({ user: Q.white, vs: Q.black, perf: Q.perf });
      else if (src === 'chesscom') raw = await pub_.chesscomGames({ user: Q.white, vs: Q.black, perf: Q.perf });
      else {
        const r = await ai.searchGames(Q);
        raw = (r.items || []).map(x => ({ ...x, type: 'game' }));
        Q.notes = r.notes || '';
      }
      Q.results = raw.map(x => normalizeItem(x)).filter(Boolean);
      if (!Q.results.length) Q.notes ||= 'Nenhuma partida encontrada.';
    } catch (err) { Q.error = err.message; }
    Q.busy = false;
    if (current === 'buscar') renderSearch();
    else toast('Busca de partidas concluída');
  };
  bindCards($('#q-res'), card => Q.results[+card.dataset.idx]);
}

/* ---------------- biblioteca ---------------- */
const L = { q: '', kind: 'all' };
function renderLibrary() {
  const v = $('.view[data-view="biblioteca"]');
  v.innerHTML = `
    <header class="page-head"><p class="eyebrow">Coleção</p><h1>Biblioteca</h1>
      <p class="lede">Tudo o que você salvou: partidas, diagramas e análises.</p></header>
    <div class="filters">
      <input id="lib-q" placeholder="Filtrar por jogador, título, abertura…" value="${esc(L.q)}">
      <div class="seg">${[['all', 'Tudo'], ['game', 'Partidas'], ['diagram', 'Diagramas']].map(([k, t]) => `<button data-k="${k}" class="${L.kind === k ? 'on' : ''}">${t}</button>`).join('')}</div>
    </div>
    <div class="cards" id="lib-cards"></div>`;
  const draw = () => {
    const q = L.q.toLowerCase();
    const items = store.data.items.filter(i => (L.kind === 'all' || i.kind === L.kind) &&
      (!q || [i.title, i.white, i.black, i.event, i.opening, i.note].join(' ').toLowerCase().includes(q)));
    $('#lib-cards').innerHTML = items.map(i => itemCard(i)).join('') || '<p class="empty">Nada por aqui ainda.</p>';
  };
  draw();
  $('#lib-q').oninput = e => { L.q = e.target.value; draw(); };
  v.querySelector('.seg').onclick = e => { const k = e.target.closest('[data-k]')?.dataset.k; if (k) { L.kind = k; renderLibrary(); } };
  bindCards($('#lib-cards'), card => store.data.items.find(i => i.id === card.dataset.id));
}

/* ---------------- ajustes ---------------- */
function renderSettings() {
  const v = $('.view[data-view="ajustes"]');
  const key = store.data.settings.apiKey || '';
  v.innerHTML = `
    <header class="page-head"><p class="eyebrow">Configuração</p><h1>Ajustes</h1></header>
    <div class="settings">
      <section class="box">
        <h2>Chave da API do Claude</h2>
        <p>Necessária para procurar livros, buscar partidas e ler fotos. Crie em <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">platform.claude.com ↗</a>. Ela fica salva só neste aparelho.</p>
        <form id="key-form" class="row">
          <input type="password" name="key" value="${esc(key)}" placeholder="sk-ant-..." autocomplete="off">
          <button class="primary">Salvar</button>
        </form>
        <p class="meta">${key ? 'Chave configurada ✓' : 'Nenhuma chave configurada.'} Modelo: Claude Opus 5.5.</p>
      </section>
      <section class="box">
        <h2>Backup</h2>
        <p>${store.data.books.length} livros · ${store.data.items.length} itens salvos neste aparelho.</p>
        <div class="actions small">
          <button id="exp">Exportar backup</button>
          <label class="btn">Importar backup<input type="file" id="imp" accept="application/json" hidden></label>
        </div>
      </section>
    </div>`;
  $('#key-form').onsubmit = e => {
    e.preventDefault();
    store.data.settings.apiKey = new FormData(e.target).get('key').trim();
    save(); renderSettings(); toast('Chave salva');
  };
  $('#exp').onclick = () => {
    const blob = new Blob([JSON.stringify({ books: store.data.books, items: store.data.items }, null, 1)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `mesa-de-estudos-${new Date().toISOString().slice(0, 10)}.json` });
    a.click(); URL.revokeObjectURL(a.href);
  };
  $('#imp').onchange = async e => {
    try {
      const d = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(d.items)) throw 0;
      if (!confirm(`Importar ${d.items.length} itens e ${(d.books || []).length} livros? Os dados atuais serão substituídos.`)) return;
      store.replace({ ...d, settings: store.data.settings });
      renderSettings(); toast('Backup importado');
    } catch { toast('Arquivo de backup inválido'); }
  };
}

/* ---------------- roteador ---------------- */
let current = 'tabuleiro', currentArg = null, currentQuery = null;
const RENDER = { tabuleiro: () => renderStudy(), livros: renderBooks, foto: renderPhoto, buscar: renderSearch, biblioteca: renderLibrary, ajustes: renderSettings };

function route() {
  const [path, qs] = location.hash.slice(2).split('?');
  const [v, arg] = path.split('/');
  current = RENDER[v] ? v : 'tabuleiro';
  currentArg = arg || null;
  currentQuery = new URLSearchParams(qs || '');
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.dataset.view === current));
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === current));
  RENDER[current](currentArg, currentQuery);
  if (current !== 'tabuleiro') window.scrollTo(0, 0);
}
function refresh() { if (current !== 'tabuleiro') RENDER[current](currentArg, currentQuery); }

window.addEventListener('hashchange', route);

route();
if (!store.data.settings.apiKey) setTimeout(() => toast('Dica: configure sua chave da API em Ajustes para usar livros, busca e fotos.', 5000), 800);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
