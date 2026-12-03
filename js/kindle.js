// Importação do Kindle. A Amazon não tem API pública da biblioteca Kindle, então lemos os arquivos
// que o próprio Kindle gera:
//  - "My Clippings.txt" (aparelho Kindle, pasta documents): livros + destaques e notas
//  - Caderno exportado pelo app Kindle (HTML): um livro + destaques
//  - KindleSyncMetadataCache.xml (Kindle para PC/Mac): a biblioteca inteira
//  - Lista de títulos colada (um por linha)

const CHESS = /xadrez|chess|ajedrez|échecs|echecs|schach|scacchi|xeque|gambit|abertura|openings?\b|endgame|finais de|siciliana|sicilian|grande mestre|grandmaster|capablanca|kasparov|fischer|carlsen|nimzowitsch|botvinnik|karpov|alekhine|morphy|petrosian|dvoretsky|silman|polgar|tabuleiro/i;
export const looksChess = s => CHESS.test(s);

/** Separa "Título (Autor)" — o autor fica entre os últimos parênteses. */
function splitTitleAuthor(line) {
  const m = line.match(/^(.*)\s*\(([^()]*)\)\s*$/);
  let title = (m ? m[1] : line).trim(), author = m ? m[2].trim() : '';
  // Kindle grava "Sobrenome, Nome"; vários autores vêm separados por ";".
  author = author.split(';').map(a => a.includes(',') ? a.split(',').map(s => s.trim()).reverse().join(' ') : a.trim()).filter(Boolean).join(', ');
  title = title.replace(/\s*\[[^\]]*\]\s*$/, ''); // remove "[Edição Kindle]" etc.
  return { title, author };
}

const keyOf = (title, author) => (title + '|' + author).toLowerCase();

/** My Clippings.txt (inglês ou português). */
export function parseClippings(text) {
  const books = new Map();
  for (const block of text.replace(/﻿/g, '').split(/^={5,}\s*$/m)) {
    const lines = block.split(/\r?\n/).map(l => l.trim());
    while (lines.length && !lines[0]) lines.shift();
    if (lines.length < 2) continue;
    const { title, author } = splitTitleAuthor(lines[0]);
    const meta = lines[1];
    if (!title || !meta.startsWith('-')) continue;
    const k = keyOf(title, author);
    if (!books.has(k)) books.set(k, { title, author, highlights: [] });
    if (/bookmark|marcador|lesezeichen|marcapáginas/i.test(meta)) continue;
    const body = lines.slice(2).join('\n').trim();
    if (!body) continue;
    books.get(k).highlights.push({
      text: body,
      type: /note|nota|notiz/i.test(meta) ? 'note' : 'highlight',
      page: (meta.match(/(?:page|página|pagina|seite)\s+([\w-]+)/i) || [])[1] || '',
      loc: (meta.match(/(?:location|posição|posicao|posición|position)\s+([\d-]+)/i) || [])[1] || '',
    });
  }
  return [...books.values()];
}

/** Caderno exportado pelo app Kindle (HTML). */
export function parseNotebookHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = doc.querySelector('.bookTitle')?.textContent.trim();
  if (!title) return [];
  const author = splitTitleAuthor(`x (${doc.querySelector('.authors')?.textContent.trim() || ''})`).author;
  const highlights = [];
  let heading = '';
  doc.querySelectorAll('.noteHeading, .noteText').forEach(el => {
    if (el.classList.contains('noteHeading')) { heading = el.textContent.replace(/\s+/g, ' ').trim(); return; }
    const text = el.textContent.trim();
    if (!text) return;
    highlights.push({
      text,
      type: /^(note|nota)/i.test(heading) ? 'note' : 'highlight',
      page: (heading.match(/(?:page|página)\s+([\w-]+)/i) || [])[1] || '',
      loc: (heading.match(/(?:location|posição|posicao)\s+([\d-]+)/i) || [])[1] || '',
    });
  });
  return [{ title, author, highlights }];
}

/** KindleSyncMetadataCache.xml (Kindle para PC/Mac): lista toda a biblioteca. */
export function parseKindleXml(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return [...doc.getElementsByTagName('meta_data')].map(m => {
    const t = tag => m.getElementsByTagName(tag)[0]?.textContent.trim() || '';
    const authors = [...m.getElementsByTagName('author')].map(a => a.textContent.trim());
    return {
      title: t('title'),
      author: splitTitleAuthor(`x (${authors.join(';')})`).author,
      asin: t('ASIN'),
      publisher: t('publisher'),
      year: (t('publication_date').match(/\d{4}/) || [''])[0],
      highlights: [],
    };
  }).filter(b => b.title);
}

/** Lista colada: um livro por linha, "Título" ou "Título — Autor" ou "Título (Autor)". */
export function parseList(text) {
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && l.length > 2).map(l => {
    const dash = l.split(/\s+[—–-]\s+/);
    if (dash.length >= 2) return { title: dash[0], author: dash.slice(1).join(' '), highlights: [] };
    return { ...splitTitleAuthor(l), highlights: [] };
  });
}

/** Detecta o formato do arquivo e devolve a lista de livros. */
export function parseKindleFile(name, text) {
  if (/<meta_data>/i.test(text) || /\.xml$/i.test(name)) return parseKindleXml(text);
  if (/class=["']?bookTitle/i.test(text) || /\.html?$/i.test(name)) return parseNotebookHtml(text);
  if (/^={5,}\s*$/m.test(text)) return parseClippings(text);
  return parseList(text);
}
