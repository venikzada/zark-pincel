# Dossiê VisBug (GoogleChromeLabs/ProjectVisBug)

**Repo analisado:** `/Users/renankennedy/Projetos/Renanzk/zark-visual-editor/research/ProjectVisBug`
**Commit local:** `382ecff` — 2024-11-15 (clone **shallow**, 1 commit só)
**Licença:** Apache-2.0 · © Adam Argyle · org GoogleChromeLabs
**Versão no package.json:** 0.4.9

---

## 1. ONDE FICA O CÓDIGO

O repo tem 150MB mas **61MB são `assets/` (gifs + .sketch)** e o resto é `node_modules`/`app/tuts`. O código real é **~8.700 linhas** em `app/`.

```
app/                      ← TODO o código do produto (7.2M, mas 7M são tuts/*.gif e assets/)
  index.js                ← 12 linhas. NÃO é o entrypoint do produto, é o script da landing page
  features/               ← AS FERRAMENTAS (17 arquivos + testes)
  components/             ← Web Components: toolbar, overlays de seleção, tooltips
    vis-bug/              ← o <vis-bug> (toolbar flutuante) + model.js (mapa de hotkeys)
    selection/            ← TODOS os overlays (hover, handles, label, distance, boxmodel...)
    metatip/              ← tooltips de inspeção e a11y
    hotkey-map/           ← o "trainer" (shift+/) que desenha um teclado na tela
  utilities/              ← helpers puros (styles, common, strings, colors, cross-browser)
  plugins/                ← slash-commands (/zindex, /wireframe, /remove-css...) — 22 arquivos, metade comentada
  demo/, assets/, tuts/   ← só a landing page em visbug.web.app
extension/                ← wrapper MV3 (92K). 5 arquivos JS, ~200 linhas TOTAL.
VisBug/                   ← wrapper Xcode/Swift pra Safari Web Extension
assets/                   ← 61MB de gifs e um .sketch. Lixo pra nós.
tests/                    ← 1 helper de puppeteer
```

**Entrypoint real do bundle:** `rollup.config.mjs:26` → `input: 'app/index.js'` → que importa `app/components/vis-bug/vis-bug.element.js`. Esse arquivo é o orquestrador de tudo.

### `app/features/` — as ferramentas, uma a uma

| Arquivo | Linhas | O que faz |
|---|---|---|
| `selectable.js` | 806 | **O motor.** Seleção, multi-seleção (shift+click), hover, copy/paste de nós e de estilos, duplicar (cmd+D), deletar, agrupar (cmd+G), travessia por teclado (tab/enter), expandir seleção por seletor. Cria e destrói todos os overlays. |
| `move.js` | 320 | Reordena o elemento **no DOM** (não move em pixels): setas re-inserem entre irmãos, sobem/descem na árvore. Também implementa drag-n-drop nativo HTML5 com "grips" nos irmãos. |
| `metatip.js` | 289 | Tooltip de inspeção: mostra os estilos "significativos" computados do elemento sob o mouse, com swatch de cor, resolve a primeira fonte usável da family, permite "pinar" (click). |
| `imageswap.js` | 278 | Troca de imagem por drag-and-drop de arquivo (FileReader → dataURL) ou drag de outra img da página. Trata `<img src/srcset>`, `<picture><source media>` e `background-image`. Tem preview e undo do preview. |
| `accessibility.js` | 297 | Tooltip de a11y: atributos ARIA + contraste WCAG2.1, **APCA** e L*, com ícones pass/fail. Usa `colorjs.io`. |
| `position.js` | 242 | Posicionamento absoluto/relativo: setas mexem `top`/`left`; exporta `draggable()`, o helper genérico de arrastar (usado também pela própria toolbar). Trata SVG via `transform: translate()`. |
| `flex.js` | 212 | Alinhamento flexbox: força `display:flex` e cicla `justify-content`, `align-items`, `align-content`, `flex-direction`, `flex-wrap` por setas. |
| `font.js` | 190 | Tipografia: size (▲▼), align (◀▶), leading (shift+▲▼), letter-spacing (shift+◀▶), weight (cmd+▲▼), bold/italic. |
| `color.js` | 184 | Os 3 color pickers da toolbar (texto / fundo / borda). Detecta quais cores são "significativas" no elemento selecionado e auto-ativa o picker certo. |
| `hueshift.js` | 163 | Nudge de HSL: saturação (◀▶), brilho (▲▼), matiz (cmd+▲▼), opacidade (cmd+◀▶) sobre a cor ativa. |
| `measurements.js` | 163 | **Cálculo geométrico das distâncias** entre elemento âncora e alvo (8 casos: fora, sobreposto, dentro). Só matemática de `getBoundingClientRect`. |
| `padding.js` | 124 | Padding por setas + o visual hachurado do box-model. |
| `margin.js` | 120 | Margin por setas + o visual hachurado do box-model. |
| `boxshadow.js` | 114 | X/Y (setas), blur (alt+▲▼), spread (alt+◀▶), opacidade (cmd+◀▶), inset. |
| `search.js` | 116 | Campo de busca que seleciona por seletor CSS (com aliases `images`/`text`/`links`) e roteia slash-commands pro PluginRegistry. Fura shadow DOM via `query-selector-shadow-dom`. |
| `guides.js` | 107 | Linhas-guia infinitas no hover + orquestra as measurements "grudadas". |
| `text.js` | 37 | Edição de texto: liga `contenteditable` + `spellcheck` no selecionado, blur remove. |
| `screenshot.js` | 4 | **Stub vazio.** Não faz nada. |

---

## 2. MODELO DE INTERAÇÃO — o sistema de ferramentas

**Vale copiar? SIM. É o melhor padrão do repo depois do overlay.** Simples, sem framework, sem estado global.

### O mapa declarativo
`app/components/vis-bug/model.js:4-321` — um objeto onde a **chave é a hotkey**:

```js
export const VisBugModel = {
  g: { tool: 'guides',   icon, label, description, instruction },
  i: { tool: 'inspector', ... },
  m: { tool: 'margin',   ... },
  p: { tool: 'padding',  ... },
  e: { tool: 'text',     ... },
  // l=position, x=accessibility, a=align, v=move, h=hueshift, d=boxshadow, f=font, s=search
}
```

O `instruction` de cada tool é o HTML do tooltip de treino — ou seja, **a documentação da UX mora junto da definição da tool**. Bom padrão.

### O despachante de teclado
Dois níveis, ambos via **`hotkeys-js`**:

1. **Troca de ferramenta** — `vis-bug.element.js:115-122`:
```js
Object.entries(this.toolbar_model).forEach(([key, value]) =>
  hotkeys(key, e => {
    e.preventDefault()
    this.toolSelected($(`[data-tool="${value.tool}"]`, this.$shadow)[0])
  }))
```
Cada letra do modelo vira um binding global. Também `cmd+/` e `cmd+.` (linha 124) escondem/mostram a toolbar.

2. **Ações dentro da ferramenta** — cada feature registra os *seus* binds no seu próprio arquivo. Padrão repetido em todas: `margin.js:4-11`, `padding.js:4-11`, `font.js:4-11`, `flex.js:4-11`, `boxshadow.js:4-11`, `hueshift.js:7-14`, `position.js:5-12`:
```js
const key_events = 'up,down,left,right'.split(',')
  .reduce((events, event) => `${events},${event},alt+${event},shift+${event},shift+alt+${event}`, '')
  .substring(1)
const command_events = `${metaKey}+up,${metaKey}+shift+up,${metaKey}+down,${metaKey}+shift+down`
```
E dentro do handler decodifica os modificadores por string: `direction.split('+').includes('shift')` → amount 10; `.includes('alt')` → negativo.

3. **Ações globais de seleção** — `selectable.js:47-57`: esc, cmd+D (duplicar), delete, alt+delete (limpar estilos), cmd+E (expandir seleção), cmd+G (agrupar), tab/enter (travessia), cmd+alt+C/V (copiar/colar estilos).

### Ativação / desativação — **o padrão que vale roubar**
Toda feature é uma **factory que devolve a própria função de teardown**:

```js
export function Margin(visbug) {
  hotkeys(key_events, handler)
  visbug.onSelectedUpdate(paintBackgrounds)
  return () => {                          // ← o teardown
    hotkeys.unbind(key_events)
    visbug.removeSelectedCallback(paintBackgrounds)
    removeBackgrounds(visbug.selection())
  }
}
```

E o orquestrador guarda essa closure numa única variável (`vis-bug.element.js:145-159`):
```js
toolSelected(el) {
  if (this.active_tool && this.active_tool.dataset.tool === el.dataset.tool) return
  if (this.active_tool) {
    this.active_tool.attr('data-active', null)
    this.deactivate_feature()          // ← chama o teardown da anterior
  }
  el.attr('data-active', true)
  this.active_tool = el
  this[el.dataset.tool]()              // ← método homônimo reatribui this.deactivate_feature
}
```

Os métodos em `vis-bug.element.js:208-272` são one-liners: `margin() { this.deactivate_feature = Margin(this.selectorEngine) }`.

**Bônus: o "trainer".** `shift+/` abre `hotkey-map/base.element.js` que desenha um teclado ASCII-art na tela destacando as teclas ativas da ferramenta atual e escrevendo em linguagem natural o que o combo faria ("Subtract margin from the left side by 10"). É UX de altíssimo nível e barata de reimplementar.

**Veredito:** copiar (a) o mapa declarativo hotkey→tool com a instrução embutida, (b) o contrato "feature = factory que retorna teardown", (c) `onSelectedUpdate/removeSelectedCallback` como pub-sub da seleção. Trocar `hotkeys-js` por um dispatcher próprio de ~60 linhas (a lib é ok mas tem bug conhecido — veja os `hotkeys.unbind('up,down,left,right') // bug in lib?` em `margin.js:31`, `padding.js:31`, `font.js:58`, `flex.js:51`).

---

## 3. HOVER E SELEÇÃO — como desenha sem sujar a página

### Arquitetura: sem container. Custom elements soltos no `<body>`.
Não existe um `<div id="visbug-overlay-root">`. Cada overlay é um **custom element de primeiro nível** anexado direto ao `document.body`:

- `visbug-hover` — `components/selection/hover.element.js` (retângulo roxo de hover)
- `visbug-handles` — `handles.element.js` (retângulo rosa de seleção + 8 alças de resize)
- `visbug-handle` — `handle.element.js` (uma alça, com o resize real)
- `visbug-label` — `label.element.js` (a pílula `div.classe#id`)
- `visbug-distance` — `distance.element.js` (a régua de medição)
- `visbug-boxmodel` — `box-model.element.js` (hachura de margin/padding)
- `visbug-gridlines` — `gridlines.element.js` (guias infinitas)
- `visbug-corners`, `visbug-grip`, `visbug-metatip`, `visbug-ally`, `hotkey-map`

Criados em `selectable.js:603-704` (`createLabel`, `createHandle`, `createHover`, `createCorners`).

### Isolamento: Shadow DOM **closed** + `adoptedStyleSheets`
Todos fazem, no construtor:
```js
this.$shadow = this.attachShadow({mode: 'closed'})
```
E no `connectedCallback`:
```js
this.$shadow.adoptedStyleSheets = [HandlesStyles]
```

As stylesheets são **constructible stylesheets** compiladas uma vez em `components/styles.store.js:28-46` (`new CSSStyleSheet().replaceSync(css)`), com `construct-style-sheets-polyfill`. Resultado: **zero CSS vaza pra página, zero CSS da página vaza pro overlay**, e o custo é uma folha compartilhada por N instâncias. É o modelo certo.

### Posicionamento: custom properties inline no host
O elemento não recebe `style="top:..."` direto; recebe **variáveis**, e o CSS do shadow consome (`handles.element.js:66-70`):
```js
this.style.setProperty('--top',  `${top + (isFixed ? 0 : window.scrollY)}px`)
this.style.setProperty('--left', `${left}px`)
this.style.setProperty('--position', isFixed ? 'fixed' : 'absolute')
this.style.setProperty('--width',  `${width}px`)
this.style.setProperty('--height', `${height}px`)
```
`handles.element.css:3-17`:
```css
:host {
  position: var(--position, 'absolute');
  inset: var(--top) auto auto var(--left);
  pointer-events: none;
  z-index: var(--layer-3);
  isolation: isolate;
}
```
Detalhe importante: `isFixed()` (`utilities/isFixed.js`) sobe a cadeia de `offsetParent` pra descobrir se o alvo está em `position:fixed` — e aí o overlay também vira fixed e **não soma `scrollY`**. Sem isso os overlays descolam de headers fixos. Detalhe caro de descobrir, barato de copiar.

### Como fura z-index da página: **Popover API → top layer**
Essa é a sacada mais atual do repo. Em vez de brigar por z-index, promove pro *top layer* do browser:
```js
this.setAttribute('popover', 'manual')
this.showPopover && this.showPopover()
```
(`handles.element.js:16-17`, `label.element.js:17-18`, `gridlines.element.js:13-14`, `vis-bug.element.js:87-88`, `distance.element.js:62-65`)

E quando precisa re-promover algo na frente de outra coisa, faz o truque `hidePopover(); showPopover();` — reinsere no topo do top layer (`selectable.js:427-432`, `455-458`, `597-600`).

Como fallback (browsers sem popover) mantém z-index absurdos em `components/_variables.css:31-36`: `--layer-top: 2147483647` até `--layer-5: 2147483642`.

### Como o overlay evita ser alvo dos eventos — 3 camadas de defesa
1. **`pointer-events: none`** no `:host` de todos os overlays (`handles.element.css:10`, `overlay.element.css:9`).
2. **`isOffBounds()`** — `utilities/common.js:81-92`. Toda rotina de hit-test começa checando:
```js
export const isOffBounds = node =>
  node.closest && (
       node.closest('vis-bug')      || node.closest('hotkey-map')
    || node.closest('visbug-metatip')|| node.closest('visbug-ally')
    || node.closest('visbug-label') || node.closest('visbug-handles')
    || node.closest('visbug-corners')|| node.closest('visbug-grip')
    || node.closest('visbug-gridlines'))
```
Usado em `selectable.js:77` (click), `:121` (dblclick), `:393` (hover), `metatip.js:43`, `accessibility.js:40`, `guides.js:35`.
3. **`notList`** — `utilities/strings.js:47`, uma string de `:not()` encadeados, apensada em toda `querySelectorAll` (`search.js:106`, `move.js:102`) pra que nenhuma query da própria ferramenta pegue os overlays.

### O hit-test que fura Shadow DOM — `deepElementFromPoint`
`utilities/common.js:4-21`. **Roubável tal e qual:**
```js
export const deepElementFromPoint = (x, y) => {
  const el = document.elementFromPoint(x, y)
  const crawlShadows = node => {
    if (node.shadowRoot) {
      const potential = node.shadowRoot.elementFromPoint(x, y)
      if (potential == node)         return node
      else if (potential.shadowRoot) return crawlShadows(potential)
      else                           return potential
    }
    else return node
  }
  return crawlShadows(el) || el
}
```

### ⚠️ Onde ELE SUJA o DOM (crítico pro nosso caso, que persiste em arquivo)
O overlay é limpo, mas o **elemento-alvo é marcado com atributos**:
`data-selected`, `data-label-id`, `data-selected-hide`, `data-pseudo-select`, `data-measuring`, `data-outward` (`selectable.js:439-440`, `:468-476`), `data-metatip` (`metatip.js:249`), `data-allytip` (`accessibility.js:278`), `contenteditable` + `spellcheck` (`text.js:26-29`), `draggable` (`move.js:128`), e propriedades expando `lastSrc`/`lastSrcset`/`lastBackgroundImage` (`imageswap.js:227-239`).

**Consequência direta pro nosso projeto:** se a gente adotar essa estratégia, o serializador de save **tem que ter uma allowlist/denylist explícita** de atributos VisBug-like a remover antes de escrever no `index.html`. Ou — melhor — nossa engine usa `WeakMap<Element, state>` em vez de atributos. VisBug usa atributos porque precisa de seletores CSS (`[data-selected]`) na folha injetada; nós não precisamos.

---

## 4. ⭐ APLICAÇÃO DE ESTILO — A RESPOSTA QUE IMPORTA

### Resposta curta: **inline style, sempre. Zero CSSOM. Zero noção de cascata.**

Quando você aperta ▲ pra aumentar margin, o caminho exato é:

**`app/features/margin.js:37-55`** — função `pushElement(els, direction)`:
```js
export function pushElement(els, direction) {
  els
    .map(el => showHideSelected(el))                              // esconde o overlay por 750ms
    .map(el => ({
      el,
      style:    'margin' + getSide(direction),                    // 'up' → 'marginTop'
      current:  parseInt(getStyle(el, 'margin' + getSide(direction)), 10),  // ← LÊ COMPUTADO
      amount:   direction.split('+').includes('shift') ? 10 : 1,
      negative: direction.split('+').includes('alt'),
    }))
    .map(payload => Object.assign(payload, {
      margin: payload.negative ? payload.current - payload.amount
                               : payload.current + payload.amount
    }))
    .forEach(({el, style, margin}) =>
      el.style[style] = `${margin < 0 ? 0 : margin}px`)           // ← ESCREVE INLINE
}
```

E `getStyle` (`utilities/styles.js:3-10`) é só um wrapper de `getComputedStyle`:
```js
export const getStyle = (el, name) => {
  name = name.replace(/([A-Z])/g, '-$1').toLowerCase()
  return document.defaultView.getComputedStyle(el, '').getPropertyValue(name)
}
```

**O padrão é literalmente idêntico em todas as ferramentas de valor:**

| Feature | Arquivo:linha | Escreve |
|---|---|---|
| margin | `margin.js:54` | `el.style['marginTop'] = '13px'` |
| padding | `padding.js:54` | `el.style['paddingLeft'] = '8px'` |
| font-size | `font.js:131` | `el.style['fontSize'] = '18px'` (clamp mín 6px) |
| line-height | `font.js:85` | `el.style['lineHeight'] = '21px'` (se `normal`, chuta `1.14 × fontSize` — ver comentário `// document this choice` na linha 75) |
| letter-spacing | `font.js:111` | `el.style['letterSpacing'] = '0.30px'` (passo .1, clamp -2) |
| font-weight | `font.js:159` | anda num array `[100..900]` |
| text-align | `font.js:189` | cicla `['left','center','right']` |
| position | `position.js:184` | `el.style['top'\|'left'] = '12px'` + força `position:relative` (`:238-242`) |
| drag | `position.js:152-153` | `el.style.left/top` no `mousemove` |
| flexbox | `flex.js:97,119,141,163,187,211` | `justifyContent`, `alignItems`, `alignContent`, `flexDirection`, `flexWrap` — todos forçando `display:flex` antes (`:55-58`) |
| box-shadow | `boxshadow.js:113` | `el.style.boxShadow = value.join(' ')` |
| hue/sat/lum/alpha | `hueshift.js:120` | `el.style[color\|backgroundColor\|borderColor] = hsl(...)` |
| cor (picker) | `color.js:26,33,42` | `el.style.color / backgroundColor / borderColor` |
| resize (alças) | `handle.element.js:78-80` etc. | `el.style.width/height/transform` |
| imagem de fundo | `imageswap.js:168` | `img.style.backgroundImage = url(...)` |

### Prova de que não há CSSOM
Grep exaustivo em `app/` e `extension/`:
```
document.styleSheets  → 0 ocorrências
cssRules              → 0 ocorrências
insertRule            → 0 ocorrências
CSSStyleRule          → 0 ocorrências
attributeStyleMap     → 0 ocorrências (sem CSS Typed OM)
computedStyleMap      → 0 ocorrências
matchMedia            → 1 ocorrência, em imageswap.js:176, e é pra escolher <source media> de <picture>
```

Reforço: `alt+delete` chama `on_clearstyles` (`selectable.js:163-165`), que faz `el.attr('style', null)` — **nuke total do atributo style**. Isso só faz sentido num mundo 100% inline. Confirma o modelo mental.

### Existe ALGUMA noção de cascata? Uma, e é cosmética.
`app/features/metatip.js:184-198`. Ao renderizar a tooltip de inspeção, ele marca quais props foram tocadas localmente — mas com **busca de substring no atributo `style`**:
```js
// check if style is inline style, show indicator
if (el.getAttribute('style') && el.getAttribute('style').includes(style.prop))
  style.value = `<span local-change>${style.value}</span>`
```
Isso responde "essa prop está inline?" — **não** responde "qual regra CSS governa essa prop", nem "de qual folha", nem "dentro de qual `@media`". Não há resolução de cascata, especificidade, origem, ordem de folha ou media query em lugar nenhum do repositório.

### 🔴 O QUE ISSO SIGNIFICA PRA NÓS

**A parte mais difícil do nosso projeto simplesmente não existe no VisBug.** Nada de:
- resolver qual regra da cascata governa a propriedade,
- achar o bloco `@media` correspondente ao viewport atual,
- reescrever cirurgicamente dentro da regra certa no `index.html`.

O VisBug é **efêmero por design** — nem tenta. Precisamos construir essa camada do zero (provavelmente com `document.styleSheets` + `CSSStyleSheet.cssRules` pra descobrir a regra vencedora, `element.matches(rule.selectorText)` + cálculo de especificidade, `CSSMediaRule.conditionText` + `matchMedia` pra achar o bloco, e um AST de CSS/HTML — `postcss` + `parse5` — pra escrever com preservação de formatação).

**O que ainda vale muito ouro no ponto 4:**
1. **A matemática do nudge e as ergonomias** — passo 1 / shift=10 / alt=negativo / cmd=todos os lados; clamps (`margin<0→0`, `fontSize<6→6`, `letterSpacing<-2→-2`); o fallback de `line-height: normal → 1.14×fontSize`. Isso é conhecimento de produto destilado, copiar direto.
2. **`getStyles()` + `desiredPropMap`** — `utilities/styles.js:12-55` + `utilities/design-properties.js:3-38`. Ele mantém um mapa de **valores default por propriedade** e só considera "significativa" a prop cujo computado difere do default:
```js
for (const prop in el.style) {
  const is_desired = desiredPropMap[prop]
  if (is_desired && is_desired != computedStyle[prop])
    vettedStyles.push({ prop, value: computedStyle[prop] })
}
```
   Isso é **exatamente** o filtro que a gente precisa pra decidir *o que vale escrever de volta no arquivo* em vez de despejar 340 propriedades computadas. Muito reaproveitável. (Tem tratamento especial de borda nas linhas 27-48 e ajustes por browser em `design-properties.js:40-53`.)
3. **O anti-padrão a evitar:** `boxshadow.js:63-113` faz `getStyle(el,'boxShadow').split(' ')` e indexa por um `propMap` com offsets mágicos que mudam se a cor é `rgb` ou `rgba` (linha 73). É frágil e quebra com múltiplas sombras. Nós devemos parsear valores com uma gramática de verdade, não com `split(' ')`.

---

## 5. FERRAMENTAS QUE MAIS NOS INTERESSAM

### 5.1 Mover / posicionar (drag)
São **duas coisas diferentes**, e o VisBug acerta ao separar:

**(a) "Move" (`v`) — `app/features/move.js`.** Não move em pixels: **reordena no DOM**. `moveElement(el, direction)` (`:46-78`):
- ◀ → `parentNode.insertBefore(el, el.previousElementSibling)`
- ▶ → insere após o próximo irmão
- ▲ → `popOut()` (`:86-91`): sobe um nível na árvore
- ▼ → desce pra dentro do próximo irmão, ou sai por baixo

Também monta drag-and-drop nativo HTML5 (`dragNDrop` `:93-118`): desenha "grips" hachurados em cada irmão válido, marca `draggable=true`, e no `dragover` faz `swapElements(src, target)` (`utilities/common.js:101-109`) com debounce de 250ms (`:174-179`).

**O que ele escreve:** *nada de CSS.* Muda estrutura do DOM. **Isso é ouro pra nós**, porque reordenar irmãos é a operação mais fácil de persistir cirurgicamente num HTML (mover um nó no AST).

**(b) "Position" (`l`) — `app/features/position.js`.** Esse sim mexe em pixels. `ensurePositionable()` (`:238-242`) **força `position: relative`** e escreve `top`/`left` inline. O drag (`draggable()`, `:46-163`) guarda o `left/top` inicial no `mousedown`, e no `mousemove` faz `el.style.left = state.element.x + e.clientX - state.mouse.x + 'px'`. Também trata SVG via `transform: translate(x,y)` (`:145-150`, `:215-233`).

**Não tem snap. Não tem grid. Não tem alinhamento a irmãos.** O "arrastar-com-snap-ao-layout" que queremos **não existe aqui** — teremos que escrever. O que dá pra reaproveitar é o esqueleto de `draggable()` (setup/teardown, `willChange`, `transition:none` durante o drag, e o truque `travelDistance < 5 → trata como click` na linha 133, que resolve o conflito clique-vs-arraste elegantemente).

**Reaproveitável fora da extensão:** SIM, 100%. Zero dependência de browser API exótica. `move.js` depende de `blingblingjs` (fácil de arrancar) e de `visbug-grip`/`visbug-corners`.

---

### 5.2 Margin / Padding
`app/features/margin.js` e `app/features/padding.js` — arquivos gêmeos (120 e 124 linhas).

- Lógica de valor: `pushElement`/`padElement` (descrito em detalhe no §4).
- "Todos os lados" (`cmd+▲▼`): `pushAllElementSides` (`margin.js:57-66`) faz um truque esperto — **sintetiza uma string de comando falsa** e chama a função de um lado 4 vezes:
```js
if (combo.includes('shift')) spoof = 'shift+' + spoof
if (combo.includes('down'))  spoof = 'alt+' + spoof
'up,down,left,right'.split(',').forEach(side => pushElement(els, spoof + side))
```
- Visual: `createMarginVisual` / `createPaddingVisual` (`margin.js:91-120`, `padding.js:91-124`) montam um `<visbug-boxmodel>` com hachura SVG (`<pattern>` de linhas a 45°/-45°) e réguas numéricas em cada lado. O padding desconta a espessura da borda via `expandBorders()` (`utilities/styles.js:169-201`). Renderiza dentro do **shadow do `visbug-handles`** (`handles.element.js:53-61`, propriedade `backdrop`), então o visual acompanha o elemento automaticamente.

**Reaproveitável:** SIM. `box-model.element.js` (185 linhas) + os dois `createXVisual` são autocontidos e bonitos. É o melhor box-model visual que existe fora do DevTools.

---

### 5.3 Alinhamento (flexbox)
`app/features/flex.js` (212 linhas). Modelo: **ciclador de enum**. Cada eixo tem um `map` (valor→índice) e um `options` (índice→valor), e a seta anda ±1 com clamp:
```js
const h_alignMap     = {normal:0,'flex-start':0,'center':1,'flex-end':2}
const h_alignOptions = ['flex-start','center','flex-end']
```
Setas = `justify-content`/`align-items`; shift+setas = `align-content`/distribuição (`space-around`/`space-between`); cmd+setas = `flex-direction`; cmd+shift = wrap/order.

Detalhe fino: `accountForOtherJustifyContent()` (`:60-67`) — se `justify-content` está num valor de *distribuição* e o usuário pede *alinhamento*, ele normaliza pra `normal` antes de ciclar. Sem isso o ciclo trava. Detalhe de UX que a gente ia descobrir só na dor.

**Problema pro nosso caso:** `ensureFlex()` (`:55-58`) **força `display:flex` inline em todo elemento tocado**. Se persistirmos isso literalmente, vamos poluir o HTML com `display:flex` em coisas que já eram flex por CSS externo. Precisamos checar o computado antes de escrever.

**Reaproveitável:** SIM, a lógica de ciclagem. É pura, sem DOM além de `getStyle` + `el.style`.

---

### 5.4 Edição de texto
`app/features/text.js` — **37 linhas, o arquivo mais simples e o mais copiável.**
```js
export function EditText(elements) {
  elements.map(el => {
    $(el).attr({ contenteditable: true, spellcheck: true })
    el.focus()
    showHideNodeLabel(el, true)
    $(el).on('keydown', stopBubbling)   // impede que as hotkeys da tool comam as teclas
    $(el).on('blur', removeEditability)
  })
  hotkeys('escape,esc', cleanup)
}
```
Dois detalhes que importam:
- `stopBubbling = e => e.key != 'Escape' && e.stopPropagation()` (`:13`) — **sem isso, digitar "m" trocaria a ferramenta pra margin.** Esse é o bug nº1 de qualquer editor com hotkeys de letra única.
- Ativação via **duplo clique** em qualquer lugar da página: `selectable.js:118-123` intercepta `dblclick` e chama `visbug.toolSelected('text')`.
- Ligação com o motor: `vis-bug.element.js:224-228` registra `EditText` como *callback de seleção* em vez de factory — ou seja, ele roda toda vez que a seleção muda.

**Reaproveitável:** SIM, é trivial. Mas pra nós, `contenteditable` cria um problema novo: ao salvar, o Chrome pode ter injetado `<br>`, `<div>` e `&nbsp;` no innerHTML. Vamos precisar sanitizar ou usar `plaintext-only`.

---

### 5.5 Color picker / eyedropper
`app/features/color.js` (184 linhas) + `app/features/hueshift.js` (163 linhas).

**Não há eyedropper.** Nada de `EyeDropper` API, nada de canvas sampling. O que existe:
- 3 `<input type="color">` nativos na toolbar (`vis-bug.element.js:173-186`), com `on('input')` escrevendo `el.style.color / backgroundColor|fill / borderColor|stroke` (`color.js:24-49`).
- **`extractColors()` (`color.js:51-142`) — a parte inteligente.** Lê as 3 cores do elemento e decide quais são "significativas": foreground é significativo se não for preto puro *ou* se o elemento for folha com texto; background se não for transparente; borda se `border-width != 0`. Depois **auto-ativa o picker certo** (`:86-89`): se só tem texto → foreground; se tem fundo → background. Isso é o tipo de heurística que faz a ferramenta parecer que "adivinha" a intenção. Copiar.
- Com >1 elemento selecionado ele desiste e mostra os 3 (`:121-141`, com um honesto `// todo: this is giving up, and can be solved`).
- `preferredNotation()` (`:175-184`) converte entre hex/rgb/hsl via `colorjs.io`, controlado pelo atributo `color-mode` da toolbar.
- `hueshift.js` faz nudge relativo de H/S/L/A via `@ctrl/tinycolor` e **escreve sempre como `hslString`** (`:119-120`). Ou seja, aplicar hueshift converte uma cor hex do autor em `hsl(...)`. Pra nós isso é um problema de fidelidade: teríamos que preservar a notação original do arquivo.

**Reaproveitável:** a heurística de `extractColors` SIM. A UI dos 3 inputs SIM. A conversão de notação SIM (mas usar `colorjs.io` direto). O eyedropper temos que fazer nós (`new EyeDropper().open()` — API já disponível em Chrome).

---

### 5.6 Medição de distância (guides / measurements)
**A joia geométrica do repo.** Dois arquivos:

**`app/features/measurements.js` (163 linhas)** — `createMeasurements({$anchor, $target})`. Recebe dois `getBoundingClientRect` e enumera **8 casos posicionais**, empurrando um modelo `{x, y, d, q, v}` (posição, distância, quadrante, vertical?) por caso:
1. âncora totalmente à esquerda do alvo (`:21-28`)
2. âncora sobrepondo pela direita (`:29-36`)
3/4. os dois espelhados na esquerda (`:39-54`)
5/6. topo (`:57-74`)
7/8. base (`:77-94`)
9. alvo **contido** na âncora horizontalmente → gera 2 medidas (`:97-110`)
10. alvo contido verticalmente → gera 2 medidas (`:113-128`)

É **matemática pura de retângulos, sem nenhuma dependência de DOM além do rect**. Arranca e usa.

**`app/components/selection/distance.element.js` (68 linhas)** — desenha a régua: `<figure><div></div><figcaption>42</figcaption><div></div></figure>` com `--direction: row|column` e `--quadrant` dirigindo o CSS.

**`app/features/guides.js` (107 linhas)** — as linhas infinitas no hover (`visbug-gridlines`, um SVG do tamanho do viewport com 4 linhas nas bordas do elemento) + a lógica de "grudar" medições: clicar num elemento fixa a âncora, aí hover em outro mede (`selectable.js:409-413`); shift+click acumula (`guides.js:66-86` via `takeMeasurementOwnership()`).

**Reaproveitável:** SIM, é o pedaço mais reutilizável e mais difícil de reescrever do repo inteiro. `measurements.js` é copy-paste literal.

---

### 5.7 Accessibility / Inspect
**Inspect (`i`) — `app/features/metatip.js` (289 linhas).** Tooltip que segue o mouse com os estilos significativos. O posicionamento é esperto: `mouse_quadrant()` (`:211-214`) decide se o mouse está na metade norte/oeste da tela e **inverte a tooltip + a seta** via custom props (`:82-104`). Renderiza swatches de cor, gradientes, resolve a primeira fonte realmente usável da `font-family` medindo largura de texto num canvas (`utilities/styles.js:138-167` — truque bacana e cacheado num Map). Click "pina" a tooltip.

**Accessibility (`x`) — `app/features/accessibility.js` (297 linhas).** Mesmo esqueleto, conteúdo diferente: atributos ARIA (`getA11ys`, em `utilities/accessibility.js`) + contraste. O cálculo de contraste (`determineColorContrast`, `:161-237`) é **de primeira linha**: WCAG 2.1 ratio + **APCA** + **L\*** via `colorjs.io`, com thresholds APCA por tamanho de fonte (`:199-204`), e — o detalhe difícil — `getComputedBackgroundColor()` (`utilities/styles.js:70-95`) **sobe a árvore até achar um ancestral com fundo não-transparente**, e se chegar no `<html>` usa a cor do sistema (`Canvas`).

**Reaproveitável:** o motor de contraste (`accessibility.js:161-237` + `styles.js:57-95`) SIM, é excelente e autocontido. O posicionamento por quadrante SIM. O resto (a11y attrs) é secundário pro nosso escopo.

---

## 6. ACOPLAMENTO À EXTENSÃO

### Quantidade de `chrome.*` no código do produto: **ZERO**
Grep de `chrome.` / `browser.` / `runtime.` em `app/`:
```
app/features/search.js:6           import { isFirefox } from '../utilities/cross-browser.js'
app/utilities/design-properties.js:1  import {isFirefox, isSafari} from './cross-browser.js'
```
Ambos falsos positivos (só sniffing de userAgent em `utilities/cross-browser.js:1-4`). **Nenhuma API de extensão é chamada de dentro de `app/`.**

Toda a superfície de extensão são **5 arquivos, ~200 linhas totais**, em `extension/`:
- `extension/visbug.js` (58 linhas) — service worker MV3. Mantém `state.loaded/injected` por tab e faz `platform.scripting.executeScript`/`insertCSS`.
- `extension/toolbar/inject.js` (22 linhas) — injeta o bundle e cria o elemento.
- `extension/toolbar/eject.js` (9) / `restore.js` (13) — animação de saída / recriar.
- `extension/contextmenu/*.js` — menu de contexto pra color-mode (hex/rgb/hsl) e color-scheme (light/dark), que viram `setAttribute` no `<vis-bug>`.
- `extension/manifest.json` — MV3, permissions `activeTab, contextMenus, scripting, storage`.

**O único vazamento da extensão pro produto** é o atributo `tutsBaseURL`, lido em `vis-bug.element.js:49`:
```js
this._tutsBaseURL = this.getAttribute('tutsBaseURL') || 'tuts'
```
Usado só pra montar o `src` dos GIFs de tutorial (`:194`). O default `'tuts'` já funciona sem extensão.

### ✅ Existe caminho standalone? SIM — e está provado dentro do próprio repo.

**A prova mais forte é `app/index.html`** (o site de demo em `visbug.web.app`), que roda o VisBug **inteiro, sem extensão nenhuma**:
```html
<!-- app/index.html:39 -->
<vis-bug></vis-bug>
...
<!-- app/index.html:756 -->
<script src="bundle.js" type="module" defer></script>
```

E `extension/toolbar/inject.js:5-15` faz exatamente a mesma coisa, só que resolvendo a URL via `runtime.getURL`:
```js
const script = document.createElement('script')
script.type = 'module'
script.src = platform.runtime.getURL('toolbar/bundle.min.js')
document.body.appendChild(script)

const visbug = document.createElement('vis-bug')
visbug.setAttribute('tutsBaseURL', ...)
document.body.prepend(visbug)
```

**Receita exata pra rodar standalone (validada contra o build script):**
```bash
npm i
npm run bundle:prod        # rollup -c --environment build:prod  →  app/bundle.min.js (ES module, terser)
```
Depois, em qualquer página:
```html
<script type="module" src="/bundle.min.js"></script>
<vis-bug tutsBaseURL="/tuts"></vis-bug>
```
Só isso. `format: 'es'` em `rollup.config.mjs:29`, sem externals, tudo bundlado.

### ⚠️ Três armadilhas de pesquisa que eu já desarmei pra vocês

1. **"DevBug" NÃO é um build standalone.** É só o rename do canal de desenvolvimento da extensão. `package.json:24`:
```
"extension:local:version": "sed -i '' 's/VisBug/DevBug/' ./extension/manifest.json ..."
```
O `extension/manifest.json:2` do repo está com `"name": "DevBug"` justamente porque alguém rodou esse script. Não procure mais por isso.

2. **O pacote npm `visbug` é um placeholder VAZIO.** Verificado no registry:
```
visbug@0.1.14 | ISC | deps: none | versions: 1 | unpackedSize: 221 B
arquivos: package.json (221b) + index.js (0 bytes)
```
O readme diz *"Web Component (coming soon 💀🤘) — npm i visbug"* (readme:71-74) e **nunca saiu**. Não dependa disso.

3. **O link "Load VisBug from a CDN" (readme:69) está morto na prática.** O CodePen retorna 403 pra fetch, e `visbug.web.app` retorna 404 "Site Not Found" (o `.firebaserc` aponta pro projeto `visbug`, o `app.yaml` pra `visbug-1337` no App Engine — ambos aparentemente desligados). **Ou seja: não existe CDN confiável.** Mas o mecanismo é real e reproduzível do fonte, como descrito acima.

**Conclusão do ponto 6:** o desacoplamento é excelente. Podemos importar módulos de `app/features/` e `app/components/` direto no nosso projeto sem tocar em nada de extensão. O único trabalho é substituir `blingblingjs` e `hotkeys-js` se quisermos zero dependências.

---

## 7. STACK E BUILD

**Build:** rollup 2 (`rollup.config.mjs`) + `rollup-plugin-node-resolve` + `rollup-plugin-postcss` (com `extract:false, inject:false` — o CSS vira **string importável**, que é o que alimenta `styles.store.js`) + terser em prod. CSS da landing por PostCSS 7 CLI separado. Saída: um único ES module.

**Runtime deps (só 6):**
| Lib | Uso | Substituível? |
|---|---|---|
| `hotkeys-js` | todo o teclado | sim, mas é o mais entranhado |
| `blingblingjs` | micro-jQuery (`$`, `.on`, `.attr`) | sim, trivial — é açúcar sobre `querySelectorAll` |
| `@ctrl/tinycolor` | manipulação HSL, readability | sim |
| `colorjs.io` | APCA, L\*, conversões | manter, é a melhor |
| `query-selector-shadow-dom` | busca furando shadow | sim (~40 linhas) |
| `construct-style-sheets-polyfill` | `adoptedStyleSheets` | **descartar** — suporte nativo é universal em 2026 |

**É web components puro?** SIM, e sem nenhum framework. Custom Elements v1 na unha (`class X extends HTMLElement` + `customElements.define`), Shadow DOM **closed**, `adoptedStyleSheets`. **Não usa Lit**, não usa lit-html, não usa decorators. O padrão de "reatividade" é setter-based: `el.position = {...}` dispara `set position()` que faz `this.$shadow.innerHTML = this.render(...)`.

**Isso ajuda ou atrapalha embutir num overlay nosso?**

**AJUDA muito:**
- Shadow DOM closed + adoptedStyleSheets = isolamento perfeito, exatamente o que um overlay sobre site alheio precisa.
- Zero framework = copiar um componente é copiar um arquivo. Não arrasta runtime.
- Custom elements são naturalmente "montáveis" via `document.createElement('visbug-hover')` — API mínima.
- O CSS-como-string via rollup-postcss é fácil de replicar em Vite/esbuild.

**ATRAPALHA um pouco:**
- `innerHTML = render()` a **cada** atualização de posição (`handles.element.js:43`, `label.element.js:61`) destrói e recria o SVG inteiro. Em `mousemove` isso é desperdício. Nossa versão deve separar "montar" de "reposicionar" (que deveria ser só `setProperty`). Note que ele já faz isso certo no `Overlay` (`overlay.element.js:20-31`, o setter `update`) — só não é consistente.
- Shadow **closed** impede debugar/estender de fora. Pra nossa ferramenta, `open` seria mais prático.
- Toolchain EOL: rollup 2, postcss 7, ava 1.4.1, puppeteer 10. Se copiarmos código, vamos rodar num toolchain moderno nosso (Vite), não portar o deles.
- `blingblingjs` é uma micro-lib de um autor só; arrancar `$` custa umas 2h e remove um risco de supply chain.

---

## 8. LICENÇA APACHE-2.0 NA PRÁTICA

**Estado atual do repo:** `LICENSE` na raiz com o texto Apache-2.0 integral. **Não existe arquivo `NOTICE`.** **Nenhum arquivo-fonte tem cabeçalho de licença** (verificado em `features/margin.js`, `features/selectable.js`, `components/selection/handles.element.js` — todos começam direto no `import`). Titularidade declarada: "Apache2 License © Adam Argyle" (readme:104), repositório sob a org GoogleChromeLabs.

**Boa notícia primeiro:** Apache-2.0 é **permissiva, NÃO é copyleft**. Podemos usar num produto comercial e fechado. Não somos obrigados a abrir o código da nossa ferramenta. As obrigações incidem **só sobre os arquivos/trechos copiados**.

### Se copiarmos arquivos ou trechos substanciais, temos que (§4 da licença):

1. **§4(a) — Entregar cópia da licença.** Incluir o texto integral da Apache-2.0 na nossa distribuição. Concreto: `third_party/visbug/LICENSE` (cópia literal do `LICENSE` deles).

2. **§4(b) — Marcar os arquivos modificados de forma proeminente.** Todo arquivo derivado precisa de um aviso dizendo que foi alterado. Concreto, no topo de cada arquivo copiado:
```js
/**
 * Adapted from ProjectVisBug (https://github.com/GoogleChromeLabs/ProjectVisBug)
 * Copyright (c) Adam Argyle / Google LLC
 * Licensed under the Apache License, Version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * Modified by ZARK — <o que mudou, em uma linha>.
 */
```

3. **§4(c) — Preservar avisos de copyright/patente/atribuição existentes no fonte.** Como os arquivos deles **não têm** cabeçalho nenhum, não há aviso in-file a preservar — mas a atribuição de nível de repositório (© Adam Argyle) deve ser reproduzida, e é o que o cabeçalho acima faz.

4. **§4(d) — Propagar o NOTICE deles.** **Eles não têm NOTICE**, então não há nada obrigatório a propagar. Ainda assim, é boa prática (e blindagem) criarmos o nosso:
```
NOTICE
------
Este produto inclui software desenvolvido no ProjectVisBug
(https://github.com/GoogleChromeLabs/ProjectVisBug),
Copyright (c) Adam Argyle / Google LLC,
licenciado sob a Apache License 2.0.
```

5. **§3 — Cláusula de patente.** Recebemos licença de patente dos contribuidores; ela **termina automaticamente** se movermos ação de patente alegando que o VisBug (ou obra que o incorpore) infringe patente nossa. Na prática: irrelevante pra nós, mas é bom saber que existe.

6. **§6 — Marcas.** **Não podemos usar o nome "VisBug", o logo, nem "Google"/"Chrome"** pra nomear, promover ou dar credibilidade ao nosso produto. Podemos dizer factualmente "baseado em código do ProjectVisBug" numa seção de créditos — isso é uso nominativo, permitido. Não podemos chamar nossa ferramenta de "ZARK VisBug" nem sugerir endosso do Google.

### Recomendação operacional concreta
```
zark-visual-editor/
  third_party/
    visbug/
      LICENSE            ← cópia literal do Apache-2.0 deles
      NOTICE             ← o nosso, texto acima
      README.md          ← o que foi copiado, de qual commit (382ecff), o que mudou
      measurements.js    ← arquivos copiados, cada um com o cabeçalho do item 2
      box-model.element.js
      ...
  ATTRIBUTIONS.md        ← agregado de todas as libs de terceiros
```

**Atalho legítimo:** se a gente só **reimplementar as ideias** — layout de hotkeys, passo ±1/±10, a ergonomia de alt=negativo, a noção de "props significativas" — sem copiar código literal, **não há obrigação nenhuma**. Ideias, métodos e esquemas de interação não são protegidos por copyright. Só a expressão (o código) é.

**Regra prática pro time:** o que for **algoritmo bem definido e autocontido** (measurements.js, deepElementFromPoint, getComputedBackgroundColor) vale copiar literal e cumprir o §4. O que for **padrão de arquitetura** (factory-com-teardown, custom element com setter de posição) a gente reimplementa do zero e não deve nada.

---

## 9. VEREDITO DE REAPROVEITAMENTO

| Módulo / arquivo | O que faz | Veredito | Por quê |
|---|---|---|---|
| `app/features/measurements.js` | Enumera 8 casos geométricos e calcula distâncias entre 2 rects | **ROUBAR** | Matemática pura, zero acoplamento, difícil de reescrever certo. Copy-paste literal + header Apache. |
| `app/utilities/common.js:4-21` `deepElementFromPoint` | Hit-test que fura shadow roots recursivamente | **ROUBAR** | 18 linhas que resolvem um problema real. Base de todo hover/click. |
| `app/utilities/styles.js:12-55` `getStyles` + `utilities/design-properties.js` | Filtra "props significativas" comparando computado vs defaults | **ROUBAR** | É exatamente o filtro que decide **o que escrever de volta no arquivo**. O mapa de defaults vale semanas de tuning. |
| `app/utilities/styles.js:57-95` `getComputedBackgroundColor` + `getComputedCanvasBackgroundColor` | Sobe a árvore até achar fundo não-transparente; cai no `Canvas` do sistema | **ROUBAR** | Detalhe que todo mundo erra. Necessário pro contraste e pro color picker. |
| `app/components/selection/box-model.element.js` + `createMarginVisual/createPaddingVisual` | Hachura SVG + réguas de margin/padding | **ROUBAR** | Melhor box-model visual fora do DevTools. Autocontido (185 linhas). |
| `app/features/accessibility.js:161-237` | Contraste WCAG2.1 + APCA + L* com thresholds por tamanho | **ROUBAR** | Correto e atual. Só depende de `colorjs.io`. |
| `app/utilities/isFixed.js` | Detecta se o alvo está sob `position:fixed` subindo offsetParent | **ROUBAR** | 6 linhas. Sem isso os overlays descolam de headers fixos. |
| `app/features/position.js:46-163` `draggable()` | Helper genérico de arrastar com click-vs-drag por `travelDistance` | **ROUBAR** (adaptando) | O esqueleto é ótimo. Mas **temos que adicionar snap/guias**, que ele não tem. |
| **O padrão "feature = factory que retorna teardown"** (`vis-bug.element.js:145-159` + todo `features/*`) | Ciclo de vida de ferramenta | **ROUBAR (o padrão, reescrevendo)** | Arquitetura, não código. Reimplementar é trivial e não gera obrigação de licença. |
| **O modelo declarativo `hotkey → tool → instruction`** (`vis-bug/model.js`) | Mapa de ferramentas + doc embutida | **ROUBAR (o padrão)** | Excelente organização. Copiar a estrutura, escrever nosso conteúdo. |
| **Popover API pra top layer** (`handles.element.js:16-17` e cia) | `popover=manual` + `showPopover()` pra furar z-index | **ROUBAR (a técnica)** | Solução moderna e certa. Duas linhas. Nada a licenciar. |
| **Shadow closed + `adoptedStyleSheets`** (`styles.store.js`) | Isolamento total de CSS dos overlays | **ROUBAR (a técnica)** | Modelo correto pra overlay. Usaremos `open` em vez de `closed`. |
| `app/features/move.js:46-91` `moveElement`/`popOut` | Reordenação de nós no DOM por setas | **ESTUDAR → adaptar** | Lógica certa e é a operação **mais fácil de persistir** no arquivo. Mas está enroscada com `blingblingjs` e com os grips. |
| `app/features/margin.js` / `padding.js` / `font.js` / `flex.js` (a matemática) | Passo ±1/±10, clamps, ciclagem de enums, fallback de line-height | **ESTUDAR → reimplementar** | O **valor está nas constantes e nas heurísticas**, não no código. O `.map` chain deles é verboso e escreve inline — nosso writer é outro. |
| `app/features/color.js:51-142` `extractColors` | Heurística de qual cor é "significativa" e auto-ativação do picker | **ESTUDAR → reimplementar** | Heurística ótima, mas amarrada nos 3 `<input>` da toolbar deles. Extrair só as regras. |
| `app/features/text.js` | contenteditable + `stopBubbling` | **ESTUDAR** | 37 linhas, entendeu-copiou. Mas `contenteditable` suja o innerHTML — nossa versão precisa de `plaintext-only` + sanitização no save. |
| `app/features/metatip.js:82-104` + `211-223` (posicionamento por quadrante) | Tooltip que se inverte conforme o quadrante do mouse | **ESTUDAR** | Bom truque de UX. 40 linhas fáceis. |
| `app/features/imageswap.js` | Troca de imagem por drag-drop; trata img/srcset/picture/background | **ESTUDAR** | Cobre casos reais (`<picture><source media>`, `background-image`). Mas 278 linhas com muito estado global e expandos no DOM (`node.lastSrc`). Vale ler a lista de casos e reescrever. |
| `app/features/guides.js` + `gridlines.element.js` | Linhas-guia infinitas no hover | **ESTUDAR** | Simples e bonito, mas é ~100 linhas triviais. Reescrever custa menos que adaptar. |
| `app/features/selectable.js` (806 linhas) | O motor de seleção inteiro | **ESTUDAR — NÃO copiar em bloco** | É o coração e é ótimo conceitualmente, mas é um god-object com estado global, `document.onkeydown =` sobrescrito (`:128`, `:137` — anti-padrão), e **suja o DOM com 8 atributos** que nós teríamos que limpar no save. Ler linha a linha, extrair as ideias, escrever o nosso com `WeakMap`. |
| `app/features/boxshadow.js` | Nudge de box-shadow | **IGNORAR (a implementação)** | `split(' ')` + índices mágicos que mudam com rgb/rgba (`:73`). Frágil, quebra com sombras múltiplas. Fazer parser de verdade. |
| `app/features/hueshift.js` | Nudge de H/S/L/A | **IGNORAR (a implementação)** | Converte tudo pra `hslString` (`:120`), destruindo a notação original do autor. Pra nós, que escrevemos em arquivo, isso é inaceitável. A ideia (nudge relativo) fica; o código sai. |
| `app/components/selection/label.element.js:86-174` `detectOutsideViewport` | Indicadores de label fora da viewport (↖↑↗←→↙↓↘) | **IGNORAR** | 90 linhas de if/else para um caso de borda que a gente provavelmente nem tem. |
| `app/plugins/*` (22 arquivos, metade comentada) | Slash-commands (/wireframe, /zindex, /remove-css...) | **IGNORAR** | Fora do escopo. Metade está desabilitada no próprio `_registry.js`. |
| `app/components/hotkey-map/*` (o "trainer") | Teclado desenhado na tela com o comando em linguagem natural | **ESTUDAR (só a ideia)** | UX brilhante, mas 171 linhas + 14 arquivos de conteúdo. Guardar como ideia pra v2. |
| `extension/*`, `VisBug/*` (Swift) | Wrappers de extensão | **IGNORAR** | Não vamos ser extensão. Só serve como prova de que o app é desacoplado. |
| `assets/` (61MB), `app/tuts/`, `app/demo/`, `app/index.html` | Gifs, sketch, landing page | **IGNORAR** | Exceto `app/index.html:39,756`, que é a **prova documental** do modo standalone. |
| `blingblingjs`, `construct-style-sheets-polyfill` | micro-jQuery, polyfill | **IGNORAR** | Não trazer. `$` é açúcar; o polyfill é desnecessário em 2026. |
| ❌ **Persistência / resolução de cascata** | — | **NÃO EXISTE** | Zero CSSOM no repo inteiro. A parte mais difícil do nosso produto é 100% nossa. |

### Ranking de prioridade pra quem for implementar
1. `measurements.js` + `distance.element.js` — copiar hoje.
2. `deepElementFromPoint` + `isOffBounds` + `isFixed` — copiar hoje, é a fundação do hover.
3. Técnica de overlay (custom element + shadow + adoptedStyleSheets + popover top-layer) — reimplementar em 1 dia.
4. Padrão feature-factory-com-teardown + mapa declarativo de hotkeys — reimplementar em 1 dia.
5. `getStyles` + `desiredPropMap` — copiar e adaptar; vira o filtro do nosso serializador.
6. `box-model.element.js` — copiar quando for fazer margin/padding visual.
7. Matemática de nudge (constantes e clamps) — transcrever pra uma tabela de config nossa.

---

## 10. ESTADO DO PROJETO

**Atividade (consultado no GitHub API em 2026-07-24):**
- `pushed_at`: **2026-06-21**
- `updated_at`: **2026-07-24**
- `archived`: **não**
- ⭐ **5.760 stars**
- **245 issues abertas**
- branch default: `main`

**Nosso clone local está DESATUALIZADO:** é um clone **shallow** com um único commit, `382ecff` de **2024-11-15**. Ou seja, estamos ~19 meses atrás do upstream. Se formos copiar código, vale rodar `git fetch --unshallow` (ou reclonar) antes, pra pegar as correções desses 19 meses.

**Está mantido?** Sim, mas com ritmo de projeto pessoal do Adam Argyle sob o guarda-chuva do GoogleChromeLabs — não é um produto com equipe. 245 issues abertas contra pushes esporádicos sugere manutenção reativa, não roadmap. Para nós isso é irrelevante: vamos pegar código, não depender do projeto.

**O código está datado a ponto de ser melhor reimplementar?**

**Não — nas partes que interessam ele é surpreendentemente atual:**
- **Popover API** (`popover=manual` + `showPopover`) pra top layer — técnica de 2023/24, é o estado da arte pra overlay.
- `adoptedStyleSheets` com constructible stylesheets.
- `color(display-p3 ...)` nos overlays (`box-model.element.js:47-52`, `_variables.css`).
- CSS nesting nativo (`&` dentro de `:host`, em `handles.element.css`, `vis-bug.element.css`).
- **APCA** e L* pra contraste (mais moderno que a maioria das ferramentas comerciais).
- `DOMMatrix` + `pointerdown/pointermove` nas alças de resize (`handle.element.js:50,59`).
- `requestAnimationFrame` nos resizes.

**Está datado (e devemos descartar):**
- Toolchain morto: rollup 2 (2020), postcss 7 (2019), ava 1.4.1 (2019), puppeteer 10 (2021). Não portar nada disso.
- `construct-style-sheets-polyfill` — desnecessário hoje.
- `blingblingjs` — micro-lib de um autor só; arrancar.
- `document.onkeydown = ...` / `document.onkeyup = ...` sobrescritos direto em `selectable.js:128,137` — anti-padrão que atropela handlers da página.
- Estado global em módulo (`const state = {...}` no topo de `move.js`, `metatip.js`, `accessibility.js`, `measurements.js`, `guides.js`, `imageswap.js`, `hueshift.js`) — impede múltiplas instâncias e complica teardown.
- Parsing de CSS por `split(' ')` e índices mágicos (`boxshadow.js:54-73`).
- `innerHTML = render()` a cada reposicionamento.

### Veredito final sobre o VisBug pro nosso projeto

**Ele é o melhor professor do mundo em INTERAÇÃO e o pior em PERSISTÊNCIA — literalmente não tem.**

O que a gente ganha estudando ele: como um overlay convive com uma página alheia sem contaminá-la (shadow closed + adoptedStyleSheets + popover + pointer-events + isOffBounds), como estruturar ferramentas com hotkeys sem virar espaguete (factory + teardown), e a matemática/ergonomia destilada de anos de uso (measurements, nudge steps, clamps, heurísticas de cor).

O que a gente **não** ganha: absolutamente nada sobre gravar de volta no arquivo, resolver cascata, achar a regra CSS certa ou o bloco `@media` certo. **Esse é 100% território virgem** — e é, por coincidência, exatamente o que diferencia o nosso produto do VisBug.

**Recomendação:** não fazer fork. Criar `third_party/visbug/` com ~6 arquivos copiados (measurements, deepElementFromPoint, isFixed, getStyles+desiredPropMap, getComputedBackgroundColor, box-model), cumprir o §4 da Apache-2.0 neles, e reimplementar toda a arquitetura (overlay, dispatcher, features) do zero num toolchain moderno com `WeakMap` em vez de atributos no DOM.
