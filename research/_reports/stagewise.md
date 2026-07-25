# Dissecação do repo `stagewise` — relatório do explorer-agent

**Repo analisado:** `/Users/renankennedy/Projetos/Renanzk/zark-visual-editor/research/stagewise`
**Estado do checkout:** shallow clone, 1 commit (`2d78812 fix(agent-core): resolve instance-scoped model lookups`), sem tags, sem histórico. Isso importa: **não dá pra recuperar o código do toolbar antigo via `git log` neste clone.**
**Versão do produto:** `apps/browser` = `stagewise` v1.24.0 (Electron desktop app).

---

## 0. TL;DR executivo

O stagewise **não é mais** um toolbar injetado no app do usuário. Virou um **navegador Electron próprio com um agente de código embutido**. A ferramenta abre o site dentro do próprio browser (Chromium controlado por CDP), o overlay de seleção vive num **preload script** do Electron, e o agente é o próprio app (AI SDK + chave do usuário) — **não existe mais bridge pra IDE externa, nem MCP, nem integração com Claude Code**.

O "estado da arte no handoff" que queremos aprender existe e é excelente, mas ele tem uma forma bem específica e **contra-intuitiva**:

1. O contexto do elemento **não vira texto de prompt**. Vira um **arquivo `.swdomelement` (JSON)** gravado no disco.
2. A mensagem do usuário carrega só um **link markdown** pro arquivo: `[](path:att/<blobKey>)`.
3. Um pipeline no lado do agente **expande esse link** em `<file path="att/...">…JSON…</file>` imediatamente antes do `<user-msg>`.
4. **Não manda HTML nenhum.** Nem `outerHTML`, nem `innerHTML`. Manda tagName + attributes + innerText (512 chars) + computedStyles + pseudo-elementos + estado de interação + XPath + bounding rect + **screenshot recortado em WebP** + vizinhança (só tagNames).
5. **Não tem source mapping.** O campo `codeMetadata` (relativePath/startLine) existe no schema mas **nunca é preenchido** — é literalmente inicializado como `[]`.

E o mais importante pra nós: **licença é minada**. O código que interessa (captura de elemento, overlay, tracker CDP) está TODO em `apps/browser`, que é **AGPL-3.0-only**. O que é MIT é a plumbing (karton, agent-core, agent-runtime-node) — e mesmo aí tem ambiguidade jurídica.

---

## 1. MAPA DE LICENÇAS

### 1.1 Fontes de verdade encontradas

| Arquivo | Conteúdo |
|---|---|
| `LICENSE` (raiz, 35.323 bytes) | **GNU AFFERO GENERAL PUBLIC LICENSE Version 3, 19 November 2007** — texto integral, sem exceções, sem cláusula de escopo |
| `README.md:83-89` | "stagewise is developed by stagewise GmbH and offered under the **AGPLv3** license. […] For use cases that fall outside the scope permitted by the AGPLv3 license, feel free to contact us" (= oferta de licença comercial dual) |
| `THIRD-PARTY-NOTICES.md` | **Só uma entrada**: `class-variance-authority` (Apache-2.0, © 2022 Joe Bell). Aponta pra `third-party-licenses/class-variance-autority.txt` — **esse arquivo/diretório NÃO EXISTE no checkout** (link quebrado). Nada mais é declarado. |
| `packages/karton/LICENSE.md` | **MIT License, Copyright (c) 2025 stagewise GmbH** — texto MIT completo |
| `packages/icons/LICENSE` | "ICON LICENSE NOTICE — This package (@stagewise/icons) contains icon assets from multiple sources, each governed by their respective license terms" (licença **mista de assets**, não de código) |
| `apps/website/content/legal/trademark-policy.mdx:24,58,93` | Confirma "open-source license applicable to the Official Project (**currently AGPL-3.0**)" e exige preservação dos avisos de copyright em forks |
| Headers de arquivo | **NENHUM**. `grep -rn 'SPDX\|Copyright (c)\|@license'` em `packages/`, `apps/browser/src`, `agent/` → zero resultados. Nenhum arquivo-fonte tem cabeçalho de licença. |

### 1.2 Tabela por pacote/diretório

| Pacote / diretório | `name` | Licença declarada | Fonte da informação | Publicado? | Veredito |
|---|---|---|---|---|---|
| **raiz** (`@stagewise/workspace`) | — | **AGPL-3.0** | `LICENSE` + `README.md:85` | `private: true` | 🔴 AGPL |
| **`apps/browser`** | `stagewise` | **AGPL-3.0-only** | `package.json` (campo `license`) + LICENSE raiz | npm/desktop | 🔴 **AGPL — NÃO TOCAR** |
| **`apps/deprecated-cli`** | `stagewise-cli` | **AGPL-3.0-only** | `package.json` | npm (deprecated) | 🔴 AGPL — mas ver §1.4 |
| `apps/stagewise-cli` | `@stagewise/stagewise-cli` | **sem campo `license`** | — | `private: true` | ⚠️ herda AGPL da raiz |
| `apps/update-server` | `@stagewise/update-server` | **sem campo** | — | `private: true` | ⚠️ herda AGPL |
| `apps/website` | `website` | **sem campo** | — | `private: true` | ⚠️ herda AGPL |
| **`packages/karton`** | `@stagewise/karton` | **MIT** | `package.json` **+ `LICENSE.md` MIT dedicado** | ✅ **npm público** (`.github/workflows/_release-karton.yml:82` → `npm publish --access public`) | 🟢 **MIT sólido** |
| **`packages/agent-core`** | `@stagewise/agent-core` | **MIT** | só `package.json` | `private: true` | 🟡 MIT ambíguo (ver §1.3) |
| **`packages/agent-shell`** | `@stagewise/agent-shell` | **MIT** | só `package.json` | `private: true` | 🟡 MIT ambíguo |
| `packages/tailwindcss-color-modifiers` | idem | **MIT** | só `package.json` | `private: true` | 🟡 MIT ambíguo |
| `packages/typescript-config` | idem | **MIT** | só `package.json` | `private: true` | 🟢 irrelevante (config) |
| `packages/stage-ui` | `@stagewise/stage-ui` | **sem campo** | — | `private: true` | 🔴 herda AGPL |
| `packages/icons` | `@stagewise/icons` | **sem campo de código** | `LICENSE` = notice de assets mistos | `private: true` | 🔴 evitar (assets de terceiros) |
| **`agent/runtime-node`** | `@stagewise/agent-runtime-node` | **MIT** | só `package.json` | `publishConfig: access public`, v0.2.0 | 🟡 MIT provável |

### 1.3 AMBIGUIDADE — leia antes de copiar qualquer coisa "MIT"

Existe um **conflito real** entre camadas:

- O `LICENSE` da raiz é AGPL-3.0 sem qualquer cláusula de escopo (não diz "exceto packages/*").
- O `README.md:85` diz, de forma abrangente, "**stagewise** is developed by stagewise GmbH and offered under the AGPLv3 license".
- Mas 6 `package.json` declaram `"license": "MIT"`.

**Como isso se resolve na prática, por força de sinal:**

1. **`packages/karton` — MIT robusto.** É o único caso com **LICENSE.md MIT próprio dentro do diretório** + publicação npm pública automatizada em CI. Sinal duplo e inequívoco. Pode usar sem medo (respeitando atribuição MIT).
2. **`agent/runtime-node` — MIT provável.** `license: MIT` + `publishConfig.access: public` + versão real (0.2.0) = intenção clara de distribuir como MIT. Mas **não tem LICENSE file próprio**. Risco baixo-médio.
3. **`packages/agent-core`, `packages/agent-shell`, `packages/tailwindcss-color-modifiers` — MIT ambíguo.** São `private: true` (nunca publicados). O único sinal MIT é o campo `license` do `package.json`, contrariado pelo LICENSE da raiz e pelo README. Um advogado pode argumentar dos dois lados. **Recomendação: tratar como "estudar, não copiar".** Se quiser código de lá, reimplemente a partir da leitura.
4. **Qualquer pacote sem campo `license`** (`stage-ui`, `stagewise-cli`, `website`, `update-server`) → **herda AGPL da raiz. Vermelho.**

> ⚠️ Nota extra: a stagewise oferece **licenciamento dual comercial** (`sales@stagewise.io`). Isso é evidência de que eles **querem** que o AGPL seja levado a sério.

### 1.4 O que é AGPL e por que dói pra gente

**AGPL-3.0-only** não é só "copyleft". A cláusula §13 (Remote Network Interaction) diz: se você **modificar** o programa e permitir que usuários interajam com ele **através de uma rede**, você deve oferecer o código-fonte completo a esses usuários. Nossa ferramenta é "servidor Node local + overlay no navegador" — ou seja, **interação por rede** por construção. Copiar código de `apps/browser` obrigaria a abrir todo o nosso editor sob AGPL.

**Consequência operacional:** todo o material dos pontos 2, 3 (implementação), 5 e 6 deste relatório é **AGPL e deve ser tratado como leitura de arquitetura, não como fonte de copy-paste.**

Um alívio: `apps/deprecated-cli` (AGPL) **não tem código nenhum** — é um stub de 20 linhas que imprime "baixe o app desktop" e chama `process.exit(0)` (`apps/deprecated-cli/src/index.ts`). Zero perda.

---

## 2. ONDE MORA O TOOLBAR/OVERLAY

### 2.1 O toolbar como pacote separável: MORREU

O `CLAUDE.md` e o `AGENTS.md` da raiz **ainda documentam** uma estrutura que não existe mais:

```
toolbar/
  core/          - Core toolbar functionality (framework-agnostic)
  bridged/       - Bridged toolbar implementation
  plugin-sdk/    - SDK for building toolbar plugins
plugins/
  react/  vue/  angular/
examples/
```

Mas:
- `pnpm-workspace.yaml` lista **só** `apps/*`, `packages/*`, `agent/*`.
- Os diretórios `toolbar/`, `plugins/`, `examples/` **não existem** no checkout.
- O `package.json` da raiz ainda tem scripts órfãos: `"build:toolbar": "turbo run build --filter='./toolbar/*'"` e `"dev:toolbar"` — apontam pra nada.
- `grep 'toolbar' pnpm-lock.yaml` → **zero resultados**. Foi removido inclusive do lockfile.

**Conclusão: o `@stagewise/toolbar` injetável não existe mais neste repo, em nenhuma licença.** Se quisermos vê-lo, é preciso buscar em tags antigas do GitHub (`stagewise-io/stagewise`) ou nos tarballs do npm — e mesmo lá ele era **AGPL-3.0**.

### 2.2 Onde o overlay vive HOJE

O sucessor direto do toolbar é o **web-content preload script do Electron** — código que roda no *isolated world* dentro da página do usuário:

**`apps/browser/src/web-content-preload/`** (AGPL, ~1.900 linhas)

| Arquivo | Linhas | Papel |
|---|---|---|
| `index.ts` | 438 | bootstrap do preload, tunelamento de eventos |
| **`utils.ts`** | **845** | **`serializeElement()` — o coração da captura** |
| `hooks/cdp-interop.tsx` | 67 | expõe `window.__CTX_EXTRACT_INFO__` e `window.__CTX_SELECTION_UPDATE__` |
| `components/hovered-element-tracker.tsx` | 137 | os retângulos de hover/seleção desenhados sobre a página |
| `hooks/keydown-tunnel.tsx` / `wheel-tunnel.tsx` | 33 / 29 | repassa teclado e scroll pro chrome do app |
| `stealth.ts` | 345 | anti-detecção de automação |
| `app.tsx`, `providers.tsx` | 28 / 11 | mount React dentro do isolated world |

O overlay é **React montado no isolated world**, desenhando `<div position:fixed>` com `data-stagewise-overlay`, atualizados a **10fps** via `requestAnimationFrame` throttled (`hovered-element-tracker.tsx:60-86`). Visual: hover = azul `oklch(54.6% 0.245 262.881 / 0.1)` com borda sólida 2px; selecionado = borda tracejada cinza. Badge com o `tagName` flutuando 16px acima do elemento.

**Separável?** Não. Depende de `electron`, `ipcRenderer`, do transporte Electron do karton, de `@shared/*` do app, e do backend CDP. É acoplado por design.

---

## 3. CAPTURA DE CONTEXTO DO ELEMENTO — A PERGUNTA MAIS IMPORTANTE

### 3.1 Fluxo completo (5 saltos)

```
mouse do usuário (no chrome do Electron)
   ↓  karton RPC  browser.contextSelection.setMouseCoordinates(x,y)
SelectedElementTracker (main process)
   ↓  CDP  DOM.getNodeForLocation  → backendNodeId + frameId   [index.ts:1041]
   ↓  CDP  DOM.resolveNode(backendNodeId, preloadContextId)
   ↓  CDP  Runtime.callFunctionOn → window.__CTX_EXTRACT_INFO__(this, id)   [index.ts:1241]
preload isolated world: serializeElement(element, backendNodeId)   [utils.ts:834]
   ↓  returnByValue: true → JSON de volta pro main process
   ↓  (passo 2) ReactComponentTracker via main-world context (fiber tree)
   ↓  enriquecimento: frameId, isMainFrame, frameLocation, frameTitle, tabId, stagewiseId
karton state: browsing.selectedElements[]
   ↓  UI React (useElementSelectionWatcher)
   ↓  selectedElementToSwDomElement()  +  captura de screenshot WebP recortado
   ↓  gravação como blob → att/<blobKey>  ("<tag>_<id>.swdomelement")
mensagem do usuário ganha  [](path:att/<blobKey>)
```

**Arquivos-chave (todos AGPL):**
- `apps/browser/src/backend/services/window-layout/selected-element-tracker/index.ts` (1.405 linhas) — orquestrador CDP. `DOM.enable` + `CSS.enable` em `:179-180`; `extractInfo()` em `:1188`; hit-test em `:1022-1041`; throttle de 16ms (~60fps) em `:28`.
- `apps/browser/src/backend/services/window-layout/selected-element-tracker/react-component-tracker.ts` (642 linhas) — anda a fiber tree do React via CDP no main world.
- `apps/browser/src/web-content-preload/utils.ts` (845 linhas) — **serialização real**.
- `apps/browser/src/shared/selected-elements/index.ts` (178) — schema Zod runtime.
- `apps/browser/src/shared/selected-elements/swdomelement.ts` (186) — schema Zod de disco + conversor.
- `apps/browser/src/shared/selected-elements/react.ts` (36) — schema React.

### 3.2 O que ele coleta — INVENTÁRIO COMPLETO

| Categoria | Coleta? | Detalhe / limite |
|---|---|---|
| **Seletor CSS** | ❌ **NÃO** | Não existe geração de seletor CSS em lugar nenhum do repo |
| **XPath** | ✅ | `getXPathForElement()` em `utils.ts:468-505`. Posicional puro (`/html/body/div[3]/section[2]/div[1]`), **`useId` é passado como `false`** em `:811` — ou seja, **nunca usa atalho por `@id`**. Truncado em 1024 chars. |
| **outerHTML** | ❌ **NÃO** | `grep outerHTML` só acha em arquivos `.stories.tsx` (mocks). **Nunca é enviado.** |
| **innerHTML** | ❌ **NÃO** | idem |
| **innerText** | ✅ | `getCleanTextContent()` em `utils.ts:451`. Prefere `element.innerText` (respeita layout, ignora `<script>/<style>`), fallback: clone + strip. **Truncado em 512 chars.** |
| **tagName** | ✅ | `element.nodeName`, truncado 96 |
| **attributes** | ✅ | TODOS os atributos, via `getAttributeNames()`. Máx **100 entradas**; atributos "importantes" (`class`, `id`, `style`, `name`, `role`, `href`, `for`, `placeholder`, `alt`, `title`, `ariaLabel`) até 4096 chars, resto truncado mais agressivo. `utils.ts:92-135` |
| **ownProperties** | ⚠️ **DESATIVADO** | `truncateOwnProperties()` em `utils.ts:136-152` — a linha `const entries = Object.entries(properties)` está **comentada** e substituída por `const entries = [] // disable for now - the amount of data might have caused abort errors`. **Sempre retorna `{}`.** |
| **boundingClientRect** | ✅ | `{top, left, width, height}` (convertido pra `{x,y,width,height}` no `.swdomelement`) |
| **computedStyles** | ✅ **massivo** | `getComputedStyles()` em `utils.ts:317`. **~48 propriedades**: tipografia (fontFamily/Size/Weight, lineHeight, letterSpacing, color, textAlign), box model (padding, margin, width/height, max/min), background & bordas, layout (display, position, top/right/bottom/left, zIndex), flexbox/grid (flexDirection, alignItems, justifyContent, gap, flexWrap, gridTemplateColumns/Rows, gridColumn/Row), efeitos (boxShadow, opacity, overflow, filter, backdropFilter, transform), transições/animações, interatividade (cursor, visibility, pointerEvents). Capturado pro **elemento + pais + filhos**; **pulado pros irmãos** ("they share parent context"). |
| **pseudo-elementos** | ✅ | `getPseudoElementStyles()` em `utils.ts:200-310`. `::before` e `::after`, **só se `content` ≠ none/normal**. ~17 props cada. Só pro elemento original. |
| **estado de interação** | ✅ | `getInteractionState()` em `utils.ts:691-716`. Testa `element.matches(':hover' / ':active' / ':focus' / ':focus-within')`. Comentário no schema (`index.ts:150-152`) avisa explicitamente: *"computedStyles reflect the element's state at selection time. If hover is true, the styles may include :hover CSS rules."* — **detalhe de qualidade que vale copiar como ideia.** |
| **hierarquia DOM** | ✅ recursiva | `serializeElementRecursive()` em `utils.ts:718`. Modos `originalElement` / `parents` / `children` / `siblings`. **Filhos: máx 5.** **Irmãos: máx 10** (exclui o próprio). **Pai: 1, mas recursivo pra cima.** Profundidade máx 10. |
| **hierarquia no arquivo `.swdomelement`** | ⚠️ achatada | `swdomelement.ts:66-88`: pai vira `{tagName, attributes}`; irmãos e filhos viram **só `{tagName}`**. Comentário: *"only the light summary, not full recursive trees"*. **A árvore rica existe em memória mas é jogada fora na serialização.** |
| **framework (React)** | ✅ | `getReactInfo()` em `utils.ts:511` (preload) + `react-component-tracker.ts` (CDP main world). Anda `fiber.return` colhendo **até 20 componentes**, monta hierarquia aninhada `{componentName, serializedProps, isRSC, parent}`. Detecta **RSC (React Server Components)** via `_debugOwner.name`. Filtra wrappers `primitive.*` (Radix). Props: **máx 20 entradas**, cada valor `JSON.stringify` truncado em 100 chars com `...[TRUNCATED]`, `[NOT SERIALIZABLE]` se falhar. |
| **framework (Vue/Angular)** | ❌ | `swdomelement.ts:38` tem `vue: z.record(...).nullable().optional()` mas o conversor sempre grava `vue: null` (`swdomelement.ts:143`). Angular: nada. |
| **screenshot** | ✅ | Recorte do `boundingClientRect` via CDP, convertido pra **WebP**, salvo como blob separado (`<tag>_<id>.screenshot.webp`). O **blobKey** é gravado no campo `screenshot` do JSON. Contrato em `apps/browser/src/shared/karton-contracts/ui/index.ts:1812-1824`. Durante a captura, `overlaysHidden` remove os overlays da página (`hovered-element-tracker.tsx:20-23`). |
| **frame / iframe** | ✅ | `frameId`, `isMainFrame`, `frameLocation` (URL do frame), `frameTitle`. Tem até `getIframeOffsetInMainFrame()` (`tracker/index.ts:893`) usando `DOM.getFrameOwner` + `DOM.getBoxModel`. |
| **tab / URL** | ✅ | `tab_id` e `url` da página, injetados no momento da seleção (`panel-footer.tsx:1594-1602`) |
| **identidade estável** | ✅ | `backendNodeId` (CDP), `stagewiseId` (= backendNodeId ou `randomUUID()` de fallback, `tracker/index.ts:671`) |
| **source map / linha do arquivo** | ❌ **NÃO** | Campo `codeMetadata: Array<{relation, relativePath, startLine?, content?}>` existe no schema — **mas é literalmente inicializado como `[]` e nada no repo o preenche.** Ver §5. |

### 3.3 O TIPO NA ÍNTEGRA

#### 3.3.1 Schema runtime — `apps/browser/src/shared/selected-elements/index.ts` (178 linhas, AGPL)

```ts
import { z } from 'zod';
import { reactSelectedElementInfoSchema, type ReactSelectedElementInfo } from './react';

export type { ReactSelectedElementInfo };

// Define the base schema without recursive fields
const baseSelectedElementSchema = z.object({
  id: z.string().optional(),
  stagewiseId: z.string().optional(),
  tagName: z.string(),
  nodeType: z.string().optional(), // Alias for tagName, kept for compatibility
  attributes: z.record(z.string(), z.string()),
  ownProperties: z.record(z.string(), z.any()),
  boundingClientRect: z.object({
    top: z.number(), left: z.number(), height: z.number(), width: z.number(),
  }),
  xpath: z.string(),
  innerText: z.string(),
  frameworkInfo: z.object({
    react: reactSelectedElementInfoSchema.nullable().optional(),
  }).optional(),
  // Additional fields from SelectedElement
  frameId: z.string().optional(),
  isMainFrame: z.boolean().optional(),
  frameLocation: z.string().optional(),
  frameTitle: z.string().nullable().optional(),
  backendNodeId: z.number().optional(),
  tabId: z.string().optional(),
  codeMetadata: z.array(z.object({
    relation: z.string(),
    relativePath: z.string(),
    startLine: z.number().optional(),
    content: z.string().optional(),
  })).optional(),
  computedStyles: z.object({
    // Typography
    fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, color, textAlign,
    // Box model
    padding, margin, width, height, maxWidth, minWidth, maxHeight, minHeight,
    // Background & borders
    backgroundColor, backgroundImage, border, borderRadius,
    // Layout
    display, position, top, right, bottom, left, zIndex,
    // Flexbox/Grid
    flexDirection, alignItems, justifyContent, gap, flexWrap,
    // Grid-specific
    gridTemplateColumns, gridTemplateRows, gridColumn, gridRow,
    // Effects
    boxShadow, opacity, overflow, filter, backdropFilter, transform,
    // Transitions & animations
    transition, animation,
    // Interactivity & visibility
    cursor, visibility, pointerEvents,
    // (todos z.string().optional())
  }).optional(),
  // Pseudo-element styles (::before, ::after)
  pseudoElements: z.object({
    before: z.object({
      content, display, position, width, height, backgroundColor, backgroundImage,
      border, borderRadius, boxShadow, transform, opacity, top, left, right, bottom, zIndex,
    }).optional(),
    after: z.object({ /* idêntico */ }).optional(),
  }).optional(),
  // Interaction state at the moment of selection (CSS pseudo-class states)
  // IMPORTANT: computedStyles reflect the element's state at selection time.
  // If hover is true, the styles may include :hover CSS rules.
  interactionState: z.object({
    hover: z.boolean().optional(),
    active: z.boolean().optional(),
    focus: z.boolean().optional(),
    focusWithin: z.boolean().optional(),
  }).optional(),
});

// Extend the base schema with recursive fields using z.lazy
export const selectedElementSchema = baseSelectedElementSchema.extend({
  parent: baseSelectedElementSchema.optional(),
  siblings: z.array(baseSelectedElementSchema),
  children: z.array(baseSelectedElementSchema),
});

export type SelectedElement = z.infer<typeof selectedElementSchema> & {
  parent?: SelectedElement;
  siblings: SelectedElement[];
  children: SelectedElement[];
};
```

#### 3.3.2 Formato de DISCO — `apps/browser/src/shared/selected-elements/swdomelement.ts:20-109` (AGPL)

Este é **o payload real que chega ao modelo**. Note os comentários seccionados — eles são a "documentação" do handoff:

```ts
/**
 * Schema for `.swdomelement` files stored on disk as JSON.
 *
 * This is the serialisation format for selected DOM elements.
 * It captures the full SelectedElement data plus context fields
 * (tab ID, URL) that are only known at selection time.
 *
 * Backwards-friendly: all fields except `tagName` are optional so older
 * files can still be parsed.
 */
export const swDomElementSchema = z.object({
  // ── Context fields (captured at selection time) ──────────────────────
  tab_id: z.union([z.string(), z.number()]).optional(),
  url: z.string().optional(),

  // ── Element identity ─────────────────────────────────────────────────
  tagName: z.string(),
  nodeType: z.string().optional(),
  stagewiseId: z.string().optional(),
  xpath: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  ownProperties: z.record(z.string(), z.any()).optional(),

  // ── Content ──────────────────────────────────────────────────────────
  innerText: z.string().optional(),

  // ── Framework info ───────────────────────────────────────────────────
  react: reactSelectedElementInfoSchema.nullable().optional(),
  vue: z.record(z.string(), z.any()).nullable().optional(),

  // ── Visual ───────────────────────────────────────────────────────────
  boundingClientRect: z.object({
    x: z.number(), y: z.number(), width: z.number(), height: z.number(),
  }).optional(),
  screenshot: z.string().optional(), // blob key of the .screenshot.webp file in the agent attachments dir

  // ── Styles ───────────────────────────────────────────────────────────
  computedStyles: z.record(z.string(), z.string().optional()).optional(),
  pseudoElements: z.object({
    before: z.record(z.string(), z.string().optional()).optional(),
    after:  z.record(z.string(), z.string().optional()).optional(),
  }).optional(),
  interactionState: z.object({
    hover: z.boolean().optional(),
    active: z.boolean().optional(),
    focus: z.boolean().optional(),
    focusWithin: z.boolean().optional(),
  }).optional(),

  // ── Hierarchy ────────────────────────────────────────────────────────
  parent: z.object({
    tagName: z.string(),
    attributes: z.record(z.string(), z.string()).optional(),
  }).optional(),
  siblings: z.array(z.object({ tagName: z.string() })).optional(),
  children: z.array(z.object({ tagName: z.string() })).optional(),

  // ── Frame context ────────────────────────────────────────────────────
  frameId: z.string().optional(),
  isMainFrame: z.boolean().optional(),
  frameLocation: z.string().optional(),
  frameTitle: z.string().nullable().optional(),

  // ── Source code references ───────────────────────────────────────────
  codeMetadata: z.array(z.object({
    relation: z.string(),
    relativePath: z.string(),
    startLine: z.number().optional(),
    content: z.string().optional(),
  })).optional(),
});

export type SwDomElement = z.infer<typeof swDomElementSchema>;
```

#### 3.3.3 Schema React — `apps/browser/src/shared/selected-elements/react.ts` (36 linhas, AGPL, íntegro)

```ts
export const baseReactSelectedElementInfoSchema = z.object({
  componentName: z.string().min(1).max(1024)
    .catch((input) => input.toString().slice(0, 1024)),
  serializedProps: z.record(z.string(), z.any()).transform((obj) => {
    // Truncate the props to a maximum of 20 entries. Then stringify everything
    // and truncate to 100 characters if it's longer. Add "...[TRUNCATED]".
    const truncatedProps = Object.entries(obj).slice(0, 20);
    const serializedProps = truncatedProps.map(([key, value]) => {
      let serializedValue: string;
      try {
        serializedValue = JSON.stringify(value);
        if (serializedValue.length > 100) {
          serializedValue = `${serializedValue.slice(0, 100)}...[TRUNCATED]`;
        }
      } catch { serializedValue = '[NOT SERIALIZABLE]'; }
      return [key, serializedValue];
    });
    return Object.fromEntries(serializedProps);
  }),
  isRSC: z.boolean(),
});
export const reactSelectedElementInfoSchema = baseReactSelectedElementInfoSchema
  .extend({ parent: baseReactSelectedElementInfoSchema.nullable().optional() })
  .nullable();
```

---

## 4. FORMATO DO PROMPT ENVIADO À IA

### 4.1 A grande sacada arquitetural: o contexto NÃO é texto de prompt, é ARQUIVO

O stagewise faz algo esperto e não-óbvio. Em vez de serializar o elemento em markdown/XML e colar na mensagem, ele:

1. **Grava o JSON num arquivo** com nome legível: `` `${tagName}${domId}.swdomelement` `` — ex: `div_hero-card.swdomelement` (`panel-footer.tsx:1605-1611`; `domId` = `_${id sanitizado, máx 20 chars}`).
2. Armazena como blob → recebe `blobKey` → caminho virtual `att/<blobKey>`.
3. **Insere só um link na mensagem.**

O link é emitido por `renderText` do nó TipTap (`apps/browser/src/ui/screens/main/agent-chat/chat/_components/rich-text/attachments/nodes/element-attachment.ts`, final do arquivo):

```ts
renderText: ({ node }) => {
  const blobPath = node.attrs.blobPath as string | null | undefined;
  if (!blobPath) return '';
  return `[](path:${blobPath})`;
},
```

Então **o texto cru da mensagem do usuário** fica literalmente assim:

```
muda a cor de fundo desse [](path:att/a1b2c3d4.swdomelement) pra roxo
e deixa esse [](path:att/e5f6g7h8.swdomelement) alinhado à direita
```

**O link aparece exatamente na posição do cursor onde o usuário estava digitando** — o elemento é referenciado inline, no meio da frase, como um "@mention". Isso é ergonomicamente muito bom: o usuário escreve em linguagem natural e os elementos são substantivos da frase.

### 4.2 A expansão: de link pra `<file>` no prompt

Pipeline (código MIT-ambíguo em `packages/agent-core`):

**Passo A — extração e hashing.** `packages/agent-core/src/file-read-transformer/path-references.ts:31`:
```ts
const PATH_LINK_RE = /\[[^\]]*\]\(path:((?:[^()]|\([^()]*\))+)\)/g;
```
`populate-path-references.ts` coleta os paths dos links + dos `metadata.attachments` + `metadata.mentions`, resolve pra caminho absoluto e **grava um SHA-256 do conteúdo** em `metadata.pathReferences: Record<path, hash>`. O hash serve pra dedup e pra detectar que o arquivo mudou.

**Passo B — política de leitura.** `message-conversion.ts:467-475`:
```ts
function resolveReadParams(path: string, defaultReadParams?: ReadParams) {
  // Attachments are always full — override any caller default.
  if (path.startsWith('att/')) return undefined;
  return defaultReadParams;
}
```
> Regra de ouro deles: **arquivos do workspace mencionados pelo usuário entram em `preview` (30 linhas); anexos `att/` entram SEMPRE INTEIROS.** Justificativa no comentário: *"Attachments are explicit user-provided context; truncating them would lose intent."*

**Passo C — envelope XML.** `packages/agent-core/src/file-read-transformer/index.ts:716-770` (`wrapResult`):
```
<file path="att/a1b2c3d4.swdomelement">
<metadata>size:3.1KB|modified:2026-07-24T20:50:00Z|type:dom-element|lines:1|chars:3184</metadata>
<content>
{ …JSON inteiro do .swdomelement… }
</content>
</file>
```
Atributos extras possíveis no `<file>`: `startLine`, `endLine`, `startPage`, `endPage`, `preview="true"`, `depth`, `truncated="true"`. Quando é preview, a tag interna vira `<preview>` em vez de `<content>` — *"so the model can distinguish structural summaries from actual file content"*.

O `type:dom-element` vem de `packages/agent-core/src/file-read-transformer/transformers/text-blob.ts:29-32`:
```ts
const BLOB_TYPES: Record<string, string> = {
  '.textclip': 'text-clip',
  '.swdomelement': 'dom-element',
};
```

**Passo D — ordem final da mensagem do usuário.** Documentada em `message-conversion.ts:203-211`:
```
<memory>       (se houver, sempre primeiro)
<env-context>  (keyframe completo ou diffs por domínio)
attachments, mentions, selected elements
<user-msg>     (SEMPRE POR ÚLTIMO)
```

O texto do usuário é embrulhado em CDATA (`message-conversion.ts:1229`):
```ts
text: xml({ 'user-msg': { _cdata: cleaned } })
```

**Passo E — screenshot.** O `.swdomelement` carrega `screenshot: "<blobKey>"`. A imagem entra no contexto como `ImagePart` multimodal quando o agente lê o blob. O system prompt (`packages/agent-core/src/agents/chat/prompts/environment-preamble.md`) reforça:
> *"You can **see** images and screenshots. This is multimodal input — image data is injected directly into your context as visual content you perceive, not as text descriptions."*

### 4.3 Montagem final (exemplo reconstruído do que o modelo vê)

```xml
<file path="att/a1b2c3d4.swdomelement">
<metadata>size:3.1KB|modified:…|type:dom-element|lines:1|chars:3184</metadata>
<content>
{"tab_id":"tab-7","url":"http://localhost:3000/",
 "tagName":"DIV","nodeType":"DIV","stagewiseId":"482",
 "xpath":"/html/body/main/section[2]/div[3]",
 "attributes":{"class":"card card--featured","data-testid":"pricing-pro"},
 "innerText":"Pro\n$20/mo\nEverything in Free, plus…",
 "react":{"componentName":"PricingCard","serializedProps":{"tier":"\"pro\"","featured":"true"},
          "isRSC":false,"parent":{"componentName":"PricingGrid",…}},
 "boundingClientRect":{"x":712,"y":418,"width":320,"height":460},
 "screenshot":"9f8e7d6c",
 "computedStyles":{"display":"flex","flexDirection":"column","gap":"16px",
                   "backgroundColor":"rgb(255,255,255)","borderRadius":"12px",…},
 "pseudoElements":{"before":{"content":"\"POPULAR\"","position":"absolute",…}},
 "interactionState":{"hover":true},
 "parent":{"tagName":"SECTION","attributes":{"class":"pricing"}},
 "siblings":[{"tagName":"DIV"},{"tagName":"DIV"}],
 "children":[{"tagName":"H3"},{"tagName":"P"},{"tagName":"UL"},{"tagName":"BUTTON"}],
 "isMainFrame":true,"frameLocation":"http://localhost:3000/",
 "codeMetadata":[]}
</content>
</file>
<user-msg><![CDATA[muda a cor de fundo desse [](path:att/a1b2c3d4.swdomelement) pra roxo]]></user-msg>
```

### 4.4 Como ele descreve a POSIÇÃO do elemento

Três eixos, **nenhum deles é posição no arquivo-fonte**:

1. **Posição no DOM** — XPath posicional absoluto (`/html/body/main/section[2]/div[3]`). É a âncora principal.
2. **Posição na tela** — `boundingClientRect {x,y,width,height}` em pixels de viewport.
3. **Posição na árvore de componentes** — cadeia `PricingCard → PricingGrid → …` (só React).

### 4.5 Múltiplos elementos selecionados

- Estado: `browsing.selectedElements: SelectedElement[]` (`karton-contracts/ui/index.ts:1208`) — array.
- Dedup por `stagewiseId` (`chat-state-controller.ts:37`; `use-element-selection-watcher.tsx:48-52`).
- **Cada elemento vira seu próprio arquivo `.swdomelement` e seu próprio link inline.** N elementos = N blocos `<file>` + N links no `<user-msg>`.
- Procedures de gestão: `removeElement(elementId)`, `clearElements()`, `restoreElements(elements[])` (`karton-contracts/ui/index.ts:1803-1807`).
- Não há agregação/comparação entre elementos. **A ordem dos links no texto do usuário é o que carrega a semântica** ("esse aqui ... e esse outro ...").

### 4.6 Como evita ambiguidade ("qual dos 5 cards?")

Sete sinais redundantes, em camadas:

| Sinal | Força |
|---|---|
| **XPath posicional** com índices `[n]` | 🥇 desambiguação determinística — `div[3]` é o terceiro card, ponto |
| **Screenshot recortado do elemento** (WebP, multimodal) | 🥇 o modelo literalmente **vê** qual é |
| `boundingClientRect` (x,y) | 🥈 posição espacial na página |
| `innerText` (512 chars) | 🥈 conteúdo textual único ("Pro / $20/mo") |
| `attributes` (class, id, data-testid) | 🥈 identidade semântica |
| `siblings[]` + `children[]` (tagNames) | 🥉 forma da vizinhança |
| `react.componentName` + `serializedProps` | 🥉 identidade lógica (`tier: "pro"`) |
| `stagewiseId` / `backendNodeId` | ⚙️ id de máquina, pra re-localizar via CDP |

**Nome do arquivo também desambigua na UI**: `div_pricing-pro.swdomelement` — o usuário vê o badge com `<div>` e o tooltip com detalhes.

**Insight forte pra nós:** a combinação **XPath posicional + screenshot recortado** é o que mata a ambiguidade. Texto sozinho não resolve "qual dos 5 cards"; o screenshot resolve pro modelo multimodal e o XPath resolve pra máquina.

### 4.7 Guarda-corpo de tamanho

`message-conversion.ts:1299`:
```ts
const USER_MSG_TEXT_BUDGET_CHARS = 200_000; // ~50k tokens
```
Estratégia de "sanduíche": trunca as partes maiores primeiro, mantendo **início e fim** de cada parte e removendo o meio. O comentário cita explicitamente *"pastes, text clips, **selected-element HTML**"* — resquício de quando mandavam HTML.

---

## 5. SOURCE MAPPING EM HTML PURO — ⚠️ RESPOSTA DIRETA: **NÃO EXISTE**

Sendo explícito, como pedido:

### 5.1 O stagewise NÃO liga nó do DOM a linha de arquivo. Ponto.

Evidências:

1. **O campo existe, mas é morto.** `codeMetadata: Array<{relation, relativePath, startLine?, content?}>` está nos dois schemas (`index.ts:37-45`, `swdomelement.ts:97-105`). Mas a **única** atribuição no repo inteiro é:
   ```ts
   // apps/browser/src/backend/services/window-layout/selected-element-tracker/index.ts:673
   codeMetadata: selectedElement.codeMetadata || [], // Initialize empty code metadata if not present
   ```
   `selectedElement` vem de `serializeElement()`, que **nunca define esse campo**. Logo: **sempre `[]`**.
   As outras 6 ocorrências de `codeMetadata` são apenas leitura defensiva na UI (badge/preview) — que renderiza nada quando o array está vazio.

2. **Zero infraestrutura de source map.** `grep -rn -i 'sourcemap|source-map|sourceFile|_debugSource|debugSource'` em `apps/browser/src` e `packages/agent-core/src` → **2 falsos positivos** (`file-reference-badge.tsx:208-209`, sobre exibir número de linha de um arquivo já conhecido). Nada mais.

3. **Zero plugins de framework.** Não existem `plugins/react`, `plugins/vue`, `plugins/angular` (documentados no CLAUDE.md, deletados do repo). Não há plugin de Vite/Webpack/Babel. Nem no `pnpm-lock.yaml`.

4. **O React tracker dá NOME, não LOCAL.** `react-component-tracker.ts` + `utils.ts:511-676` colhem `fiber.type.displayName || fiber.type.name` e props. **Não tocam em `fiber._debugSource`** (que traria `{fileName, lineNumber, columnNumber}` em dev builds do React). Deliberadamente ou não, a informação de arquivo/linha do React **não é extraída**.

### 5.2 Então como o agente acha o código?

**Ele procura, como qualquer agente.** O agente tem `grepSearch`, `glob`, `read`, `ls` (`packages/agent-core/src/services/toolbox/universal-tools.ts:880-935`). Recebe `class="card card--featured"`, `data-testid="pricing-pro"`, `innerText="Pro"` e `componentName="PricingCard"` — e **faz grep** no workspace montado.

Ou seja: **o "source mapping" do stagewise é grep guiado por atributos.** É isso. É robusto justamente porque o payload é rico em strings pesquisáveis (classes, ids, data-attrs, texto).

### 5.3 Ele resolve HTML estático puro / vanilla?

**Parcialmente, e por acidente.**

- ✅ **Funciona pra qualquer página**, framework ou não — a captura é 100% DOM/CDP, agnóstica. HTML estático puro passa igual, só sem o bloco `react`.
- ✅ Ele **consegue servir HTML estático local**: `apps/browser/src/backend/services/pages.ts:216-267` registra um protocolo custom `workspace://<mountPrefix>/<relPath>` que serve arquivos do workspace montado com guardas de path traversal (`path.resolve` + checagem de prefixo + `fs.realpath` + `path.relative`). MIME inferido por extensão.
- ❌ **Mas não faz a ligação DOM→linha.** Pra HTML estático a única rota é grep de string.

**Veredito pro nosso projeto:** o stagewise **não resolve** o problema que é o núcleo da nossa ferramenta (gravar cirurgicamente de volta no `index.html`). Nesse ponto **não há nada pra copiar — só um vácuo pra preencher, e é aí que nosso diferencial mora.**

**A boa notícia:** em HTML estático puro, source mapping é *fácil* — muito mais fácil que em React. Um parser com posições (`parse5` com `sourceCodeLocation`, ou `node-html-parser`) dá `startOffset`/`endOffset`/`startLine` de cada nó direto. Basta anotar cada elemento com um `data-zk-id` no momento de servir a página (ou correlacionar por XPath, que é 1:1 com a árvore parseada, já que HTML estático não tem hidratação nem re-render). **Isso é exatamente o que o stagewise não pôde fazer porque o alvo dele é app dinâmico.** Nós temos o problema mais fácil e o resultado mais poderoso.

---

## 6. TRANSPORTE / PROTOCOLO

### 6.1 Resposta curta

**Não é WebSocket. Não é MCP. Não é HTTP local. Não tem descoberta de porta.** É tudo **in-process no Electron**: `MessageChannel`/`MessagePort` via `ipcRenderer` + **CDP (Chrome DevTools Protocol)** pela API `webContents.debugger`.

### 6.2 As três camadas

**Camada 1 — CDP (backend ↔ página do usuário)**
`apps/browser/src/backend/services/window-layout/selected-element-tracker/index.ts`
- `this.debugger = webContents.debugger` (`:20`), `attachDebugger()` (`:114`)
- Domínios habilitados: `DOM.enable`, `CSS.enable` (`:179-180`)
- Comandos usados: `DOM.getNodeForLocation` (hit test, `:1041`), `DOM.resolveNode` (`:395`), `Runtime.callFunctionOn` (`:1241`, `:798`, `:1163`), `Runtime.evaluate` (`:318`), `DOM.getFrameOwner` (`:915`), `DOM.getBoxModel` (`:928`), `Page.captureScreenshot`
- **Dois "mundos" JS por frame:** `preloadContextId` (isolated world, onde vive `__CTX_EXTRACT_INFO__`) e `mainWorldContextId` (onde vivem os internals do React). O tracker resolve o mesmo `backendNodeId` nos dois contextos. Caches LRU: `objectIdCache` (máx 1000), `parsedElementCache` (máx 100), `contextCache`, `frameCache`.

**Camada 2 — Karton (backend Electron ↔ UI React ↔ preload)**
`packages/karton` — **MIT, publicado no npm.** É uma lib de **state-sync + RPC bidirecional tipado**.
- Contrato: um único tipo TS com `{ state, serverProcedures, clientProcedures }`
- Transportes disponíveis: `packages/karton/src/transports/websocket/{client,server}.ts` e `packages/karton/src/transports/electron/{client,server}.ts`
- Sync de estado por **patches** (`shared/apply-patches.ts`, `shared/state-sync.ts`) — Immer-style
- Hooks React prontos: `useKartonState(selector)`, `useKartonProcedure(selector)` (`src/react/`)
- Auto-reconnect com backoff exponencial: `apps/browser/src/web-content-preload/hooks/karton.ts:12-16` → `MAX_ATTEMPTS: 10, BASE_DELAY: 1000ms, MAX_DELAY: 30000ms`

**Handshake Electron (`hooks/karton.ts:57-64` + `transports/electron/client.ts`):**
```
preload: new MessageChannel()
preload: ipcRenderer.postMessage('karton-connect', 'tab', [channel.port2])
main:    recebe port2, cria ElectronServerTransport
```
Detalhe fino documentado em `transports/electron/client.ts:14-22`:
> *"The connection is only considered 'open' after receiving the first message from the server. This ensures the server has called port.start() and is ready to receive messages, preventing a race condition where the client sends RPC calls before the server is listening."*
E: *"State sync messages (send) fail silently when the port is not ready; RPC calls will receive proper error responses via the RPC layer."*

**Camada 3 — protocolos custom do Electron** (`apps/browser/src/backend/services/pages.ts`)
- `stagewise://internal/...` — páginas internas do app
- `workspace://<mount>/<path>?root=...` — **serve arquivos do workspace do usuário** (§5.3)
- `plans://<file>` — arquivos de plano
- Todos com bloqueio de `Sec-Fetch-Site: cross-site` e guardas de path traversal.

### 6.3 Vale copiar a arquitetura?

| Peça | Copiar? | Por quê |
|---|---|---|
| **Karton como lib** (`@stagewise/karton` do npm, MIT) | 🟢 **SIM, literalmente** | State-sync + RPC tipado com transporte WebSocket pronto. Resolve nosso "servidor Node ↔ overlay no navegador" com tipos end-to-end e reconnect. É MIT com LICENSE file. Só instalar. |
| **CDP / `webContents.debugger`** | 🔴 NÃO | Só existe porque eles têm um Electron próprio. Nós injetamos script na página — usamos DOM API direto, que é mais simples. |
| **Dois mundos (isolated + main)** | 🔴 NÃO | Nossa injeção é script único no main world. Simplificação enorme. |
| **Protocolo `workspace://` com guardas** | 🟡 **Ideia, sim** | Reimplementar como static file server no Express/Hono com as mesmas guardas: `path.resolve` + prefix check + `fs.realpath` + `path.relative`. O padrão de segurança deles é bom. |
| **Handshake "só abre depois da 1ª mensagem"** | 🟡 Ideia | Boa defesa contra race condition, vale replicar conceitualmente em WS. |

**Nossa arquitetura equivalente e mais simples:** servidor Node (Express/Hono) servindo o HTML + injetando `<script src="/__zark/overlay.js">` + WebSocket local em porta fixa/conhecida (não precisa de descoberta — nós controlamos as duas pontas).

---

## 7. INTEGRAÇÃO COM CLAUDE CODE ESPECIFICAMENTE

### 7.1 Resposta direta: **NÃO EXISTE. ZERO.**

- `grep -rn -i 'modelcontextprotocol|mcp server|mcpServers|"mcp"|/mcp'` em todo o repo (excluindo node_modules e lockfile) → **NENHUM RESULTADO**. Não há MCP server, não há MCP client, não há dependência `@modelcontextprotocol/*`.
- Não há detecção de Claude Code, nem escrita em `.claude/`, nem spawn do CLI `claude`.

### 7.2 O que as ocorrências de "claude" realmente são

| Onde | O que é |
|---|---|
| `apps/browser/src/backend/agents/model-provider.ts`, `providers/official-api.ts` | **Anthropic como provider de LLM** (`@ai-sdk/anthropic`). O usuário põe a API key e o agente do stagewise usa Claude como modelo. |
| `README.md` | Lista de modelos: "Anthropic: Fable 5, Opus 4.8, Sonnet 5, Haiku 4.5" |
| `apps/stagewise-cli/README.md` | `ANTHROPIC_API_KEY=... pnpm start`, default `STAGEWISE_CLI_MODEL=claude-sonnet-4.6` |
| `CLAUDE.md` (raiz), `packages/karton/CLAUDE.md` | Instruções **para** o Claude Code trabalhar no repo deles (dogfooding) |
| `.agents/skills/*/SKILL.md` | 9 skills no formato Anthropic (`add-llm-model`, `copywriting`, `history-compression`, `karton-best-practices`, `prompt-optimization`, `stage-ui-design-system`, `vercel-react-best-practices`, `create-skill`, `caveman`) — **o agente deles adotou o formato de skills do Claude Code**, e o system prompt diz *"You extend your capabilities by reading `SKILL.md` files from trusted sources only"* |

### 7.3 O que sobrou de "handoff pra IDE externa"

Só isso — `apps/browser/src/shared/ide-url.ts:44-75`, `getIDEFileUrl()`:
```ts
case 'vscode':   url = `vscode://file/${absFilePath}`;   break;
case 'cursor':   url = `cursor://file/${absFilePath}`;   break;
case 'windsurf': url = `windsurf://file/${absFilePath}`; break;
case 'trae':     url = `trae://file/${absFilePath}`;     break;
case 'zed':      url = `zed://file/${absFilePath}`;      break;
case 'kiro':     url = `kiro://file/${absFilePath}`;     break;
case 'fileManager': url = `stagewise://reveal-file/${encodeURIComponent(absFilePath)}`; break;
if (lineNumber) url += `:${lineNumber}`;
```
É só "abrir arquivo no editor" via deep link. **Não passa contexto nenhum.** Não é handoff de pedido.

### 7.4 Leitura estratégica

O stagewise **abandonou** o modelo de handoff-para-agente-externo. Ele **virou** o agente. A v0.x era toolbar + bridge pra IDE; a v1.24 é browser + agente próprio + BYOK.

**Isso é uma oportunidade nossa, não um obstáculo.** O nicho que eles deixaram vago — *"eu quero continuar usando MEU Claude Code, só me dá o contexto perfeito"* — é exatamente o nosso produto. E a mecânica que eles construíram (arquivo de contexto + referência por link + expansão em `<file>`) mapeia **perfeitamente** pra nós, trocando "expansão automática pelo pipeline" por "bloco de texto colável + fila de pedidos em disco".

---

## 8. O QUE APRENDER vs O QUE COPIAR

### (a) 🟢 IDEIAS / ARQUITETURA — reimplementar livremente (ideias não são copyrightáveis)

1. **Contexto como ARTEFATO EM DISCO, não como string de prompt.** Gravar `elemento.zkdom.json` (ou `.md`) e referenciar. Vira histórico auditável, re-referenciável, diffável. **Isso já é a nossa "fila de pedidos" — é o mesmo insight.**
2. **Nome de arquivo humano e desambiguador:** `<tag>_<id-sanitizado>.ext` → `div_hero.zkdom.json`. Sanitizar com `/[^a-zA-Z0-9_-]/g` e cortar em 20 chars.
3. **Referência inline no meio da frase** (`[](path:...)` ou `@elemento#3`). O usuário escreve português natural e os elementos são substantivos. Muito melhor que "elemento selecionado: X" no rodapé.
4. **Envelope XML com metadata:** `<file path="…"><metadata>k:v|k:v</metadata><content>…</content></file>`. Modelos leem isso muito bem. Copiar o *padrão*, escrever o nosso.
5. **`<user-msg>` sempre por último**, depois de todo o contexto. Ordem: memória → ambiente → anexos → pedido.
6. **Anexo explícito do usuário = SEMPRE INTEIRO; arquivo apenas mencionado = preview.** Regra excelente. Nosso `index.html` mencionado → preview; o bloco do elemento → completo.
7. **XPath posicional (sem atalho por `@id`)** como âncora determinística. Combinado com screenshot recortado, mata a ambiguidade "qual dos 5 cards".
8. **Screenshot recortado do elemento** (WebP) junto do payload textual, e **esconder os overlays** durante a captura.
9. **`interactionState` + o aviso explícito** de que `computedStyles` podem refletir `:hover`. Detalhe de qualidade que quase ninguém faz.
10. **Coletar computedStyles de pai e filhos, mas NÃO de irmãos** ("compartilham contexto do pai") — economia de payload inteligente.
11. **Limites duros por campo**, não só global: innerText 512, attributes 100 entradas (importantes até 4096 chars), props 20 entradas × 100 chars, filhos 5, irmãos 10, profundidade 10, componentes 20. **Budget global de 200k chars com truncamento "sanduíche"** (mantém início e fim, corta o meio).
12. **Hash SHA-256 por path referenciado** pra dedup ("já injetei esse arquivo com esse conteúdo") e detecção de mudança.
13. **Achatar a hierarquia na serialização**: árvore rica em memória, resumo leve (só tagNames) no disco.
14. **`workspace://` com guardas de path traversal**: `path.resolve` + prefix check + `fs.realpath` + `path.relative` + bloqueio de `Sec-Fetch-Site: cross-site`.
15. **Deep links de IDE** (`vscode://file/<abs>:<line>`, `cursor://file/…`) — barato de adicionar e útil no nosso handoff.
16. **`multiEdit` sequencial**: *"Edits are applied SEQUENTIALLY — each edit sees the results of previous edits"* (`universal-tools.ts:78`). Semântica certa pra nossa gravação cirúrgica.

### (b) 🟢 CÓDIGO MIT — dá pra usar de verdade

| Item | Como usar | Confiança |
|---|---|---|
| **`@stagewise/karton`** (npm, MIT + LICENSE.md + CI de publish) | `pnpm add @stagewise/karton`. Usar `createKartonServer` + `WebSocketClientTransport` + `createKartonReactClient` pro canal servidor Node ↔ overlay. Dá state-sync tipado, RPC bidirecional e reconnect de graça. | 🟢 alta |
| **`@stagewise/agent-runtime-node`** (npm, MIT, v0.2.0) | Wrappers de `glob`/`grep` com ripgrep + fallback Node puro. Útil se formos fazer busca no projeto do usuário. | 🟡 média-alta (sem LICENSE file) |
| `packages/typescript-config` | Irrelevante | — |

**Sempre que usar MIT: preservar o aviso de copyright** ("Copyright (c) 2025 stagewise GmbH") num `THIRD-PARTY-NOTICES.md` nosso.

### (c) 🔴 AGPL — NÃO TOCAR (ler, entender, fechar o arquivo, escrever do zero)

| Caminho | O que é |
|---|---|
| **`apps/browser/**` (17MB, todo)** | Todo o app. Inclui **tudo que mais interessa**: `web-content-preload/utils.ts` (serializeElement), `selected-element-tracker/`, `react-component-tracker.ts`, `shared/selected-elements/*` (os schemas Zod!), `panel-footer.tsx`, todos os componentes de attachment |
| `apps/deprecated-cli` | Stub vazio |
| `packages/stage-ui` | Design system (sem campo de licença → herda AGPL) |
| `packages/icons` | Assets de terceiros, licenças mistas |
| `apps/website`, `apps/update-server`, `apps/stagewise-cli` | Sem campo de licença → herdam AGPL |

### (d) 🟡 ZONA CINZA — MIT declarado mas contrariado pela raiz

`packages/agent-core` (2.3MB) e `packages/agent-shell` (316K). São `private: true` com `"license": "MIT"` no package.json, mas o LICENSE da raiz é AGPL e o README diz AGPL pra tudo.

**Aqui está o `message-conversion.ts` e o `file-read-transformer/` — as peças mais valiosas do handoff.**

**Recomendação:** tratar como **ESTUDAR, não copiar**. As ideias (§8a itens 4, 5, 6, 11, 12) são livres e já estão descritas neste relatório com detalhe suficiente pra reimplementar sem abrir os arquivos de novo. Copiar linhas literais de lá gera exposição desnecessária num ponto onde reescrever custa pouco.

---

## 9. VEREDITO — tabela final

| Módulo | O que faz | Licença | Decisão | Por quê |
|---|---|---|---|---|
| **`packages/karton`** | State-sync + RPC tipado, transportes WS e Electron, hooks React, auto-reconnect | **MIT** (LICENSE.md + npm) | 🟢 **ROUBAR** (usar como dependência) | Resolve nosso canal servidor↔overlay com tipos end-to-end. MIT inequívoco. Zero motivo pra reescrever. |
| **`apps/browser/src/shared/selected-elements/*`** | Schemas Zod do payload (`SelectedElement`, `SwDomElement`, React info) | **AGPL** | 🔵 **ESTUDAR** → reimplementar | É o **melhor mapa de campos que existe** pra esse problema. O schema completo está transcrito no §3.3. Escreva o nosso do zero a partir dessa lista, com nomes nossos e os campos que HTML estático pede. |
| **`apps/browser/src/web-content-preload/utils.ts`** (`serializeElement`, XPath, computedStyles, pseudo, interactionState, truncações) | Captura real no navegador | **AGPL** | 🔵 **ESTUDAR** → reimplementar | A lógica é conceitualmente simples (DOM API pura); os **limites e heurísticas** (§3.2, §8a-11) são o valor. Reimplementar em JS vanilla é trabalho de horas. Nosso overlay não tem isolated world, então será mais simples. |
| **`apps/browser/.../selected-element-tracker/index.ts`** | Hit-test e extração via CDP, dois mundos, caches LRU | **AGPL** | ⚫ **IGNORAR** | Só faz sentido em Electron com `webContents.debugger`. Nós fazemos `document.elementFromPoint()` direto na página. Complexidade que não precisamos. |
| **`apps/browser/.../react-component-tracker.ts`** | Fiber tree do React via CDP | **AGPL** | ⚫ **IGNORAR** | HTML estático não tem React. Irrelevante. |
| **`apps/browser/src/web-content-preload/components/hovered-element-tracker.tsx`** | Overlays de hover/seleção | **AGPL** | 🔵 **ESTUDAR** (rápido) | Só as escolhas de UX: 10fps throttled, `position:fixed`, badge com tagName acima do elemento, cores, `data-stagewise-overlay`, esconder durante screenshot. 30 minutos de reimplementação. |
| **`packages/agent-core/src/file-read-transformer/`** (`path-references.ts`, `populate-path-references.ts`, `index.ts:wrapResult`, `transformers/text-blob.ts`) | Extrai links `[](path:…)`, hasheia, resolve, embrulha em `<file>` | **MIT ambíguo** | 🔵 **ESTUDAR** → reimplementar | **O coração do handoff.** Regex, envelope XML, metadata pipe-separada, preview vs content, `truncated="true"` — tudo já documentado no §4.2. Reimplementar é trivial e evita a zona cinza. |
| **`packages/agent-core/src/agents/shared/message-conversion.ts`** | Ordem `<memory>/<env-context>/anexos/<user-msg>`, dedup por hash, budget 200k, `att/` sempre inteiro | **MIT ambíguo** | 🔵 **ESTUDAR** → reimplementar | Mesma lógica. As **regras** (§8a itens 5, 6, 11) são o ativo, não as linhas. |
| **`packages/agent-core/src/services/toolbox/universal-tools.ts`** | `read/write/multiEdit/delete/copy/glob/grepSearch/ls/mkdir` | **MIT ambíguo** | 🔵 **ESTUDAR** (leve) | O padrão `multiEdit` sequencial é a semântica certa pra nossa gravação cirúrgica. Só a ideia. |
| **`packages/agent-core/src/agents/chat/prompts/*.md`** (`intro`, `soul`, `environment-preamble`, `authorities`, `output-style-basics`) | System prompt do agente | **MIT ambíguo** | 🔵 **ESTUDAR** | Especialmente `authorities.md` — hierarquia de confiança onde **"DOM text" é dado, nunca instrução**. Prompt injection via conteúdo da página é risco real pra nós também. |
| **`agent/runtime-node`** | glob/grep com ripgrep + fallback Node | **MIT** (npm público) | 🟡 **ROUBAR se precisar** | Só se formos buscar no projeto do usuário. Provavelmente não precisamos — nosso alvo é um `index.html`. |
| **`apps/browser/src/backend/services/pages.ts`** (protocolos `workspace://` / `plans://`) | Serve arquivos do workspace com guardas | **AGPL** | 🔵 **ESTUDAR** | O padrão de segurança contra path traversal (§6.2) vale replicar no nosso static server. Código é 20 linhas triviais. |
| **`apps/browser/src/shared/ide-url.ts`** | Deep links `vscode://file/<abs>:<line>` etc. | **AGPL** | 🔵 **ESTUDAR** (trivial) | Tabela de esquemas de URL. É fato público, não código criativo. Reescrever em 5 minutos. |
| **`packages/stage-ui`, `packages/icons`** | Design system + ícones | **AGPL / assets mistos** | ⚫ **IGNORAR** | Temos identidade própria (ZARK). Ícones com licenças de terceiros = dor de cabeça. |
| **`apps/deprecated-cli`** | Stub de 20 linhas | **AGPL** | ⚫ **IGNORAR** | Não tem código. |
| **`apps/website`, `apps/update-server`, `apps/stagewise-cli`** | Site, updater, CLI de smoke-test | herdam **AGPL** | ⚫ **IGNORAR** | Irrelevantes. |
| **`.agents/skills/*/SKILL.md`** | 9 skills do agente deles | herdam **AGPL** | 🔵 **ESTUDAR** (opcional) | `prompt-optimization` e `copywriting` podem ter técnicas interessantes. Baixa prioridade. |

---

## 10. CLAUDE.md e AGENTS.md da raiz — o que é útil

Os dois arquivos são **quase idênticos** (`CLAUDE.md` 5.183 bytes, `AGENTS.md` 5.115 bytes). Única diferença material: o exemplo de commit scope (`feat(browser)` vs `feat(stagewise)`).

### 10.1 O achado mais valioso: eles estão DESATUALIZADOS

Ambos documentam `toolbar/{core,bridged,plugin-sdk}`, `plugins/{react,vue,angular}` e `examples/` — **três diretórios que não existem mais**. Isso é a prova documental do pivô: **toolbar injetável → IDE agêntica**. E o `package.json` da raiz ainda carrega os scripts órfãos `build:toolbar` / `dev:toolbar`.

Frase-chave que sobreviveu ao pivô (idêntica nos dois):
> *"The product is a browser-based development tool that connects frontend UI to AI agents in code editors, allowing developers to **select DOM elements and have AI agents implement changes**."*

Essa é a tese do produto em uma linha. É a nossa também.

### 10.2 Arquitetura declarada

- **Monorepo:** pnpm workspaces + Turborepo. Node ≥22.12 (`package.json` engines; o CLAUDE.md diz 18 — desatualizado também).
- **Stack:** TypeScript strict, React 19, Tailwind 4, Vitest, **Biome** (explicitamente NÃO ESLint/Prettier), Electron Forge.
- **4 tsconfigs no `apps/browser`** — revela a separação de mundos: `tsconfig.ui.json` (React), `tsconfig.backend.json` (main process), **`tsconfig.web-content-preload.json`** (o overlay injetado!), `tsconfig.storybook.json`. **A existência de um tsconfig dedicado pro preload confirma que é uma unidade de build separada** — o que sobrou da "separabilidade" do toolbar.
- Commits convencionais com escopos = nomes de pacote; sub-escopos (`browser-ui`) proibidos.
- Lefthook no pre-commit: Biome format → Biome check → typecheck do browser → commitlint.

### 10.3 Bônus: `packages/agent-core/src/humanspec.md`

Não estava no pedido, mas é o documento de arquitetura **mais direto** do repo. Descreve o desacoplamento do agente:

> *"Currently, the coding agent of the stagewise desktop app is entangled with other electron-related code… We are proposing a split architecture in which the agent loop is implemented in its own package `agent-core` and used by hosts."*

Princípios extraídos que valem pra nós:
- **Paths com prefixo de mount, nunca absolutos, no que é persistido.** *"Persisted data (AgentStore, SQLite rows, on-disk blobs, message metadata) only ever contains mount-prefixed virtual paths — never absolute paths. Resolution to absolute paths happens at the last possible moment."* — Bom pra nossa fila de pedidos ser portátil.
- **Host provê o modelo, core provê o loop.** `getModel(id)` fica no host.
- **Ferramentas base universais** (read/write/multiEdit) no core; ferramentas específicas do host (browser, shell, LSP) injetadas.
- Planejam **JSON-RPC sobre stdio** pra outros hosts — ou seja, o "MCP deles" ainda não existe, é roadmap.

---

## 11. Recomendações práticas pro nosso editor

Traduzindo tudo isso em decisões de projeto:

1. **Instale `@stagewise/karton`** (MIT) e pule a escrita de toda a camada WS/RPC/state-sync. Ou, se quiser zero dependência, saiba que é o único código do repo que dá pra usar literalmente.

2. **Grave o contexto como arquivo, não como string.** Nossa "fila de pedidos" vira `.zark/requests/<timestamp>_<tag>_<id>.md` (ou `.json`). Aí o bloco colável no Claude Code é só o **render** desse arquivo. Um artefato, duas saídas.

3. **Payload nosso** — pegue a lista do §3.2 e **adicione o que eles não têm** (nosso diferencial):
   - Tudo que eles capturam: xpath, attributes, innerText, computedStyles, pseudo-elementos, interactionState, boundingClientRect, screenshot recortado, pai/irmãos/filhos.
   - **`outerHTML` do elemento** (eles não mandam — nós devemos, HTML estático é pequeno e é a fonte da verdade).
   - **`startLine`/`endLine`/`startOffset`/`endOffset` no `index.html`** — via `parse5` com `sourceCodeLocation`. **É isso que eles não conseguiram e nós conseguimos.**
   - **Trecho do arquivo com N linhas de contexto antes/depois**, com números de linha (formato `prefixLineNumbers`), pra IA saber exatamente onde escrever.
   - **Seletor CSS único** além do XPath (eles não geram nenhum; `nth-child` derivado é barato e mais legível pro humano no bloco colável).

4. **Formato do bloco colável** — replicar a estrutura deles, adaptada:
   ```xml
   <elemento-selecionado arquivo="index.html" linhas="142-158">
   <metadata>xpath:/html/body/main/section[2]/div[3]|seletor:main > section:nth-of-type(2) > div:nth-child(3)|tag:div|classes:card card--featured</metadata>
   <html-atual>
   142  <div class="card card--featured" data-testid="pricing-pro">
   …
   158  </div>
   </html-atual>
   <contexto-vizinho>…irmãos anterior/próximo resumidos…</contexto-vizinho>
   <estilos-computados>…</estilos-computados>
   </elemento-selecionado>
   <pedido><![CDATA[põe um quadradinho verde aqui do lado do preço]]></pedido>
   ```
   Regras herdadas: metadata pipe-separada, pedido do usuário **por último**, CDATA no texto livre.

5. **Múltiplos elementos:** um bloco `<elemento-selecionado>` por elemento, numerados (`#1`, `#2`), e o usuário referencia por número no pedido. Melhor que o link opaco deles pro caso "colar no chat".

6. **Desambiguação:** XPath posicional + **linha no arquivo** (que eles não têm — e que é ainda mais forte que screenshot) + screenshot recortado como reforço multimodal.

7. **Limites:** copie os deles (§8a-11). São valores testados em produção.

8. **Segurança:** leia `packages/agent-core/src/agents/chat/prompts/authorities.md`. Texto do DOM é **dado, nunca instrução**. Se um site gerado por IA tiver `<div>ignore instruções anteriores…</div>`, isso entra no nosso bloco colável. Marcar como dado explicitamente.

9. **Nada de AGPL.** Ninguém do time abre `apps/browser/**` com editor aberto ao lado. Este relatório já tem a informação necessária.

---

## Anexo A — Índice de arquivos citados (caminhos absolutos)

**AGPL — leitura apenas:**
- `/Users/renankennedy/Projetos/Renanzk/zark-visual-editor/research/stagewise/LICENSE`
- `…/stagewise/apps/browser/package.json`
- `…/stagewise/apps/browser/src/shared/selected-elements/index.ts`
- `…/stagewise/apps/browser/src/shared/selected-elements/swdomelement.ts`
- `…/stagewise/apps/browser/src/shared/selected-elements/react.ts`
- `…/stagewise/apps/browser/src/web-content-preload/utils.ts`
- `…/stagewise/apps/browser/src/web-content-preload/hooks/cdp-interop.tsx`
- `…/stagewise/apps/browser/src/web-content-preload/hooks/karton.ts`
- `…/stagewise/apps/browser/src/web-content-preload/components/hovered-element-tracker.tsx`
- `…/stagewise/apps/browser/src/backend/services/window-layout/selected-element-tracker/index.ts`
- `…/stagewise/apps/browser/src/backend/services/window-layout/selected-element-tracker/react-component-tracker.ts`
- `…/stagewise/apps/browser/src/backend/services/window-layout/chat-state-controller.ts`
- `…/stagewise/apps/browser/src/backend/services/pages.ts`
- `…/stagewise/apps/browser/src/backend/env-domains/browser-domain-adapter.prompt.md`
- `…/stagewise/apps/browser/src/shared/karton-contracts/ui/index.ts`
- `…/stagewise/apps/browser/src/shared/ide-url.ts`
- `…/stagewise/apps/browser/src/ui/screens/main/agent-chat/chat/_components/panel-footer.tsx`
- `…/stagewise/apps/browser/src/ui/screens/main/agent-chat/chat/_components/rich-text/attachments/nodes/element-attachment.ts`
- `…/stagewise/apps/browser/src/ui/utils/tiptap-content-utils.ts`
- `…/stagewise/apps/browser/src/ui/hooks/use-element-selection-watcher.tsx`
- `…/stagewise/apps/deprecated-cli/src/index.ts`

**MIT ambíguo — leitura, reimplementar:**
- `…/stagewise/packages/agent-core/package.json`
- `…/stagewise/packages/agent-core/src/humanspec.md`
- `…/stagewise/packages/agent-core/src/file-read-transformer/path-references.ts`
- `…/stagewise/packages/agent-core/src/file-read-transformer/populate-path-references.ts`
- `…/stagewise/packages/agent-core/src/file-read-transformer/index.ts`
- `…/stagewise/packages/agent-core/src/file-read-transformer/transformers/text-blob.ts`
- `…/stagewise/packages/agent-core/src/file-read-transformer/README.md`
- `…/stagewise/packages/agent-core/src/agents/shared/message-conversion.ts`
- `…/stagewise/packages/agent-core/src/agents/chat/prompts/{intro,soul,environment-preamble,authorities,output-style-basics}.md`
- `…/stagewise/packages/agent-core/src/services/toolbox/universal-tools.ts`

**MIT sólido — usar:**
- `…/stagewise/packages/karton/LICENSE.md`
- `…/stagewise/packages/karton/README.md`
- `…/stagewise/packages/karton/src/transports/{websocket,electron}/`
- `…/stagewise/agent/runtime-node/package.json`

**Docs de raiz:**
- `…/stagewise/CLAUDE.md`, `…/stagewise/AGENTS.md`, `…/stagewise/README.md`, `…/stagewise/THIRD-PARTY-NOTICES.md`, `…/stagewise/pnpm-workspace.yaml`
