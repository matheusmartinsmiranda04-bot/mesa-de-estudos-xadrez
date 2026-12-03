# Mesa de Estudos · Xadrez (PWA pessoal)

## Rodar no computador
```
npx http-server -p 5173 -c-1
```
Abra http://localhost:5173 e configure sua chave da API do Claude em **Ajustes**.

## Instalar no celular
O PWA precisa de HTTPS para instalar e usar a câmera. O jeito mais simples é publicar
esta pasta no GitHub Pages (ou Netlify/Vercel, arrastando a pasta). Depois abra o link no
celular → menu do navegador → “Adicionar à tela inicial”.

## O que usa a internet
- Livros, Buscar e Foto chamam o Claude (Opus 5.5) com a sua chave; Livros e Buscar usam busca na web.
- Tabuleiro, editor e Biblioteca funcionam offline depois do primeiro acesso.
- Dados ficam no `localStorage` do aparelho — use Ajustes → Exportar backup.
