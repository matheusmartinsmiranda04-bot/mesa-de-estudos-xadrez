// Tabuleiro interativo: clique ou arraste para mover, modo editor para montar posições.
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES = 'abcdefgh';

export const pieceUrl = p =>
  `https://lichess1.org/assets/piece/cburnett/${p === p.toUpperCase() ? 'w' : 'b'}${p.toUpperCase()}.svg`;

const pieceImg = p => `<img class="pc" data-p="${p}" src="${pieceUrl(p)}" alt="${p}" draggable="false">`;

/** Lê a FEN (só a parte de posição e a vez). Retorna null se for inválida. */
export function parseFen(fen) {
  if (!fen || typeof fen !== 'string') return null;
  const [place, turn = 'w'] = fen.trim().split(/\s+/);
  const rows = place.split('/');
  if (rows.length !== 8) return null;
  const map = {};
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]) {
      if (/[1-8]/.test(ch)) f += +ch;
      else if (/[prnbqkPRNBQK]/.test(ch)) {
        if (f > 7) return null;
        map[FILES[f] + (8 - r)] = ch;
        f++;
      } else return null;
    }
    if (f !== 8) return null;
  }
  return { map, turn: turn === 'b' ? 'b' : 'w' };
}

export function inferCastling(map) {
  let c = '';
  if (map.e1 === 'K') { if (map.h1 === 'R') c += 'K'; if (map.a1 === 'R') c += 'Q'; }
  if (map.e8 === 'k') { if (map.h8 === 'r') c += 'k'; if (map.a8 === 'r') c += 'q'; }
  return c || '-';
}

export function mapToFen(map, turn = 'w') {
  const rows = [];
  for (let r = 8; r >= 1; r--) {
    let s = '', e = 0;
    for (const f of FILES) {
      const p = map[f + r];
      if (p) { if (e) { s += e; e = 0; } s += p; } else e++;
    }
    if (e) s += e;
    rows.push(s);
  }
  return `${rows.join('/')} ${turn} ${inferCastling(map)} - 0 1`;
}

/** Mini tabuleiro estático (HTML) para cartões. */
export function miniBoard(fen) {
  const p = parseFen(fen);
  const map = p ? p.map : {};
  let html = '<div class="mini" aria-hidden="true">';
  for (let r = 8; r >= 1; r--) {
    for (let f = 0; f < 8; f++) {
      const sq = FILES[f] + r;
      const dark = (f + r) % 2 === 1;
      html += `<i class="${dark ? 'd' : 'l'}">${map[sq] ? `<img src="${pieceUrl(map[sq])}" alt="" loading="lazy">` : ''}</i>`;
    }
  }
  return html + '</div>';
}

export class Board {
  constructor(el, opts = {}) {
    Object.assign(this, { el, opts, flipped: false, map: {}, sel: null, targets: [], last: null, check: null });
    el.classList.add('board');
    this.build();
    this.bind();
  }

  build() {
    this.el.innerHTML = '';
    this.cells = {};
    const ranks = this.flipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    const files = this.flipped ? [...FILES].reverse() : [...FILES];
    ranks.forEach((r, ri) => files.forEach((f, ci) => {
      const sq = f + r;
      const d = document.createElement('div');
      d.className = 'sq ' + ((FILES.indexOf(f) + r) % 2 === 1 ? 'dark' : 'light');
      d.dataset.sq = sq;
      if (ci === 0) d.insertAdjacentHTML('beforeend', `<span class="co rk">${r}</span>`);
      if (ri === 7) d.insertAdjacentHTML('beforeend', `<span class="co fl">${f}</span>`);
      this.el.appendChild(d);
      this.cells[sq] = d;
    }));
    this.paint();
  }

  setPosition(fen, { last = null, check = null } = {}) {
    const p = parseFen(fen);
    this.map = p ? p.map : {};
    this.last = last;
    this.check = check;
    this.sel = null; this.targets = [];
    this.paint();
  }

  setMap(map) { this.map = map; this.last = null; this.check = null; this.paint(); }

  paint() {
    for (const [sq, d] of Object.entries(this.cells)) {
      const p = this.map[sq];
      const img = d.querySelector('img.pc');
      if (p) {
        if (!img || img.dataset.p !== p) { img?.remove(); d.insertAdjacentHTML('beforeend', pieceImg(p)); }
      } else img?.remove();
      d.classList.toggle('last', !!this.last && (this.last.from === sq || this.last.to === sq));
      d.classList.toggle('check', this.check === sq);
      d.classList.toggle('sel', this.sel === sq);
      const t = this.targets.includes(sq);
      d.classList.toggle('tgt', t && !p);
      d.classList.toggle('cap', t && !!p);
    }
  }

  clearSel() { this.sel = null; this.targets = []; this.paint(); }

  flip() { this.flipped = !this.flipped; this.build(); }

  bind() {
    this.el.addEventListener('contextmenu', e => e.preventDefault());
    this.el.addEventListener('pointerdown', e => {
      const cell = e.target.closest('.sq');
      if (!cell) return;
      const sq = cell.dataset.sq;
      e.preventDefault();
      if (this.opts.isEditing?.()) { this.opts.onEdit?.(sq, e.button === 2); return; }
      if (this.sel && this.targets.includes(sq)) {
        const from = this.sel; this.clearSel(); this.opts.onMove?.(from, sq); return;
      }
      const t = this.map[sq] && this.opts.legalTargets ? this.opts.legalTargets(sq) : [];
      if (!t.length) { this.clearSel(); return; }
      this.sel = sq; this.targets = t; this.paint();
      this.drag(e, sq, cell);
    });
  }

  drag(e, from, cell) {
    const img = cell.querySelector('img.pc');
    if (!img) return;
    const size = cell.getBoundingClientRect().width;
    const ghost = img.cloneNode();
    ghost.className = 'ghost';
    ghost.style.width = ghost.style.height = size + 'px';
    document.body.appendChild(ghost);
    img.classList.add('lifted');
    const move = ev => { ghost.style.transform = `translate(${ev.clientX - size / 2}px, ${ev.clientY - size / 2}px)`; };
    move(e);
    const up = ev => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      ghost.remove();
      img.classList.remove('lifted');
      const to = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.sq')?.dataset.sq;
      if (to && to !== from && this.targets.includes(to)) { this.clearSel(); this.opts.onMove?.(from, to); }
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  }
}
