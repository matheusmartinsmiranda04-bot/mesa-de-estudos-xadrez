// Armazenamento local (fica só neste aparelho).
const KEY = 'mesa-estudos-v1';

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.books) && Array.isArray(d.items)) return { settings: {}, ...d };
  } catch { /* dados corrompidos: começa do zero */ }
  return { books: [], items: [], settings: {} };
}

export const store = {
  data: load(),
  save() { localStorage.setItem(KEY, JSON.stringify(this.data)); },
  replace(d) { this.data = { books: [], items: [], settings: {}, ...d }; this.save(); },
};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
