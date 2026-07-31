# Por que o ZARK Pincel é assim

Este documento registra as decisões de arquitetura e o que as motivou. Ele existe para
que quem for mexer no código entenda **por que** certas coisas são proibidas aqui —
várias delas parecem restrições arbitrárias até você conhecer a medição que as originou.

Antes da primeira linha de código, três editores visuais de código aberto foram estudados
e um acervo real de páginas foi medido. O que segue é o que sobrou disso.

---

## 1. O que foi medido no acervo real

Seis páginas HTML reais, geradas por IA e depois editadas à mão, foram analisadas:

| Arquivo | linhas | blocos `<style>` | blocos `@media` | variáveis CSS | classes repetidas |
|---|---|---|---|---|---|
| painel de ensaios | 3034 | 1 | 6 | 25 | 62/119 |
| proposta comercial | 710 | 1 | 4 | 9 | 29/65 |
| landing page | 1587 | 1 | 2 | 12 | 72/167 |
| apresentação | 1531 | 1 | 3 | 16 | 29/46 |
| visualizador de design system | 3550 | 1 | 2 | 62 | 127/225 |
| landing (segunda) | 585 | 1 | 2 | 13 | 17/39 |

Quatro invariantes valeram em 6 de 6 arquivos, e cada uma virou uma decisão de projeto:

**Exatamente um bloco `<style>`.** Sem `@import`, sem folha externa, sem ordem de
carregamento para desempatar. O universo CSS é um bloco só — o que torna a resolução de
cascata no servidor um problema tratável em vez de um pântano.

**Variáveis CSS sempre presentes** (9 a 62 por arquivo). Por isso o seletor de cor oferece
`var(--x)` **antes** de hex: gravar `#f56f10` onde havia `var(--laranja)` quebraria o design
system do arquivo em silêncio.

**De 2 a 6 blocos `@media`, todos desktop-first** (`max-width`). Poucos e gerenciáveis — mas
a convenção precisa ser detectada, nunca assumida, porque criar um bloco `min-width` num
arquivo desktop-first inverte o significado da regra.

**Cerca de 40% das classes se repetem.** `.card` aparece 8 vezes, `.reveal` 25 vezes. É por
isso que **o seletor CSS não serve como âncora** para localizar o elemento no arquivo. A
âncora é posicional: offset de byte do `parse5` mais XPath. E é por isso que existe o diálogo
"essa regra atinge N elementos" — numa página com seis cards, editar `.card` sem avisar seria
uma armadilha.

---

## 2. A lacuna que o produto ocupa

Foi feito um levantamento de como as ferramentas de edição visual existentes aplicam estilo.
O resultado, verificado por leitura de código e não por documentação:

| | Como aplica estilo | Sabe qual regra CSS governa? | Trata `@media`? |
|---|---|---|---|
| editores visuais em geral | `element.style[prop] = valor` | não | não |
| ferramentas de handoff para IA | não editam — delegam | n/a | n/a |
| **ZARK Pincel** | edita a declaração na regra | **sim** | **sim** |

Nas duas ferramentas de edição estudadas, `document.styleSheets`, `cssRules`, `insertRule` e
`CSSStyleRule` aparecem **zero vezes**. Elas escrevem `style` inline e não têm como saber de
onde o valor atual veio.

O efeito colateral disso é concreto e foi reproduzido: num elemento cujo `font-size` vem de
`clamp(2rem, 5vw, 4rem)`, o valor inline está vazio e o computado é um pixel absoluto. O
primeiro clique num controle de tamanho grava `66px` fixo — e o responsivo daquele elemento
morre sem aviso.

Resolver a cascata antes de gravar é o trabalho que essa lacuna exige, e é o que o
`src/client/cascade.ts` faz: percorre as regras coletadas, filtra por `@media` ativo, ordena
por especificidade e ordem de origem. Foi validado contra o `CSS.getMatchedStylesForNode` do
próprio Chrome, que é a resposta oficial do navegador para a mesma pergunta.

---

## 3. Requisitos que caíram direto na spec

1. **Âncora posicional, nunca por seletor** — 40% das classes se repetem.
2. **Contar os alvos antes de gravar** — a cascata é resolvida no servidor, não só no navegador.
3. **Nunca achatar valor herdado** — se a propriedade vem de `clamp()`, `var()` ou `calc()`,
   a notação do autor é preservada. Cor nunca é convertida para outro espaço.
4. **Oferecer `var(--x)` antes de hex** — variáveis existem em 6/6 arquivos.
5. **Nunca escrever `position: absolute`** a partir de um gesto de arrastar — o gesto vira
   `order`, `gap`, `margin` ou alinhamento, para que o responsivo sobreviva.
6. **Não sujar o DOM da página** — o overlay vive em Shadow DOM; o estado fica em `WeakMap`;
   os carimbos de âncora são injetados **apenas na cópia servida** e nunca chegam ao disco.
7. **Detectar a convenção de breakpoint do arquivo** antes de criar um bloco `@media` novo.
8. **Tratar edição concorrente** — um agente de IA pode reescrever o arquivo enquanto o
   navegador edita. Daí a trava por hash na gravação atômica.

---

## 4. Disciplina de licença

Nada aqui foi copiado sem verificar a licença arquivo por arquivo.

**ClickDeck (MIT)** — o único projeto do qual há código de terceiro nesta árvore. O arquivo
`third_party/clickdeck/css-facts.ts` (estilos computados curados: só o que diverge do padrão,
para economizar token no handoff) veio de lá, com `LICENSE` e `NOTICE.md` ao lado, como a MIT
exige. O padrão de **declarar a confiança e a origem de cada pista** no prompt gerado também
veio de lá, e está creditado no gerador de prompt.

**Projetos sob Apache-2.0** — permissiva e compatível, mas a §6 proíbe usar os nomes e marcas
do projeto para sugerir endosso. Por isso nenhum nome de terceiro aparece no nome, no README
de instalação ou no material de divulgação desta ferramenta.

**Projetos sob AGPL-3.0** — a §13 (interação por rede) alcança exatamente a nossa forma:
servidor local mais navegador. Esse código foi tratado como **material de estudo apenas**.
Nenhuma linha dele existe aqui, e nenhuma deve passar a existir.

Pacotes com licença ambígua (MIT no `package.json`, AGPL na raiz do repositório, `private: true`)
foram tratados como AGPL. Na dúvida, a leitura mais restritiva vale.

---

## 5. O que ainda não existe

- **Arrastar com snap ao layout.** O gesto está desenhado — vira `order`/`gap`/`margin`,
  nunca posicionamento absoluto — mas não foi implementado.
- **Extensão de Chrome.** Hoje a ferramenta é um servidor local mais um overlay injetado.
  A extensão seria uma casca fina sobre o mesmo daemon.
- **Operações de estrutura** (duplicar, deletar, esconder, trocar imagem) estão na spec e
  fora da versão atual.

---

Ver também: [COMO-FUNCIONA.md](COMO-FUNCIONA.md) para o funcionamento interno do motor de
gravação, e [CONTRIBUINDO.md](CONTRIBUINDO.md) para as regras de contribuição.
