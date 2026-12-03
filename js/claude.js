// Chamadas à API do Claude: livros, busca de partidas e leitura de diagramas por foto.
import Anthropic from 'https://esm.sh/@anthropic-ai/sdk';
import { store } from './store.js';

const MODEL = 'claude-opus-5-5';
let client = null, clientKey = null;

function getClient() {
  const key = store.data.settings.apiKey;
  if (!key) throw new Error('Configure sua chave da API do Claude em Ajustes.');
  if (!client || clientKey !== key) {
    // Uso pessoal: a chave fica só no seu navegador.
    client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
    clientKey = key;
  }
  return client;
}

async function ask({ system, content, tools, effort = 'medium', format, maxTokens = 32000 }) {
  const c = getClient();
  const base = [{ role: 'user', content }];
  const acc = [];
  let messages = base;
  for (let turn = 0; turn < 6; turn++) {
    const params = {
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: format ? { effort, format } : { effort },
    };
    if (tools) params.tools = tools;
    let res;
    try {
      res = await c.beta.messages.stream(params).finalMessage();
    } catch (e) {
      throw new Error(friendlyError(e));
    }
    acc.push(...res.content);
    if (res.stop_reason === 'refusal') throw new Error('O modelo recusou esta solicitação.');
    if (res.stop_reason === 'pause_turn') {
      messages = [...base, { role: 'assistant', content: [...acc] }];
      continue;
    }
    return acc.filter(b => b.type === 'text').map(b => b.text).join('');
  }
  throw new Error('A pesquisa demorou demais. Tente novamente.');
}

function friendlyError(e) {
  const s = e?.status;
  if (s === 401) return 'Chave da API inválida. Confira em Ajustes.';
  if (s === 429) return 'Limite de uso atingido. Aguarde um pouco e tente de novo.';
  if (s === 529 || s >= 500) return 'O serviço está sobrecarregado agora. Tente de novo em instantes.';
  if (!navigator.onLine) return 'Sem conexão com a internet.';
  return e?.message || 'Erro desconhecido.';
}

function parseJson(text) {
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  const candidates = fences.map(m => m[1]).reverse();
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) candidates.push(text.slice(a, b + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch { /* tenta o próximo */ }
  }
  throw new Error('Não consegui interpretar a resposta. Tente novamente.');
}

const WEB = [{ type: 'web_search_20260209', name: 'web_search', max_uses: 8 }];

const ITEM_FORMAT = `Cada item é um destes formatos:
{"type":"game","white":"...","black":"...","event":"...","year":"...","result":"1-0|0-1|1/2-1/2|*","opening":"...","pgn":"PGN completo com cabeçalhos","note":"onde aparece no livro / por que é relevante","source":"URL de onde veio o PGN, se houver"}
{"type":"diagram","fen":"FEN completa","caption":"capítulo, tema, quem joga e o que buscar","source":"URL, se houver"}`;

const RULES = `Regras:
- PGN sempre em notação algébrica inglesa (K Q R B N), com cabeçalhos [White], [Black], [Event], [Date], [Result].
- Só inclua um PGN se ele veio de uma fonte encontrada na busca ou se for uma partida famosa cujos lances você conhece com segurança. Se não tiver certeza dos lances, deixe "pgn" como string vazia.
- Só inclua diagramas cuja posição você encontrou ou conhece com segurança. Não invente posições.
- Prefira uma lista menor e correta a uma lista longa e duvidosa.
- Escreva textos em português do Brasil.
- Termine a resposta com UM único bloco \`\`\`json\`\`\` e nada depois dele.`;

/** Procura partidas e diagramas contidos num livro. */
export async function findBook(book) {
  const b = typeof book === 'string' ? { title: book } : book;
  const system = `Você é um bibliotecário especialista em literatura de xadrez e ajuda um estudante brasileiro a montar a biblioteca de estudo dele.
Dado um livro, use a busca na web para identificá-lo (título exato, autor, ano) e encontrar as partidas e posições (diagramas) que ele contém: índices de partidas do livro, coleções de partidas do livro em sites como chessgames.com, resenhas, PGNs publicados, sumários.
Livros em português:
- Muitas vezes o livro é uma edição brasileira ou portuguesa de uma obra estrangeira (ex.: "Meu Sistema" = "My System", de Nimzowitsch). Identifique a obra original e pesquise também pelo título original: a tradução traz as mesmas partidas e diagramas. Informe o título original em "original_title".
- Se for uma obra escrita originalmente em português, pesquise em fontes em português (sites e blogs de xadrez brasileiros, CBX, descrições de editoras e livrarias, Estante Virtual) e também pelos jogadores e partidas que o livro cita.
- Livros em português usam notação com R (rei), D (dama), T (torre), B (bispo), C (cavalo). Converta sempre para a notação inglesa (K, Q, R, B, N) no PGN.
- Capítulos, legendas e notas devem ficar em português; se souber como a edição brasileira chama o capítulo, use esse nome.
Retorne no máximo 40 itens.
${ITEM_FORMAT}
${RULES}
Formato final:
{"book":{"title":"...","original_title":"título original, se for tradução; senão vazio","author":"...","year":"...","summary":"2-3 frases em português sobre o livro"},"items":[...],"notes":"o que foi encontrado e limitações (ex.: diagramas não disponíveis online)"}`;
  const desc = [
    `Livro: ${b.title}`,
    b.author && `Autor: ${b.author}`,
    b.original && `Título original: ${b.original}`,
    b.publisher && `Editora: ${b.publisher}`,
    b.year && `Ano: ${b.year}`,
    b.isbn && `ISBN: ${b.isbn}`,
  ].filter(Boolean).join('\n');
  const text = await ask({ system, content: desc, tools: WEB, effort: 'medium' });
  return parseJson(text);
}

/** Busca partidas pelos nomes dos jogadores. */
export async function searchGames({ white, black, extra }) {
  const system = `Você é um pesquisador de partidas de xadrez. Use a busca na web (chessgames.com, 365chess, lichess, chess.com, chesstempo, bases PGN) para encontrar partidas reais conforme o pedido.
Retorne no máximo 20 partidas, as mais relevantes/famosas primeiro.
${ITEM_FORMAT}
Neste caso use apenas itens "game".
${RULES}
Formato final:
{"items":[...],"notes":"observações curtas sobre a busca"}`;
  let q = black
    ? `Partidas entre ${white} e ${black} (qualquer cor).`
    : `Partidas de ${white}.`;
  if (extra) q += ` Filtro adicional: ${extra}.`;
  const text = await ask({ system, content: q, tools: WEB, effort: 'medium' });
  return parseJson(text);
}

/** Lê um diagrama a partir de uma foto e devolve a FEN. */
export async function readDiagram(base64, mediaType, hint = '') {
  const system = `Você lê diagramas de xadrez (de livros, revistas, apostilas ou telas) a partir de fotos.
Método: identifique as bordas do tabuleiro e a orientação (coordenadas impressas, posição dos reis e dos peões, legenda). Depois examine casa por casa, da fileira 8 à 1 e da coluna a à h, distinguindo peças brancas (contorno/vazadas) de pretas (preenchidas).
A FEN deve estar sempre na orientação padrão (fileira 8 em cima), mesmo que o diagrama mostre as pretas embaixo.
Determine quem joga pela legenda ("Brancas jogam", "White to move", "Pretas jogam", triângulo/indicador ao lado do diagrama). Se não houver indicação, use "w".
Se houver vários diagramas na foto, leia o maior ou mais central e diga isso em "notes".
Escreva "notes" em português do Brasil, citando casas duvidosas.`;
  const schema = {
    type: 'object',
    properties: {
      fen: { type: 'string', description: 'FEN completa da posição' },
      side_to_move: { type: 'string', enum: ['w', 'b'] },
      confidence: { type: 'string', enum: ['alta', 'média', 'baixa'] },
      caption: { type: 'string', description: 'Legenda do diagrama, se visível' },
      notes: { type: 'string' },
    },
    required: ['fen', 'side_to_move', 'confidence', 'caption', 'notes'],
    additionalProperties: false,
  };
  const content = [
    { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
    { type: 'text', text: 'Monte a posição deste diagrama.' + (hint ? ` Dica: ${hint}` : '') },
  ];
  const text = await ask({
    system, content, effort: 'high', maxTokens: 16000,
    format: { type: 'json_schema', schema },
  });
  return parseJson(text);
}
