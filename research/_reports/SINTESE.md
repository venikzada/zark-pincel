# Síntese da descoberta — editor visual ZARK

> Consolida `clickdeck.md`, `visbug.md`, `stagewise.md` + análise do acervo real do Renan.
> Status: **falta o relatório do motor de write-back** (`write-back-engine.md`), que é a peça decisiva.
> Data: 2026-07-24

---

## 1. Decisões já travadas com o Renan

| # | Pergunta | Decisão |
|---|---|---|
| 1 | Onde a ferramenta roda | **Só HTML local** gerado pelo Claude Code. Escreve direto no arquivo. Sem preview hospedado. |
| 2 | Handoff pra IA | **Os dois**: botão "Copiar pra IA" (clipboard) **e** fila de pedidos em arquivo. |
| 3 | Posicionar elemento | **Arrastar com snap ao layout** — o gesto vira `order`/`gap`/`margin`/alinhamento, nunca `position:absolute`. Responsivo preservado. |
| 4 | Responsivo | **Detecta o breakpoint atual e grava no `@media` certo**, criando o bloco se não existir. Badge visível antes de salvar. |
| 5 | Escopo V1 | Texto+tipografia, cor+efeito, espaço+layout, **e** estrutura (duplicar/deletar/esconder/trocar imagem). |
| 6 | Regra atinge N elementos | **Avisa e deixa escolher.** Mostra "essa regra governa 8 elementos", pisca os outros 7, oferece [mudar os 8] vs [só este → cria classe]. |

**Consequência dura da #6:** o servidor precisa resolver a cascata e *contar os alvos* antes de gravar. Não dá pra empurrar isso só pro navegador.

---

## 2. O acervo real do Renan (medido, não suposto)

| Arquivo | linhas | `<style>` | `@media` | `style=` | vars CSS | classes repetidas |
|---|---|---|---|---|---|---|
| zark-ensaios-panel | 3034 | 1 | 6 | 41 | 25 | 62/119 |
| DRIGO proposta | 710 | 1 | 4 | 4 | 9 | 29/65 |
| figma-to-elementor landing | 1587 | 1 | 2 | 35 | 12 | 72/167 |
| skills-zark (apresentação) | 1531 | 1 | 3 | 48 | 16 | 29/46 |
| ds-viewer | 3550 | 1 | 2 | 344 | 62 | 127/225 |
| zark-ensaios-landing | 585 | 1 | 2 | 1 | 13 | 17/39 |

**Invariantes do corpus** (valem em 6/6 arquivos):
- **Exatamente 1 bloco `<style>`.** Sem `@import`, sem folha externa própria, sem ordem de carregamento pra desempatar. O universo CSS é um bloco só.
- **Variáveis CSS sempre presentes** (9–62). O pega-cor *precisa* oferecer `var(--x)` antes de hex, senão quebra o design system.
- **2–6 blocos `@media`**, desktop-first (`max-width`). Poucos e gerenciáveis.
- **~40% das classes são repetidas.** `.card` ×8, `.reveal` ×25 → **seletor de classe não serve como âncora**. Âncora tem que ser posicional (parse5 `sourceCodeLocation` + XPath).

---

## 3. Mapa de licenças — o que pode ser copiado

| Projeto | Licença | Veredito |
|---|---|---|
| **ClickDeck** | MIT | ✅ Forkar à vontade |
| **VisBug** | Apache-2.0 | ✅ Copiar arquivos com header de modificação + cópia da LICENSE em `third_party/visbug/`. Permissiva, **não** copyleft — podemos fechar nosso código. Proibido usar o nome "VisBug"/"Google". |
| **stagewise (raiz, `apps/browser/**`)** | **AGPL-3.0** | ❌ **Não tocar.** §13 (interação por rede) nos atinge: somos servidor local + navegador. |
| **stagewise `packages/karton`** | MIT (LICENSE.md próprio + publish npm no CI) | ✅ Único inequívoco. RPC tipado bidirecional + sync de estado sobre WebSocket, com reconexão. |
| stagewise `agent-core`, `agent-shell` | MIT no package.json × AGPL na raiz, `private:true` | ⚠️ Zona cinza. **Estudar, não copiar.** |

Verificado à mão: `karton/LICENSE.md` = MIT · grep de MCP no repo = vazio · `codeMetadata` = 4 ocorrências, nenhuma atribuição real.

---

## 4. O fosso: ninguém resolve a cascata

| Ferramenta | Como aplica estilo | Sabe qual regra CSS governa? | `@media`? |
|---|---|---|---|
| ClickDeck | `element.style[prop] = valor` | **Não** | **Zero** |
| VisBug | `el.style.marginTop = '13px'` | **Não** (só `getAttribute('style').includes(prop)` pra pintar badge) | **Zero** |
| stagewise | não edita — delega pra IA | n/a | n/a |
| DevTools Workspaces | edita regra real | sim (é o browser) | ⏳ **em apuração** |

Grep confirmado nos dois: `document.styleSheets`, `cssRules`, `insertRule`, `CSSStyleRule` → **0 ocorrências**.

**As duas melhores ferramentas de edição visual do mundo — uma delas do próprio time do Chrome — escrevem inline style e não fazem ideia de qual regra CSS governa o elemento.** Essa é a lacuna do produto.

Efeito colateral do inline no ClickDeck: `before` = valor inline (vazio), `after` = computed em px absoluto → o primeiro clique num `font-size` achata o herdado. `clamp(2rem, 5vw, 4rem)` vira `66px` fixo e o responsivo morre.

E o stagewise **não faz source mapping**: `codeMetadata` é sempre `[]`; o que ele chama de source mapping é grep guiado por atributos. Os plugins React/Vue/Vite citados na doc foram deletados do repo. **Em HTML estático o problema é fácil** (parse5 dá offset/linha por nó; XPath é 1:1 com a árvore parseada porque não há hidratação) — é exatamente onde somos fortes.

Bônus estratégico: stagewise tem **zero MCP** hoje. Ele abandonou o handoff-pra-agente-externo e *virou* o agente. O nicho "me dá o contexto perfeito que eu uso no **meu** Claude Code" está vago.

---

## 5. O que levar de cada um

### ClickDeck (MIT) — ~1.900 linhas, zero `chrome.*`
🔥 **ROUBAR**
- `src/export/unified-prompt.ts` (380 l) + `intent-prompt.ts` (831 l) — gerador de prompt. Padrão notável: **declara a confiança e a origem de cada inferência espacial** pra IA.
- `src/export/change-summary.ts` (293 l) — agrupa/esmaga patches + diff de texto por prefixo/sufixo comum.
- `css-facts.ts` — computed styles curados, só o que diverge do default. Economiza token.
- `computeActiveGuides` + `snapRectToGuides` (`intent-ghost.ts:60-142`, ~80 l) — **nosso snap-ao-layout, pronto.**
- `selection.ts` — heurística: ignora container >40% do viewport (resolve "cliquei no card e pegou a seção").
- `createElementLocator` + `assessSelectorStability` (`dom-utils.ts`), `placeCaretFromPoint`.

⛔ **IGNORAR**: `style-actions.ts` (escreve inline — é o que não podemos fazer), `html.ts` (serializa DOM renderizado), `panel.ts`, exports de imagem/PDF, service-worker, i18n.

🐛 Corrigir ao forkar: `style-actions.ts:453,461` usam `\\d` em vez de `\d` → imagem com `width:50%` vira `70px`. E `(input as any).__promptLanguage` em `intent-prompt.ts:596,619,725` fura o type system.

Qualidade: 27 arquivos de teste / ~267 casos, e2e Playwright, `strict: true`.

### VisBug (Apache-2.0)
🔥 **COPIAR LITERAL** (com header de modificação): `measurements.js` (8 casos posicionais de distância, matemática pura) · `deepElementFromPoint` (`common.js:4-21`) · `isFixed.js` · **`getStyles` + `desiredPropMap`** (`utilities/styles.js:12-55` + `design-properties.js:3-38` — filtra "props significativas" comparando computado vs default; é o critério de *o que merece ser escrito no arquivo*) · `getComputedBackgroundColor` · `box-model.element.js` (185 l, autocontido) · motor de contraste WCAG2.1 + APCA.

🔥 **COPIAR A TÉCNICA** (sem obrigação de licença): **Popover API** (`popover=manual` + `showPopover()`) pra jogar o overlay no top layer — fura qualquer `z-index` sem guerra de camadas · shadow closed + `adoptedStyleSheets` · "feature = factory que retorna teardown" · mapa declarativo `hotkey→tool→instruction`.

📚 **ESTUDAR**: `move.js` reordena no DOM via `insertBefore` (é a operação mais fácil de persistir) · `position.js` `draggable()` incl. o truque `travelDistance < 5 → trata como click` · `accountForOtherJustifyContent` (`flex.js:60-67`) · `stopBubbling` (`text.js:13`).

⛔ **IGNORAR**: `selectable.js` (806 l, god-object, sobrescreve `document.onkeydown`, **suja o DOM com 8 atributos** → usar `WeakMap`) · `boxshadow.js` (índices mágicos) · `hueshift.js` (converte tudo pra `hsl()`, destrói `var(--lava)`) · toolchain inteiro (rollup 2, postcss 7, ava 1.4).

Armadilhas desarmadas: "DevBug" **não** é build standalone (é `sed` de rename) · pacote npm `visbug` é placeholder vazio (221 bytes) · link de CDN do readme está morto (404).
**Standalone confirmado**: `app/index.html:39` `<vis-bug></vis-bug>` + `:756` `bundle.js`.
Estado: `main` parado desde 2024-11-15 (nosso clone == HEAD do upstream, verificado). Copiar arquivos, não depender como lib viva.

### stagewise — ideias, quase nenhum código
🔥 **CÓDIGO MIT USÁVEL**: `@stagewise/karton` — resolve o canal servidor↔overlay inteiro (RPC tipado bidirecional, WebSocket, reconexão com backoff).

🔥 **IDEIAS LIVRES (reimplementar)**:
- **Contexto como artefato em disco, não string de prompt.** Grava `div_pricing-pro.swdomelement`; a mensagem carrega só `[](path:att/<blob>)` **inline, na posição do cursor**, no meio da frase em português.
- Envelope `<file><metadata>type:dom-element|lines:…</metadata><content>{JSON}</content></file>`; `<user-msg>` **sempre por último**.
- **Anexo = sempre inteiro; menção = preview de 30 linhas.** ("truncar perderia a intenção")
- Anti-ambiguidade: **XPath posicional com índices + screenshot recortado** são os dois pesos-pesados. Resto é reforço.
- `interactionState` com aviso explícito de que os estilos podem refletir `:hover`.
- Limites por campo (innerText 512, attrs 100, filhos 5, irmãos 10) + budget global com truncamento sanduíche.
- Dedup por hash SHA-256; guardas de path traversal.

❌ **AGPL, não tocar**: todo `apps/browser/**` — incl. `web-content-preload/utils.ts`, `selected-element-tracker/`, e os schemas Zod de `shared/selected-elements/`.

---

## 6. Requisitos derivados (entram na spec)

1. **Âncora posicional, não por seletor** — classes repetem 40% das vezes. `parse5` com `sourceCodeLocation` + XPath.
2. **Contar alvos antes de gravar** — a decisão #6 exige resolver cascata no servidor.
3. **Nunca achatar valor herdado** — se a propriedade vem de `clamp()`/`var()`, preservar a notação. Nunca converter cor pra `hsl()`.
4. **Oferecer `var(--x)` antes de hex** — o corpus tem variáveis em 6/6 arquivos.
5. **Nunca escrever `position:absolute`** a partir de arrasto — só `order`/`gap`/`margin`/alinhamento.
6. **Não sujar o DOM** — overlay em Shadow DOM + Popover API; estado em `WeakMap`; carimbos de âncora removidos ao salvar.
7. **Detectar convenção de breakpoint do arquivo** (mobile-first vs desktop-first) antes de criar bloco `@media` novo.
8. **Tratar edição concorrente** — Claude Code pode reescrever o arquivo enquanto o navegador edita.

---

## 7. Em aberto

- ⏳ **Motor de write-back**: `parse5` + `magic-string` + `postcss` dá conta? `postcss` preserva formatação em edição pontual (medido, não suposto)?
- ⏳ **Chrome DevTools Workspaces pode matar metade do projeto?** Se um servidor local servindo `/.well-known/appspecific/com.chrome.devtools.json` já ganha write-back de CSS de graça — quais os limites reais (só `.css` externo ou também `<style>` inline? mudança de DOM persiste?).
- ⏳ **Chrome DevTools Protocol** como caminho pra ler a cascata já resolvida (`CSS.getMatchedStylesForNode`) em vez de reimplementar matching de seletor no servidor.
- Nome do produto.
