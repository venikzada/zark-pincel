# ClickDeck — dissecação para o zark-visual-editor

Repo analisado: `/Users/renankennedy/Projetos/Renanzk/zark-visual-editor/research/ClickDeck`
Versão: 1.3.4 · Licença MIT · TypeScript + Vite · Manifest V3 · **zero dependências de runtime**
Total: ~17.000 linhas em `src/` (incluindo 27 arquivos de teste)

> **TL;DR estratégico:** ClickDeck é um editor visual que escreve **100% inline style** (`element.style.x`), **não tem NENHUMA noção de CSSOM, @media ou breakpoint**, e por design declarado **não faz write-back no arquivo-fonte** — ele delega isso a uma IA externa via prompt. Ou seja: a parte que é o *core* do nosso projeto (gravação cirúrgica no `index.html`, dentro da regra CSS e do `@media` certo) **não existe aqui e não pode ser copiada**. O que vale ouro é (a) o **gerador de prompt estruturado**, (b) o **ElementLocator** (descritor multi-sinal de elemento) e (c) o **snap-to-guides** puro.

---

## 1. ARQUITETURA

Extensão MV3 clássica de 2 processos, sem popup e sem devtools panel. O "painel" é injetado **dentro da página** pelo content script.

`public/manifest.json`: `background.service_worker: background.js`, `content_scripts: [content.js]` em `<all_urls>` `document_idle`, permissões `activeTab`/`scripting`/`storage`.
`vite.config.ts:11-14` define exatamente 2 entries: `src/background/service-worker.ts` e `src/content/main.ts`.

Fluxo: usuário clica no ícone → `service-worker.ts:101` `chrome.action.onClicked` → `chrome.tabs.sendMessage(TOGGLE)` (`service-worker.ts:46`) com fallback de re-injeção via `chrome.scripting.executeScript` (`service-worker.ts:50`) → `main.ts:10` recebe → `controller.toggle()`.

### Mapa de `src/` (uma frase cada)

| Diretório/arquivo | O que é |
|---|---|
| `src/background/service-worker.ts` (123L) | Liga/desliga a extensão na aba, re-injeta o content script e faz `captureVisibleTab` para os exports de imagem. |
| `src/content/main.ts` (22L) | Entrypoint do content script; só instancia o controller e escuta a mensagem de toggle. |
| `src/content/controller.ts` (**1764L**) | **O deus-objeto**: orquestra seleção, hover, clique, contenteditable, undo/redo, persistência, troca de imagem/vídeo, modo intent e todas as ações do painel. |
| `src/content/panel.ts` (721L) | Constrói o painel flutuante de UI (uma única `innerHTML` gigante) com todos os botões de estilo, exportação, drag e collapse. |
| `src/content/overlay.ts` (700L) | Cria o `<div>` de outline laranja que segue o elemento + **injeta TODO o CSS da UI** como uma string única. |
| `src/content/selection.ts` (192L) | Decide **qual** elemento sob o cursor é selecionável (heurísticas de container grande, tags de conteúdo, Tab/Shift+Tab). |
| `src/content/style-actions.ts` (530L) | Traduz cada botão do painel numa mudança de propriedade CSS e **aplica inline**. |
| `src/content/dom-utils.ts` (495L) | Gera o `ElementLocator` (cssPath, nth-of-type, descritores semânticos, estabilidade do seletor) + `placeCaretFromPoint`. |
| `src/content/css-facts.ts` (173L) | Snapshot compacto e curado de computed styles ("CSS facts") para enfiar no prompt de IA. |
| `src/content/complex-elements.ts` (285L) | Classifica SVG/canvas/iframe/fórmula como blocos "não-editáveis em profundidade" e gera notas de aviso pro prompt. |
| `src/content/visual-units.ts` (256L) | Varre o DOM (TreeWalker incluindo TEXT_NODE) e produz "unidades visuais" com rect — a base geométrica de tudo. |
| `src/content/intent-region.ts` (301L) | Modela a região desenhada pelo usuário: anchor (slide/section/container/document), caixa relativa em %, page mode. |
| `src/content/region-context.ts` (395L) | Enriquece a região: candidatos rankeados, referências vizinhas (acima/abaixo/esq/dir com distância), hints de alinhamento. |
| `src/content/intent-overlay.ts` (131L) | Overlay de "desenhar retângulo com o mouse". |
| `src/content/intent-ghost.ts` (402L) | **Caixa fantasma arrastável com snap às guias** de alinhamento dos outros elementos. |
| `src/content/intent-draft-panel.ts` (455L) | Painel-lista dos "intents" rascunhados (nota do usuário, ação move/remove/intent). |
| `src/content/intent-draft-state.ts` (60L) | Estado puro: rotula os markers (1A/1B/DEL) e escolhe a próxima cor. |
| `src/content/presentation-mode.ts` (577L) | Modo apresentação fullscreen para páginas com slides. |
| `src/content/presentation-diagnostics.ts` (312L) | Coleta diagnósticos de detecção de slides. |
| `src/content/i18n.ts` (510L) | Labels EN/ZH do painel (tabela estática). |
| `src/state/editor-state.ts` (269L) | Tipos de patch (style/content/attribute), serialização, hidratação por locator. |
| `src/state/history.ts` (13L) | Duas pilhas: `undoStack` / `redoStack`. |
| `src/state/style-token.ts` (17L) | União literal das 16 propriedades CSS suportadas. |
| `src/export/unified-prompt.ts` (380L) | **Gerador do "Copy AI Edit Prompt"** — TodoList + regras + detalhes por mudança. |
| `src/export/intent-prompt.ts` (831L) | Gerador dos blocos de operação (intent/move/remove) com toda a semântica espacial. |
| `src/export/change-summary.ts` (293L) | Agrupa patches por elemento, faz diff de texto (prefix/suffix comum) e formata. |
| `src/export/html.ts` (84L) | Exporta snapshot HTML clonando `document.documentElement`. |
| `src/export/long-image.ts` / `image-pdf.ts` / `simple-image-pdf.ts` | Exports de imagem longa e PDF por captura de viewport + costura em canvas. |
| `src/export/ask-gemini.ts` (181L) | 3 prompts estáticos gigantes de "review de página" (flow/focus/interaction). |
| `src/diagnostics/logger.ts` (63L) | Ring buffer de logs copiável pro clipboard. |

**Onde está o quê:** UI do painel → `panel.ts` + CSS em `overlay.ts`. Seleção de elemento → `selection.ts` (decisão) + `controller.ts:571-681` (eventos). Controles de estilo → `style-actions.ts` (lógica) + `panel.ts` (botões) + `controller.ts:758-799` (registro do patch).

---

## 2. SELEÇÃO DE ELEMENTO

**Detecção sob o cursor:** não usa `elementFromPoint`. Usa `event.target` cru dos listeners globais em fase de captura:
```
controller.ts:1690-1691
window.addEventListener("mousemove", handleMouseMove, true);
window.addEventListener("click", handleClick, true);
```

**Resolução do alvo** — `selection.ts:112` `resolveEditableTarget(target, currentSelected)`, com 3 heurísticas em cascata:
1. `findComplexElementFromTarget` — se o clique caiu dentro de SVG/canvas/iframe/fórmula, sobe pro bloco inteiro (`selection.ts:116`).
2. `isLargeContainer` (`selection.ts:51-103`) — se o elemento ocupa **> 40% da área do viewport** e é `div/main/section/article/header/footer/aside`, **não seleciona ele**: desce pro primeiro descendente "significativo" (`findMeaningfulDescendant`). Só seleciona o container se ele já era o selecionado (efeito "segundo clique sobe de nível").
3. `isExplicitContentTarget` (`selection.ts:147-192`) — só aceita tags de conteúdo (h1-h6, p, span, li, td, img, button, a…) **ou** elementos que tenham nó de texto direto. Senão retorna `source: "background-block"` → clique em fundo **limpa a seleção**.

**Outline/overlay** — `overlay.ts:34-46`. Extremamente simples e bom: um único `<div class="clickdeck-outline">` `position: fixed` que recebe `left/top/width/height` de `target.getBoundingClientRect()`. Borda `2px solid #f97316` + `box-shadow` de halo. Fica dentro de um root `position:fixed; inset:0; z-index:2147483647; pointer-events:none` (`overlay.ts:61-66`).

Sincronização: `updateOutline` é chamado em `scroll`, `resize` **e num `setInterval` de 200ms** (`controller.ts:1705-1709`) — gambiarra para pegar mudanças de layout. Não usa `ResizeObserver`/`IntersectionObserver`.

**Hover vs clique:**
- Hover (`controller.ts:571-593`): só atualiza `hoveredElement` e redesenha o outline **se nada estiver selecionado**. Nenhum estilo visual diferente entre hover e selected — é literalmente o mesmo outline.
- Clique (`controller.ts:595-681`): `preventDefault + stopPropagation`, define `selectedElement`, atualiza o painel e **já entra em contenteditable** se o alvo for textual.
- Teclado: `Escape` limpa seleção; `Tab` sobe pro pai, `Shift+Tab` desce pro primeiro filho (`selection.ts:27-49`) — regra determinística e testada.

**Seleção múltipla: NÃO EXISTE.** `selectedElement` é uma única variável `Element | null`. O único mecanismo "multi" é o modo intent, que desenha um retângulo e coleta as visual units que caem dentro dele — mas isso vira nota pra IA, não seleção editável.

**Reaproveitável isolado?** `selection.ts` é **100% puro e sem dependência de chrome.*** — importa só `dom-utils` e `complex-elements`. `overlay.ts` também. Ambos são forkáveis diretos. As heurísticas de `isLargeContainer`/`isExplicitContentTarget` são exatamente o tipo de coisa chata de acertar do zero e valem cópia.

---

## 3. APLICAÇÃO DE ESTILO — **A RESPOSTA CRÍTICA**

### Resposta curta: **inline style. Só isso. Sempre.**

`src/content/style-actions.ts:351-353` — o final de `applyStyleAction()`:
```ts
for (const change of changes) {
  element.style[change.property] = change.after;
}
```

E o replay de undo/redo/restore, `src/content/controller.ts:513-517` (`applyPatchValue`):
```ts
if (patch.kind === "style") {
  if ("style" in patch.targetElement) {
    (patch.targetElement as Element & { style: CSSStyleDeclaration }).style[patch.property] = value;
  }
}
```

**Exemplo concreto — mudar font-size** (`style-actions.ts:56-68`):
```ts
case "font-larger":
  changes = [{
    property: "fontSize",
    before: element.style.fontSize,          // ← inline anterior (string vazia se nunca mexeu)
    after: `${parseFloat(computed.fontSize) + 2}px`   // ← computed atual + 2px, sempre em px absoluto
  }];
```
Note o detalhe importante: o **`before` é o valor inline** (frequentemente `""`), mas o **`after` é calculado do computed**. Isso significa que a primeira mudança sempre "achata" o valor herdado da folha de estilo num px absoluto inline. Um `h1 { font-size: clamp(2rem, 5vw, 4rem) }` vira `font-size: 66px` inline e **perde o responsivo**.

**Mudar cor** (`controller.ts:1330-1359`, ação `color:`):
```ts
const before = selectedElement.style.color;
selectedElement.style.color = colorValue;
```
Mesmo padrão. Direto no atributo `style`.

### O que ele NÃO faz
- ❌ **Não injeta stylesheet.** Não existe nenhuma `<style>` gerada com regras do usuário. A única `<style>` injetada é o CSS da própria UI (`overlay.ts:48-700`, `intent-ghost.ts:324-402`) e ela é explicitamente removida na exportação.
- ❌ **Não toca em CSSOM.** Grep exaustivo em todo `src/`: **zero ocorrências** de `document.styleSheets`, `cssRules`, `insertRule`, `CSSStyleRule`, `CSSMediaRule`, `adoptedStyleSheets`.
- ❌ **Não tem noção de classe CSS.** Nunca escreve numa regra `.hero h1 { }`. O conceito de "qual regra CSS controla esse elemento" simplesmente não existe no código.
- ❌ **Não tem variáveis CSS.** Zero `getPropertyValue("--...")` ou `setProperty("--...")`.

### `@media` / breakpoint / responsivo: **NÃO TEM. ZERO.**

Grep confirmado em todo `src/`:
- `matchMedia` → **0 ocorrências**
- `@media` → **1 ocorrência**, e é `@media print { [data-clickdeck] { display:none } }` no CSS da própria UI (`overlay.ts:648`)
- `breakpoint` → **0 ocorrências**
- `window.innerWidth` aparece 8×, mas **sempre** para geometria (área de viewport, escala de slide, crop de captura) — nunca para decidir breakpoint.

Não há detecção de largura de janela, nem escolha de bloco `@media` alvo, nem qualquer noção de que o mesmo elemento pode ter estilos diferentes em telas diferentes. **Este é o gap mais crítico entre ClickDeck e o que vamos construir — e ele é fundamental, não incidental**: como tudo é inline, inline sempre ganha de qualquer `@media`, então o modelo mental de ClickDeck é inerentemente incompatível com CSS responsivo.

### Propriedades suportadas (o universo inteiro)
`src/state/style-token.ts:1-17` — 16 propriedades: `fontSize, textAlign, color, backgroundColor, margin, padding, fontWeight, lineHeight, letterSpacing, borderRadius, width, height, minWidth, minHeight, maxWidth, objectFit`.

**Não tem `opacity`, não tem `filter`/`blur`, não tem `display`/`visibility` (esconder), não tem duplicar/deletar elemento.** Nosso escopo é maior. Deletar/mover só existe como *pedido pra IA* (`action: "remove"` / `"move"`), nunca como manipulação real do DOM.

Os incrementos são fixos e hard-coded (`style-actions.ts`): font ±2px, weight ±100 (clamp 100-900), line-height ±0.1 (clamp 1.0-2.4), letter-spacing ±0.02em (clamp -0.08 a 0.16), margin/padding ±4px (clamp 0-96), radius ±2px (clamp 0-48).

### 🐛 Bug encontrado (não coberto por teste)
`style-actions.ts:453` e `:461`, dentro de `stepSize()`:
```ts
const percentMatch = trimmed.match(/^(-?\\d+(?:\\.\\d+)?)%$/);
const pxMatch     = trimmed.match(/^(-?\\d+(?:\\.\\d+)?)px$/);
```
`\\d` **dentro de um regex literal** casa barra-invertida seguida de "d", não dígito. Compare com `readLineHeightRatio` na linha 505 do mesmo arquivo, que usa corretamente `\d`. Consequência: redimensionar uma imagem com `width: 50%` cai no fallback `Number.parseFloat` e converte para `70px`, **destruindo a largura percentual**. O teste `style-actions.test.ts:148` só cobre px.

---

## 4. "COPY AI EDIT PROMPT" — a parte que mais interessa

### Onde fica
- Handler do botão: `src/content/controller.ts:1022-1070` (`action === "copy-ai-prompt"`)
- **Montador principal: `src/export/unified-prompt.ts:195` `buildUnifiedPrompt(patches, intents, options)`**
- Agrupamento/diff: `src/export/change-summary.ts:36` `groupPromptChanges()` e `:213` `summarizeTextChange()`
- Blocos de operação espacial: `src/export/intent-prompt.ts:593/615/722` (`appendIntentOperation` / `appendMoveOperation` / `appendRemoveOperation`)
- Versão legada (mais simples, ainda no repo mas não usada pelo botão): `change-summary.ts:112` `buildAiEditPrompt()`

O botão gera **duas versões** (EN e ZH), abre um modal com textarea editável e só copia quando o usuário confirma (`controller.ts:1054-1068`). A versão ZH vem prefixada com um aviso de que é só pra conferência humana e que a EN é a que deve ir pro coding AI.

### Não há template literal único — o prompt é montado como `lines: string[]`

A estratégia é: um objeto `PROMPT_COPY` com todo o texto fixo bilíngue (`unified-prompt.ts:19-162`), e a função empurra linhas num array e faz `lines.join("\n")`.

### O TEXTO FIXO NA ÍNTEGRA (`unified-prompt.ts:19-89`, versão `en`)

```
Page context:
- Title: ${title}
- Scope: Current active browser page only.

Execution TodoList:

How to use location hints:
1. Use the original HTML structure as the source of truth, then use anchors, region contents, nearby references, and CSS facts to locate the edit.
2. Visual boxes are placement hints, not absolute CSS instructions. Do not blindly convert viewport boxes into hard-coded top/left coordinates.
3. Use Target B relativeBox and alignment hints as spatial intent. Prefer stable local layout edits over coordinate-only CSS.
4. CSS facts are a short factual snapshot of the selected element, not a full computed-style dump and not a classification rule system.

Global editing rules:
1. Keep all unrelated content, layout, and behavior unchanged.
2. Apply the smallest possible code changes.
3. Preserve the user's wording and intent. Do not treat the user note as literal page copy unless explicitly asked.
4. Keep changes limited to the selected region and directly related surrounding layout.
5. Match the existing visual style unless the user explicitly asks for another style.
6. If the intent, target, or placement is ambiguous, ask a clarifying question before editing instead of guessing broadly.
7. Do not redesign the whole slide/page or modify unrelated pages, slides, sections, content, scripts, or behavior.

Move operation rules:
1. Move Source A content toward Target B using DOM structure, local container, current layout, nearby references, and CSS facts.
2. If Move note is [not provided], infer the intent conservatively from visual boxes, region contents, nearby references, and CSS facts.
3. Target B is a placement reference, not replacement content.
4. Interpret the move as the desired final visual placement of Source A content, not as an instruction to recreate ClickDeck selection boxes or markers.
5. Implement the move through the page's existing layout flow first: parent alignment, flex/grid placement, margin, max-width, gap, order, or a local wrapper.
6. Preserve source size/proportion/style and only make local spacing adjustments needed to fit.
7. Preserve obvious alignment relationships such as edge alignment, centering, relative offset, and spacing rhythm.
8. Avoid brittle coordinate-only fixes unless the original layout is already absolute-positioned and no safer local layout edit exists.

Remove operation rules:
1. Remove the selected region from the source HTML/CSS, or hide it only if that matches the existing implementation style.
2. Preserve surrounding layout where possible. If removal leaves an obvious gap, adjust only local spacing/layout.
3. Avoid unintended layout shifts outside the selected region.

Intent operation rules:
1. Implement the user note only inside the selected region and directly related local layout.
2. Infer whether the note means add, delete, replace, restyle, or a small local rearrangement from the wording.
3. If the selected region is empty, use it as the intended placement area for new content.

Task Details:

Final alignment checklist:
1. Complete every task in the Execution TodoList exactly once.
2. For each task, match the task id to its detail block before editing.
3. If a task cannot be completed safely or is ambiguous, list it under `Unresolved` with the task id instead of ignoring it.
4. Do not merge two tasks silently, skip a task, or apply one task to the wrong element.
5. Keep source changes minimal and limited to HTML/CSS unless the task explicitly requires otherwise.
```

### A ESTRUTURA MONTADA (`unified-prompt.ts:213-379`, na ordem exata)

```
ClickDeck AI edit prompt

Page context:
- URL: <window.location.href>
- Title: <document.title>
- Scope: Current active browser page only.

Execution TodoList:
- [ ] TASK-1 | MOVE | Target: Source A -> Target B | Details: OP-1
- [ ] TASK-2 | STYLE/CONTENT | Target: h1#hero-title "Bem-vindo" | Details: Change-1

<How to use location hints — 4 regras>
<Global editing rules — 7 regras>
<Move rules — só se houver move>
<Remove rules — só se houver remove>
<Intent rules — só se houver intent>

Task Details:

OP-1 | type: move
  <bloco espacial gigante — ver §4.3>

Change-1 | type: patch
   Target: h1#hero-title "Bem-vindo à ZARK"
   Locator: div:nth-of-type(1) > section:nth-of-type(2) > h1:nth-of-type(1)
   Slide/Page Context: Slide "Hero"
   <notas de elemento complexo, se SVG/canvas/iframe>
   Context code snippet:
   ```html
   <h1 id="hero-title" class="hero__title" style="font-size: 66px;">Bem-vindo à ZARK</h1>
   ```
   Text replaced: "Bem-vindo" with "Olá".
   Final text should be: "Olá à ZARK".
   Style: fontSize changed from "" to "66px".
   Attribute: src should be replaced with "[data URL image]".
   If this prompt does not include an image/video file or asset path, please ask the user for the replacement media before changing this src.

<Final alignment checklist — 5 regras>
```

### 4.1 — Que informação sobre o elemento ele inclui?

| Campo | Fonte | Detalhe |
|---|---|---|
| **Descritor legível** | `dom-utils.ts:4` `describeElement` + `:17` `createElementLocator` | `tag#id.classe "primeiros 80 chars de texto"` |
| **Seletor CSS** | `dom-utils.ts:362` `buildCssPath` | Cadeia `nth-of-type` que **para no primeiro ancestral com id** |
| **Seletor fallback** | `dom-utils.ts:379` `buildNthOfTypePath` | Cadeia `nth-of-type` pura até `html` |
| **Contexto de slide/página** | `dom-utils.ts:317` `getSlideContext` | Sobe até `section/.slide/.page/[data-slide]` e usa `data-slide`/`aria-label`/`id`/primeiro heading |
| **Snippet de HTML** | `unified-prompt.ts:164-193` `getLocalHtmlSnippet` | `outerHTML` do elemento, com UI do ClickDeck removida, data-URLs substituídas por `[data URL hidden]`, **truncado em 8 linhas / 500 chars** |
| **Diff de texto** | `change-summary.ts:213` `summarizeTextChange` | Diff real por prefixo/sufixo comum (`findTextDiff`, `:258`): distingue *added / removed / appended / replaced* e sempre fecha com "Final text should be: …" |
| **Diff de estilo** | `unified-prompt.ts:346-351` | `Style: fontSize changed from "" to "66px".` — **before/after inline**, ambos truncados em 80 chars por `quoteSnippet` (`change-summary.ts:203`) |
| **Diff de atributo** | `unified-prompt.ts:353-367` | `src` com data-URL sanitizada para `[data URL image]` / `[data URL video]` |
| **CSS facts (computed)** | `css-facts.ts:103` `collectCssFacts` | **Só nos blocos de intent/move/remove**, não nos patches diretos |
| **Notas de elemento complexo** | `complex-elements.ts` `getComplexElementPromptNotes` | Aviso quando é SVG/canvas/iframe/fórmula |
| ❌ **XPath** | — | **Não gera XPath.** Só CSS selectors. |
| ❌ **Computed styles completos** | — | Deliberadamente evitado — a regra 4 do prompt até diz "not a full computed-style dump" |

### 4.2 — `ElementLocator` completo (`state/editor-state.ts:3-22`)
Muito mais rico do que o que chega ao prompt (só `descriptor` + `cssPath` são usados lá):
```ts
{ descriptor, tagName, roleHint, textSnippet, imageHint, classHint, idHint,
  cssPath, nthOfTypePath, siblingIndex, parentDescriptor, backgroundImageHint,
  semanticRole, semanticAncestor, previousSiblingDescriptor, nextSiblingDescriptor,
  selectorStability: "high"|"medium"|"low", selectorStabilityReason }
```
`assessSelectorStability` (`dom-utils.ts:119-141`) classifica: tem id → high; classe estável + papel semântico → high; tem `data-`/`aria-` → high; tem texto/papel/classe → medium; cadeia nth-of-type pura → low. `pickStableClassHint` (`:270`) filtra classes que **parecem hash de build** (`looksLikeHash`, `:342`: hex ≥16 chars ou token ≥22 chars) — detalhe esperto.

### 4.3 — "CSS facts" (`css-facts.ts`) — o snapshot curado
`collectCssFacts(element)` classifica o elemento em `text | media | layout | positioned | overlay | unknown` e emite **só propriedades que diferem do default**:
- `base`: tag, display, position, visibility, opacity (≠1), transform (≠none), rect-size
- `text`: font-size (≠16px), font-weight (≠400), line-height (≠normal), letter-spacing, color (≠preto), text-align (≠start/left)
- `media`: object-fit, object-position, aspect-ratio, border-radius, css-size
- `layout`: gap/row-gap/column-gap, padding, margin, align-items, justify-content
- `positioning`: top/right/bottom/left/inset/z-index/transform
- `hints`: class-hint quando o nome bate `/(mask|mosaic|overlay|badge|tooltip|popover|modal|floating|absolute)/`

`intent-prompt.ts:550-566` limita a **8 linhas** e pega só do candidato #1. Esse "só o que diverge do default" é uma técnica de economia de token que vale copiar.

### 4.4 — Bloco espacial de move (`intent-prompt.ts:615-720`) — o mais sofisticado
Emite: `Move note`, contexto de Source A (page mode, anchor + confiança, visual box), conteúdo da região (top 3 candidatos rankeados), CSS facts, "Source A summary" (objeto primário, hint de wrapper compartilhado), "Placement summary", offset de posicionamento em % relativo ao anchor, "Anchor and coordinate model" (compartilham anchor? relativeBox/viewportBox/documentBox), **"Primary axis constraints"** (X e Y resolvidos por cascata: guia ativa de snap → referência vizinha → centro do anchor → offset bruto, cada um com `confidence` e `source` — `resolveAxisConstraint`, `:371-432`), "Relation types", "Secondary references", "Confidence notes", "Target B summary", "Final alignment guide", CSS facts do target.

O **padrão de design mais valioso aqui**: *o prompt informa explicitamente à IA a confiança de cada inferência e de onde ela veio*, e repete várias vezes "prefira layout local sobre coordenadas hard-coded". Isso é diretamente aplicável ao nosso "botão que gera prompt estruturado".

---

## 5. EDIÇÃO DE TEXTO IN-PLACE

**Sim, `contenteditable`.** E de um jeito bem simplista.

Entrada (`controller.ts:668-673`), **automática no primeiro clique**:
```ts
if (target instanceof HTMLElement && canAutoStartTextEditing(target)) {
  editingElement = target;
  originalText = target.textContent ?? "";
  target.setAttribute("contenteditable", "true");
  target.focus();
  placeCaretFromPoint(target, event.clientX, event.clientY);
}
```

`canAutoStartTextEditing` (`dom-utils.ts:143-171`) bloqueia UI própria, elementos complexos, e `img/button/input/textarea/select/svg/canvas/iframe`; aceita qualquer coisa com `textContent.trim().length > 0`.

`placeCaretFromPoint` (`dom-utils.ts:440-495`) é uma utilidade decente: tenta `document.caretRangeFromPoint`, cai pra `caretPositionFromPoint`, valida os limites do offset, e no pior caso coloca o caret no fim. **Vale copiar como está.**

Saída (`controller.ts:407-436` em `stopEditing`):
```ts
editingElement.removeAttribute("contenteditable");
const newText = editingElement.textContent ?? "";
if (newText !== originalText) { /* grava ContentPatch */ }
```

### Sanitização e HTML interno
**Não há sanitização. Nenhuma.** Grep por `sanitiz` → 0 resultados. Não usa DOMPurify, não filtra paste, não intercepta `paste` event, não usa `execCommand`.

O que salva parcialmente é a política de **só ler/escrever `textContent`, nunca `innerHTML`**:
- Captura: `originalText = target.textContent` (`:670`)
- Commit: compara `textContent` (`:412`)
- Replay de undo/redo: `patch.targetElement.textContent = value` (`controller.ts:529`)

**Consequência séria e não documentada:** se o elemento tinha filhos (`<p>Olá <strong>mundo</strong></p>`) e o usuário edita o texto, no commit inicial nada quebra (o browser mantém o DOM), **mas o `before` gravado é só o texto plano** — e no primeiro `undo`, `textContent = before` **destrói todos os filhos**, achatando `<strong>` para texto puro. Perda de markup silenciosa. O código não tem defesa contra isso.

Colar HTML rico do clipboard num `contenteditable` insere tags arbitrárias no DOM — e essas tags **vão parar no snapshot exportado**. Para o nosso caso (arquivo local, usuário único, escrita cirúrgica no fonte) isso é um problema real: precisamos interceptar `paste` e forçar `text/plain`.

**Caso especial SVG** (`controller.ts:862-984`): texto dentro de `<text>`/`<tspan>` SVG **não** usa contenteditable — abre um popover com `<input type="text">` posicionado ao lado, que espelha `input.value → target.textContent` a cada tecla, com Enter=commit / Esc=rollback. Solução pragmática e boa.

---

## 6. TROCA DE IMAGEM

`controller.ts:1177-1246` (`action === "replace-image"`). Fluxo:
1. Só funciona se `selectedElement instanceof HTMLImageElement`.
2. Cria um `<input type="file" accept="image/*">` invisível, marcado com `data-clickdeck="true"`, appenda no body e dispara `.click()`.
3. No `change`: `FileReader.readAsDataURL(file)` (`:1239`).
4. `img.src = result` — **o data URL base64 inteiro vai direto pro atributo `src`** (`:1214`).
5. Grava um `AttributePatch` com `before: img.src` e `after: result` (o base64 completo).

**Resposta: Data URL base64 inline. Não faz upload, não referencia arquivo, não copia nada pro disco.**

Consequências que nos importam:
- O `AttributePatch` carrega o base64 inteiro. E ele é **persistido no `chrome.storage.local`** (`controller.ts:305`) — um JPEG de 2MB vira ~2.7MB de string em storage. Nenhum limite de tamanho é checado.
- No prompt de IA, o base64 é sanitizado para `[data URL image]` (`change-summary.ts:281-292`) e o prompt **pede explicitamente à IA que solicite o arquivo ao usuário** (`unified-prompt.ts:362-365`) — reconhecimento honesto de que o data URL não é útil pro coding AI.
- Vídeo é idêntico (`controller.ts:1248-1328`), com o detalhe de mirar no `<source>` filho quando o `<video>` não tem `src` próprio, e chamar `video.load()`.

**Para o nosso projeto:** esse é justamente o caminho que NÃO queremos. Rodando num servidor local com acesso à pasta, o certo é gravar o arquivo em `assets/` e escrever um caminho relativo no `src`. O padrão do `<input type=file>` oculto + FileReader é reaproveitável, mas o destino muda completamente.

---

## 7. EXPORT — e por que ele NÃO consegue voltar pro arquivo fonte

**Arquivo/função: `src/export/html.ts:41` `exportHtmlSnapshot(logger)`.** 84 linhas, o mais simples do repo:

```ts
const clone = document.documentElement.cloneNode(true) as HTMLElement;   // :43
syncInlineStyles(document.documentElement, clone);                        // :44
clone.querySelectorAll("[data-clickdeck='true'], #clickdeck-style, .clickdeck-panel, .clickdeck-outline")
     .forEach(el => el.remove());                                         // :47-48
ensureBaseTag(clone);                                                     // :57 injeta <base href> + <meta charset>
const fullHtml = `${doctype}${comment}${clone.outerHTML}`;                // :66
new Blob([fullHtml], {type:"text/html;charset=utf-8"}) → URL.createObjectURL → <a download>.click()
```

`syncInlineStyles` (`:24-39`) é uma salvaguarda curiosa: percorre origem e clone **em paralelo por índice** e recopia o atributo `style` — porque `cloneNode` nem sempre preserva mudanças programáticas em `.style`. Frágil (depende dos arrays terem exatamente a mesma ordem), mas funciona na prática.

O próprio arquivo se autodenuncia, `html.ts:65`:
> `"<!-- Exported by ClickDeck Snapshot. Modifications applied to DOM are preserved. Original source files are not rewritten. -->"`

### Por que ele NÃO consegue voltar pro fonte — 4 razões estruturais

1. **É snapshot do DOM renderizado, não do fonte.** O que sai é o resultado do parser + de todo JS que rodou. Comentários, formatação, indentação, ordem de atributos, tudo já foi normalizado pelo browser. Não existe mapeamento DOM→offset de byte no arquivo original.
2. **As edições viraram inline style.** Uma mudança que conceitualmente pertence a `.hero h1 { font-size: … }` está gravada como `<h1 style="font-size:66px">`. Sem CSSOM e sem noção de "qual regra produziu esse valor", **é impossível saber onde no `<style>` a mudança deveria ir**.
3. **É extensão, sem acesso a filesystem.** Não pede `downloads` nem File System Access API. O único canal de saída é um Blob → download na pasta de Downloads. Não sabe nem o caminho do arquivo original.
4. **É Non-Goal declarado.** O README lista literalmente: *"No source-code write-back."* Toda a arquitetura foi desenhada em torno disso — daí o investimento pesado no gerador de prompt (a IA faz o write-back) em vez de num serializador.

**Isso é exatamente a fronteira onde nosso projeto começa.** Um servidor local que serve o `index.html`, injeta o editor e recebe os patches de volta pode fazer o que ClickDeck estruturalmente não pode: parsear o `<style>` original, achar a regra `.hero h1`, achar (ou criar) o `@media` do breakpoint atual, e reescrever cirurgicamente.

Outros exports (contexto): `long-image.ts` e `image-pdf.ts` fazem scroll programático + `chrome.tabs.captureVisibleTab` viewport a viewport, costurando num `<canvas>` — 100% acoplado a `chrome.*` e irrelevante pra nós.

---

## 8. DEPENDÊNCIAS

### Runtime: **NENHUMA. `"dependencies"` não existe no `package.json`.**

Isso é um ponto forte real: DOM API pura. Nada de React, nada de html2canvas, nada de jsPDF (o PDF é montado à mão em `image-pdf.ts`), nada de DOMPurify (daí a falta de sanitização).

### devDependencies (7)
`vite ^7.2.4`, `typescript ^5.9.3`, `vitest ^4.0.13`, `jsdom ^29.1.1`, `@playwright/test ^1.60.0`, `@types/chrome ^0.0.326`, `@types/node ^25.9.1`.

### Acoplamento a `chrome.*` — inventário completo e exato

| Arquivo | Linhas | API | Impacto pra nós (script injetado por servidor local) |
|---|---|---|---|
| `background/service-worker.ts` | 46, 50, 57-65, 68, 101, 107, 112-113 | `chrome.action`, `chrome.tabs`, `chrome.scripting`, `chrome.runtime`, `chrome.windows` | **Descartar o arquivo inteiro.** É todo o ciclo de vida da extensão. |
| `content/controller.ts` | 287, 305-306, 316, 320-321, 331, 335-336 | `chrome.storage.local` (get/set/remove) + `chrome.runtime.lastError` | **3 funções isoladas** (`persistPatches`, `clearPersistedPatches`, `tryRestorePersistedPatches`) — trocar por `localStorage` ou `fetch` pro servidor. Todas já têm guard `typeof chrome === "undefined"`. |
| `content/i18n.ts` | 503 | `chrome.i18n.getUILanguage()` | Trivial: `navigator.language`. Já tem fallback. |
| `content/panel.ts` | 89-90 | `chrome.runtime.getURL()` (2 logos) | Trivial: já tem fallback de path relativo no ternário. |
| `content/main.ts` | 10 | `chrome.runtime.onMessage` | Trocar por chamada direta / WebSocket. 22 linhas. |
| `export/utils.ts` | 161 | `chrome.runtime.sendMessage("CAPTURE_VISIBLE_TAB")` | Só para export de imagem/PDF. **Ignorar** — não precisamos. |

**Veredito:** **28 linhas** de acoplamento real, todas em 6 pontos bem localizados e a maioria já com guard defensivo. Os arquivos que mais nos interessam — `selection.ts`, `overlay.ts`, `style-actions.ts`, `dom-utils.ts`, `css-facts.ts`, `visual-units.ts`, `intent-ghost.ts`, `change-summary.ts`, `unified-prompt.ts`, `intent-prompt.ts` — têm **zero `chrome.*`**. São copiáveis literalmente.

---

## 9. VEREDITO DE REAPROVEITAMENTO

| Módulo / arquivo | O que faz | Veredito | Por quê |
|---|---|---|---|
| `export/unified-prompt.ts` (380L) + `export/intent-prompt.ts` (831L) | Monta o prompt estruturado de edição pra IA | 🔥 **ROUBAR** | **A jóia da coroa.** TodoList com ids rastreáveis, regras globais, hints de localização, detalhes por mudança, checklist final, e o padrão "declare a confiança e a origem de cada inferência". Reescrever isso do zero custaria dias de iteração. Adaptar: trocar seletores CSS-path por seletores semânticos do nosso HTML, e adicionar o breakpoint/`@media` atual no contexto. |
| `export/change-summary.ts` (293L) | Agrupa patches por elemento, esmaga mudanças redundantes, faz diff de texto por prefixo/sufixo | 🔥 **ROUBAR** | `groupPromptChanges` (`:36`) já resolve "usuário clicou A+ 8 vezes" → uma linha `before→after`. `findTextDiff` (`:258`) é um diff minúsculo e correto. `quoteSnippet` trunca em 80 chars. ~200 linhas puras, sem dependência, com 380 linhas de teste. |
| `content/css-facts.ts` (173L) | Snapshot compacto de computed style, só o que diverge do default | 🔥 **ROUBAR** | Resolve o problema de "quanto contexto de estilo mandar pra IA sem explodir tokens". A lista curada de defaults ignorados (`16px`, `400`, `normal`, `rgb(0,0,0)`, `start`) é trabalho braçal já feito. Adicionar variáveis CSS resolvidas (`--lava`) pro nosso caso. |
| `content/intent-ghost.ts` → `computeActiveGuides` + `snapRectToGuides` (`:60-142`) | Snap de um retângulo às bordas/centros dos outros elementos, com threshold de 8px e filtro de relevância local | 🔥 **ROUBAR** | Exatamente o "arrastar-com-snap-ao-layout" do nosso escopo. **~80 linhas puras**, testáveis, sem DOM. O `isGuideLocallyRelevant` (`:51`) — só snapa em guias ortogonalmente próximas — é o detalhe que separa snap útil de snap irritante. Cobertura em `intent-ghost.test.ts` (219L). |
| `content/dom-utils.ts` → `createElementLocator` + `assessSelectorStability` + `pickStableClassHint` (`:17-141`, `:270-297`, `:342-347`) | Descritor multi-sinal do elemento com nota de confiabilidade | 🔥 **ROUBAR** | 16 campos de identificação, incluindo detecção de classe-hash de build e ancestral semântico. Precisamos de algo assim para o prompt E para re-localizar o elemento no HTML fonte. Nosso caso (classes semânticas `.hero h1`) permite gerar seletores melhores, mas a **estrutura** e a **noção de `selectorStability`** valem cópia direta. |
| `content/selection.ts` (192L) | Decide qual elemento sob o cursor é selecionável | ✅ **ROUBAR** | Puro, testado (317L de teste), sem `chrome.*`. `isLargeContainer` (>40% do viewport → desce pro filho) e `isExplicitContentTarget` (só tags de conteúdo ou texto direto) são heurísticas que a gente descobriria na dor. Tab/Shift+Tab para navegar a árvore é ergonomia grátis. |
| `content/overlay.ts` → `createOverlay`/`updateOutline` (`:10-46`) | Outline flutuante que segue o `getBoundingClientRect()` | ✅ **ROUBAR** (as 46 linhas, não as 654 de CSS) | 36 linhas de lógica óbvia mas certeira: root `fixed/inset:0/pointer-events:none/z-index:max` + um div de outline. Copiar o **padrão**, escrever o CSS próprio. Trocar o `setInterval(200ms)` por `ResizeObserver`. |
| `dom-utils.ts` → `placeCaretFromPoint` (`:440-495`) | Coloca o caret onde o usuário clicou, com fallbacks | ✅ **ROUBAR** | 55 linhas de tratamento de API cross-browser (`caretRangeFromPoint` vs `caretPositionFromPoint`) + validação de bounds + fallback pro fim. Chato de acertar, trivial de copiar. |
| `state/editor-state.ts` (269L) | Tipos de patch (style/content/attribute) + serialização + hidratação | 📚 **ESTUDAR** | O **formato** `{kind, targetLocator, property, before, after, createdAt}` é o modelo certo e vale espelhar. Mas nosso patch precisa de campos que aqui não existem: `mediaQuery`, `cssRuleSelector`, `sourceFile`, `sourceOffset`. Reimplementar com o formato como referência. |
| `content/visual-units.ts` (256L) + `region-context.ts` (395L) | Varre o DOM em "unidades visuais" com rect; calcula vizinhos direcionais e candidatos rankeados | 📚 **ESTUDAR** | Muito bem feito (inclusive `Range.getClientRects()` por linha de texto, `:145-163`), e `findNearbyReferences` (`region-context.ts:109`) é ótima matéria-prima pro prompt. **Mas 650 linhas** que só fazem sentido no modelo "desenhar região" do ClickDeck. Nós selecionamos elementos, não retângulos. Extrair só `calculateOverlap`/`isCenterInBox`/`RectLike` e a ideia de "referências vizinhas com distância e direção". |
| `content/controller.ts` (1764L) | Orquestra tudo | 📚 **ESTUDAR** | Deus-objeto de 1764 linhas com closures aninhadas de 5 níveis (o handler de `add-intent`, `:1361-1636`, tem ~270 linhas num único callback). **Não forkar.** Mas ler `handleClick` (`:595-681`), `stopEditing` (`:375-436`), `handleStyleAction` (`:758-799`) e `popPatchGroup` (`:472-505`, agrupamento de undo por `batchId`/timestamp) — são os fluxos certos, mal empacotados. |
| `content/complex-elements.ts` (285L) | Trata SVG/canvas/iframe/fórmula como blocos opacos | 📚 **ESTUDAR** | A **ideia** ("alguns elementos você não edita em profundidade, você avisa a IA") é boa e barata de reimplementar. O código específico (KaTeX/MathJax) não nos serve. |
| `state/history.ts` (13L) | Duas pilhas undo/redo | 📚 **ESTUDAR** | Trivial demais pra "roubar", mas o padrão `undoStack`/`redoStack` + `getEffectivePatches()` (`controller.ts:279-284`, "os patches efetivos são exatamente a undo stack") é uma sacada limpa que resolve "não mandar pra IA o que foi desfeito". |
| `content/style-actions.ts` (530L) | Aplica as mudanças de estilo | ⛔ **IGNORAR** | **Escreve inline style — é exatamente o que não podemos fazer.** Toda a estrutura (`property: keyof CSSStyleDeclaration`) é incompatível com escrever numa regra CSS dentro de um `@media`. Além disso tem bug de regex nas linhas 453/461. Aproveitar no máximo os *valores* dos steps (±2px font, ±100 weight, ±0.1 line-height, clamps). |
| `content/panel.ts` (721L) | UI do painel | ⛔ **IGNORAR** | Uma `innerHTML` de ~200 linhas com template strings, estilo visual próprio (paleta bege/marrom), i18n EN/ZH acoplado. Nosso painel tem controles que este não tem (blur, opacidade, duplicar, esconder, breakpoint) e identidade visual própria. Zero valor de reuso. |
| `content/overlay.ts` (CSS, `:48-700`) | 650 linhas de CSS em template string | ⛔ **IGNORAR** | Estilo da UI deles. |
| `export/html.ts` (84L) | Snapshot HTML do DOM | ⛔ **IGNORAR** | É o **anti-padrão** do nosso projeto: serializa o DOM renderizado com inline styles, sem relação com o fonte. Ler as 84 linhas como cautionary tale, não copiar. |
| `export/long-image.ts`, `image-pdf.ts`, `simple-image-pdf.ts` (~740L) | Captura viewport a viewport e costura em canvas/PDF | ⛔ **IGNORAR** | Depende de `chrome.tabs.captureVisibleTab`. Fora do escopo. |
| `content/presentation-mode.ts` + `presentation-diagnostics.ts` (889L) | Modo apresentação fullscreen | ⛔ **IGNORAR** | Feature não relacionada. |
| `export/ask-gemini.ts` (181L) | 3 prompts estáticos de "review de página" | ⛔ **IGNORAR** (mas dar uma olhada) | São constantes de texto, não código. Vale um skim: a rubrica "dificuldade baixa/média/alta + recomendação ★☆☆☆☆ + por quê" é um formato interessante pra fila de pedidos. |
| `content/i18n.ts` (510L) | Labels EN/ZH | ⛔ **IGNORAR** | Nosso projeto é PT-BR monolíngue. |
| `background/service-worker.ts` (123L) | Ciclo de vida da extensão | ⛔ **IGNORAR** | Não somos extensão. |

### Contagem final
- **ROUBAR:** ~1.900 linhas úteis, concentradas em 8 arquivos, **todas sem `chrome.*`** — os 2 geradores de prompt, o change-summary, o css-facts, o snap-to-guides, o element-locator, o selection e o outline.
- **ESTUDAR:** ~3.000 linhas — ler os fluxos, reimplementar adaptado.
- **IGNORAR:** ~4.000 linhas — extensão, exports de imagem, painel, apresentação, i18n, e crucialmente `style-actions.ts`.

---

## 10. QUALIDADE DO CÓDIGO

### Testes: **bons e substanciais**
- **27 arquivos `.test.ts`, ~267 casos** (vitest + jsdom), co-localizados com o fonte.
- Cobertura desproporcionalmente concentrada onde importa: `intent-prompt.test.ts` (590L), `panel.test.ts` (380L), `change-summary.test.ts` (380L), `selection.test.ts` (317L), `unified-prompt.test.ts` (286L), `region-context.test.ts` (278L).
- E2E real com Playwright (`tests/e2e/clickdeck-extension.spec.ts`) que carrega a extensão empacotada no Edge com `launchPersistentContext`, sobe um servidor HTTP local e testa contra páginas de demo. Inclui até uma lista de portas inseguras do Chrome — cuidado de quem já se queimou.
- Buraco: `style-actions.test.ts` (252L) não cobre o caminho de porcentagem, escondendo o bug das linhas 453/461.

### TypeScript: **estrito de verdade** (`tsconfig.json`)
`strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`, `isolatedModules`, target ES2022, `moduleResolution: "Bundler"`. Script `typecheck` separado. Tipos bem modelados: uniões literais (`StyleAction`, `StyleProperty`, `PanelAction`), discriminated unions (`EditorPatch` por `kind`), result types (`PromptBuildResult` como `{ok:true,...} | {ok:false,...}`).

**Fura o próprio contrato em 1 lugar feio:** `intent-prompt.ts:596, 619, 725` lêem `(input as any).__promptLanguage`, e `unified-prompt.ts:310, 313, 316` **escrevem essa propriedade fantasma no objeto de entrada** para passar o idioma. É passagem de parâmetro via mutação de objeto alheio, driblando o type system. Se for forkar o gerador de prompt, **corrigir isso primeiro** (adicionar `language` ao tipo `IntentPromptInput`).

### Legibilidade: **boa nos módulos pequenos, ruim no controller**
- ✅ **Excelente** em `selection.ts`, `css-facts.ts`, `visual-units.ts`, `change-summary.ts`, `intent-ghost.ts`: funções puras, nomes descritivos, early returns, comentários que explicam *por quê* (ex.: `selection.ts:37-39` "Deterministic + easy-to-test rule", `controller.ts:280-282` explicando por que patches desfeitos não vão pro prompt).
- ❌ **Ruim** em `controller.ts`: 1764 linhas numa única closure `createController`, com ~20 variáveis mutáveis no escopo (`hoveredElement`, `selectedElement`, `overlay`, `panel`, `intentDrafts`, `moveTargetBox`, `editingElement`, `svgInlineEditor`…). O handler de `add-intent` (`:1361-1636`) é um callback de 270 linhas com 8 callbacks aninhados. Duplicação notória: `replace-image` (`:1177-1246`) e `replace-video` (`:1248-1328`) são ~70 linhas quase idênticas; `handleClick` (`:649-657`) e `selectElement` (`:695-707`) repetem o mesmo bloco de sincronização de painel.
- ⚠️ `panel.ts` monta a UI inteira via uma `innerHTML` gigante — funciona, mas é ilegível e não é type-safe.
- ⚠️ `overlay.ts` tem 654 das suas 700 linhas em uma única template string de CSS.

### Sinais de projeto saudável
Zero deps de runtime, MIT, changelogs de release versionados (`RELEASE_1.3.3.md`, `RELEASE_1.3.4.md`), README que declara honestamente Status=MVP, Non-Goals e Known Limitations, logger de diagnóstico com ring buffer, e um script de empacotamento (`scripts/package-release.mjs`).

### Veredito final: **forkar pedaços cirurgicamente, nunca a arquitetura**
Os módulos que marcamos ROUBAR são todos arquivos pequenos, puros, testados e sem `chrome.*` — copiar e adaptar é seguro e economiza dias. O `controller.ts` deve ser lido como documentação de fluxo e **reimplementado** com separação de responsabilidades (nosso escopo é maior: breakpoints, duplicar/deletar/esconder, blur/opacidade, fila de pedidos). E `style-actions.ts` + `html.ts` devem ser tratados como **contra-exemplo explícito**: eles definem exatamente o teto que nosso projeto existe para ultrapassar.

### Nota de arquitetura para o nosso projeto
A lição mais cara de ClickDeck: **a decisão de escrever inline style no minuto 1 fechou permanentemente a porta pro write-back no fonte.** Toda a complexidade posterior — os 1.200 linhas de gerador de prompt, os "CSS facts", os "confidence notes", as caixas Source A/Target B — existe para *compensar* essa decisão inicial, terceirizando o write-back para uma IA. Nosso modelo (patch = `{seletorDaRegra, propriedade, valor, mediaQuery, breakpointDetectado}` aplicado tanto no CSSOM ao vivo quanto no arquivo fonte) precisa estar de pé **antes** do primeiro botão de estilo existir.
