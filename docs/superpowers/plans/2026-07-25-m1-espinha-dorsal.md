# ZARK Pincel — M1 (espinha dorsal) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provar o pipeline inteiro de write-back cirúrgico com um único controle (`font-size`): clicar num elemento no Chrome, mudar o tamanho da fonte em largura mobile, e ver a mudança gravada dentro do `@media` correto do arquivo fonte, sem estragar mais nada.

**Architecture:** Servidor Node local lê o HTML com `parse5` (com localização de origem) e o `<style>` com `postcss` (só como leitor de offsets). Serve uma cópia carimbada em memória com `data-zk-id` e `window.__ZK_RULES`; o disco nunca vê o carimbo. O overlay no navegador resolve a cascata com `el.matches()` e envia patches; o servidor decide onde gravar, aplica tudo num único `MagicString` sobre o texto original e escreve atomicamente com guarda de `sha`.

**Tech Stack:** TypeScript (ESM, Node ≥20), `parse5`, `parse5-htmlparser2-tree-adapter`, `postcss`, `magic-string`, `css-select`, `specificity`, `chokidar`, `ws`. Testes com `vitest` + `happy-dom`.

**Spec:** [`../specs/2026-07-25-editor-visual-html-design.md`](../specs/2026-07-25-editor-visual-html-design.md)
**Pesquisa:** 4 relatórios internos + 13 POCs executados. Síntese pública em [`POR-QUE-ASSIM.md`](../../POR-QUE-ASSIM.md).

## Global Constraints

Estas regras valem para **toda** task. Violação = task rejeitada.

- **`postcss` `source.end.offset` é EXCLUSIVO.** `css.slice(start.offset, end.offset)` devolve o nó exato. Nunca somar `+1`.
- **A última declaração de uma regra pode não ter `;`.** Sempre checar antes de acrescentar outra.
- **Nunca `!important`.** Nunca empilhar seletor artificialmente para ganhar especificidade.
- **Nunca achatar valor herdado.** Editar no mobile grava dentro do `@media`; o valor do desktop fica intacto.
- **Nunca converter notação de cor.** `var(--lava)` permanece `var(--lava)`.
- **Nunca gerar `position:absolute`** a partir de gesto de layout.
- **O carimbo `data-zk-id` nunca vai ao disco.** Existe só na cópia servida em memória.
- **Escrita é atômica:** arquivo temporário + `rename`. Nunca escrever direto no destino.
- **Toda escrita é seguida de reparse do CSS.** Falhou o reparse, falhou a task.
- **Proibido usar os nomes "VisBug" ou "Google"** em nome de pacote, produto, classe ou namespace (Apache-2.0 §6).
- Versões exatas: `parse5@8.0.1`, `parse5-htmlparser2-tree-adapter@8.0.1`, `magic-string@1.1.0`, `postcss@8.5.23`, `css-select@7.0.0`, `chokidar@^4`.
- **Não usar a biblioteca `specificity`.** O cálculo de especificidade é próprio, implementado na Task 11, porque o cliente precisa de um número comparável e não do vetor.
- Idioma: **superfície de API exportada** (funções, classes, tipos, interfaces, campos públicos) em **inglês**, sem exceção. Variáveis locais podem ser português ou inglês — o projeto é de um falante de português trabalhando sozinho, e forçar tradução de variável local não paga o custo. Mensagens de UI, logs ao usuário, comentários e mensagens de commit em **português**.
  *(Regra ajustada durante a execução, em 2026-07-25, para descrever o que o código já fazia: a versão anterior exigia todos os identificadores em inglês e era violada pelo próprio plano desde a Task 6, enquanto os 28 identificadores exportados estavam 100% em inglês.)*

---

### Task 1: Esqueleto do projeto e fixtures

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `test/fixtures/minimo.html`
- Create: `test/fixtures/landing.html` (cópia de `zark-ensaios-landing/index.html`)
- Create: `test/fixtures.test.ts`

**Interfaces:**
- Consumes: nada.
- Produces: `test/fixtures/minimo.html` e `test/fixtures/landing.html` como corpus de todas as tasks seguintes. `npm test` roda `vitest`.

- [ ] **Step 1: Criar o repositório e o `package.json`**

```bash
cd /Users/renankennedy/Projetos/Renanzk/zark-visual-editor
git init
```

`package.json`:

```json
{
  "name": "zark-pincel",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20" },
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "chokidar": "^4.0.3",
    "css-select": "7.0.0",
    "magic-string": "1.1.0",
    "parse5": "8.0.1",
    "parse5-htmlparser2-tree-adapter": "8.0.1",
    "postcss": "8.5.23",
    "ws": "^8.18.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "@types/ws": "^8.5.13",
    "happy-dom": "^15.0.0",
    "typescript": "^5.6.0",
    "vitest": "^2.1.0"
  }
}
```

- [ ] **Step 2: Criar `tsconfig.json` e `vitest.config.ts`**

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "test/**/*.ts"]
}
```

`vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    environmentMatchGlobs: [['test/client/**', 'happy-dom']],
  },
})
```

`.gitignore`:

```
node_modules/
dist/
research/*/node_modules/
.zark-pincel/
```

- [ ] **Step 3: Criar os fixtures**

`test/fixtures/minimo.html` — fixture controlado, com os quatro casos que o motor precisa tratar:

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <style>
    :root { --lava: #F56F10; }
    .titulo {
      font-family: sans-serif;
      font-size: clamp(2rem, 5vw, 4rem);
      color: var(--lava);
    }
    .chip { display: inline-block; padding: 4px 8px }
    .card { border: 1px solid #ccc; }
    @media (max-width: 900px) {
      .titulo { letter-spacing: -0.02em; }
    }
    @media (max-width: 600px) {
      .titulo { line-height: 1.1; }
    }
  </style>
</head>
<body>
  <h1 class="titulo">Olá</h1>
  <span class="chip">um</span>
  <span class="chip">dois</span>
  <div class="card">a</div>
  <div class="card">b</div>
</body>
</html>
```

Notas sobre o fixture, que existem de propósito:
- `.titulo` é multilinha e tem `clamp()` — testa "não achatar herdado".
- `.chip` é regra de uma linha e **a última declaração não tem `;`** — testa a armadilha do ponto e vírgula.
- `.card` bate em 2 elementos — testa a contagem de alvos.
- Dois `@media` com `max-width` decrescente — o arquivo é desktop-first.

Copiar o arquivo real:

```bash
cp /Users/renankennedy/Projetos/Renanzk/zark-ensaios-landing/index.html \
   /Users/renankennedy/Projetos/Renanzk/zark-visual-editor/test/fixtures/landing.html
```

- [ ] **Step 4: Escrever o teste que falha**

`test/fixtures.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8')

describe('fixtures', () => {
  it('minimo.html tem os quatro casos que o motor precisa tratar', () => {
    const html = read('minimo.html')
    expect(html).toContain('clamp(2rem, 5vw, 4rem)')
    expect(html).toContain('padding: 4px 8px }')      // sem ; final
    expect((html.match(/class="card"/g) ?? []).length).toBe(2)
    expect((html.match(/@media/g) ?? []).length).toBe(2)
  })

  it('landing.html é o arquivo real e é desktop-first', () => {
    const html = read('landing.html')
    expect(html.split('\n').length).toBeGreaterThan(500)
    expect((html.match(/<style/g) ?? []).length).toBe(1)
    expect(html).toContain('@media (max-width: 760px)')
  })
})
```

- [ ] **Step 5: Instalar e rodar**

```bash
npm install
npm test
```

Esperado: **PASS**, 2 testes. (Esta task é scaffolding — o teste valida os fixtures, não código de produção.)

- [ ] **Step 6: Commit**

```bash
git add package.json tsconfig.json vitest.config.ts .gitignore test/
git commit -m "chore: esqueleto do projeto e fixtures de teste"
```

---

### Task 2: Carregar e indexar o arquivo

**Files:**
- Create: `src/server/load.ts`
- Test: `test/server/load.test.ts`

**Interfaces:**
- Consumes: fixtures da Task 1.
- Produces:
```ts
export interface DocContext {
  html: string          // texto original, byte a byte
  doc: unknown          // árvore parse5 (htmlparser2 adapter)
  css: string           // conteúdo do <style>, sem as tags
  root: Root            // postcss.Root do css
  cssStart: number      // offset absoluto onde o css começa no html
  sha: string           // sha256 hex completo do html
}
export function load(file: string): DocContext
export function abs(ctx: DocContext, cssOffset: number): number
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/load.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { load, abs } from '../../src/server/load.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('load', () => {
  it('extrai o css e sabe onde ele começa no html', () => {
    const ctx = load(fixture('minimo.html'))
    expect(ctx.css).toContain('.titulo {')
    expect(ctx.css).not.toContain('<style')
    // o css recortado tem que bater exatamente com a fatia do html original
    expect(ctx.html.slice(ctx.cssStart, ctx.cssStart + ctx.css.length)).toBe(ctx.css)
  })

  it('abs converte offset do css para offset do html', () => {
    const ctx = load(fixture('minimo.html'))
    const i = ctx.css.indexOf('.titulo')
    expect(ctx.html.slice(abs(ctx, i), abs(ctx, i) + 7)).toBe('.titulo')
  })

  it('o sha identifica o conteúdo', () => {
    const ctx = load(fixture('minimo.html'))
    expect(ctx.sha).toMatch(/^[0-9a-f]{64}$/)
  })

  it('funciona no arquivo real de 585 linhas', () => {
    const ctx = load(fixture('landing.html'))
    let regras = 0
    ctx.root.walkRules(() => regras++)
    expect(regras).toBeGreaterThan(50)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/load.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/load.js'`

- [ ] **Step 3: Implementar**

`src/server/load.ts`:

```ts
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import * as CSSselect from 'css-select'
import postcss, { type Root } from 'postcss'

export interface DocContext {
  html: string
  doc: unknown
  css: string
  root: Root
  cssStart: number
  sha: string
}

/** Lê o arquivo e monta o índice de HTML e CSS com offsets de origem. */
export function load(file: string): DocContext {
  const html = readFileSync(file, 'utf8')
  return index(html)
}

/** Mesma coisa, a partir do texto — usado pelo watcher e pelos testes. */
export function index(html: string): DocContext {
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  const styleEl = CSSselect.selectOne('style', doc as never) as never as {
    sourceCodeLocation: { startTag: { endOffset: number }; endTag: { startOffset: number } }
  } | null

  if (!styleEl) {
    throw new Error('Nenhum bloco <style> encontrado. O ZARK Pincel só edita arquivos com CSS embutido.')
  }

  const cssStart = styleEl.sourceCodeLocation.startTag.endOffset
  const css = html.slice(cssStart, styleEl.sourceCodeLocation.endTag.startOffset)

  return {
    html,
    doc,
    css,
    root: postcss.parse(css),
    cssStart,
    sha: createHash('sha256').update(html).digest('hex'),
  }
}

/** Converte um offset dentro do CSS para offset dentro do HTML. */
export function abs(ctx: DocContext, cssOffset: number): number {
  return ctx.cssStart + cssOffset
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/load.test.ts`
Esperado: PASS, 4 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/load.ts test/server/load.test.ts
git commit -m "feat: índice de HTML e CSS com offsets de origem"
```

---

### Task 3: Helpers de offset e o teste que fixa a semântica do postcss

Esta task existe porque assumir a semântica errada de `end.offset` **já quebrou CSS de verdade** durante a pesquisa (`;;` duplo, `}` engolido, blocos colados). O teste de caracterização abaixo trava esse comportamento: se uma atualização do `postcss` mudar a semântica, o teste quebra e nós ficamos sabendo antes do usuário.

**Files:**
- Create: `src/server/css-offsets.ts`
- Test: `test/server/css-offsets.test.ts`

**Interfaces:**
- Consumes: `DocContext`, `abs` da Task 2.
- Produces:
```ts
export function textOf(ctx: DocContext, node: Node): string
export function indentOf(node: Node): string
export function isOneLine(ctx: DocContext, rule: Rule): boolean
export function declValueRange(ctx: DocContext, decl: Declaration): [number, number]
export function needsSemicolon(ctx: DocContext, decl: Declaration): boolean
```

- [ ] **Step 1: Escrever o teste de caracterização e os testes dos helpers**

`test/server/css-offsets.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import postcss from 'postcss'
import { fileURLToPath } from 'node:url'
import { load } from '../../src/server/load.js'
import { textOf, indentOf, isOneLine, declValueRange, needsSemicolon } from '../../src/server/css-offsets.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('semântica de offset do postcss (teste de caracterização)', () => {
  const css = `.a {\n  color: red;\n  font-size: 12px;\n}\n.b { margin: 0; padding: 1px }\n`
  const root = postcss.parse(css)

  it('end.offset é EXCLUSIVO — slice(start, end) devolve o nó exato', () => {
    // `root.first` é ChildNode (pode ser Comment_, que não tem .first) — estreitar
    // o tipo é necessário sob `strict`. A asserção abaixo não muda.
    const decl = (root.first as postcss.Rule).first!
    expect(css.slice(decl.source!.start!.offset, decl.source!.end!.offset)).toBe('color: red;')
  })

  it('a regra inteira também sai exata', () => {
    expect(css.slice(root.first!.source!.start!.offset, root.first!.source!.end!.offset))
      .toBe('.a {\n  color: red;\n  font-size: 12px;\n}')
  })

  it('a última declaração pode vir sem ponto e vírgula', () => {
    const b = root.nodes[1] as never as { nodes: postcss.Declaration[] }
    const last = b.nodes.at(-1)!
    expect(css.slice(last.source!.start!.offset, last.source!.end!.offset)).toBe('padding: 1px')
  })
})

describe('helpers de offset', () => {
  const ctx = load(fixture('minimo.html'))
  const rule = (sel: string) => {
    let found: postcss.Rule | null = null
    ctx.root.walkRules(r => { if (!found && r.selector === sel) found = r })
    if (!found) throw new Error(`regra ${sel} não encontrada`)
    return found as postcss.Rule
  }

  it('isOneLine distingue regra de uma linha de multilinha', () => {
    expect(isOneLine(ctx, rule('.chip'))).toBe(true)
    expect(isOneLine(ctx, rule('.titulo'))).toBe(false)
  })

  it('indentOf devolve a indentação do vizinho', () => {
    const decl = rule('.titulo').nodes[1] as postcss.Declaration
    expect(indentOf(decl)).toBe('      ')
  })

  it('declValueRange aponta exatamente para o valor, em offset absoluto do html', () => {
    const decl = rule('.titulo').nodes.find(
      n => n.type === 'decl' && n.prop === 'font-size',
    ) as postcss.Declaration
    const [s, e] = declValueRange(ctx, decl)
    expect(ctx.html.slice(s, e)).toBe('clamp(2rem, 5vw, 4rem)')
  })

  it('needsSemicolon detecta a última declaração sem ;', () => {
    const chip = rule('.chip')
    const last = chip.nodes.at(-1) as postcss.Declaration
    expect(needsSemicolon(ctx, last)).toBe(true)

    const titulo = rule('.titulo')
    expect(needsSemicolon(ctx, titulo.nodes.at(-1) as postcss.Declaration)).toBe(false)
  })

  it('textOf devolve o texto exato do nó', () => {
    expect(textOf(ctx, rule('.chip'))).toBe('.chip { display: inline-block; padding: 4px 8px }')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/css-offsets.test.ts`
Esperado: os 3 testes de caracterização **passam** (validam o postcss, não nosso código); os 5 de helpers falham com `Cannot find module`.

- [ ] **Step 3: Implementar**

`src/server/css-offsets.ts`:

```ts
import type { Declaration, Node, Rule } from 'postcss'
import { abs, type DocContext } from './load.js'

/**
 * ATENÇÃO: postcss `source.end.offset` é EXCLUSIVO.
 * `css.slice(start.offset, end.offset)` já devolve o nó exato. Nunca somar +1.
 * Travado pelo teste de caracterização em test/server/css-offsets.test.ts.
 */
export function textOf(ctx: DocContext, node: Node): string {
  return ctx.css.slice(node.source!.start!.offset, node.source!.end!.offset)
}

/** Indentação do nó, deduzida do whitespace que vem antes dele. */
export function indentOf(node: Node): string {
  const before = node.raws.before ?? '\n'
  return /\n([ \t]*)$/.exec(before)?.[1] ?? '  '
}

export function isOneLine(ctx: DocContext, rule: Rule): boolean {
  return !textOf(ctx, rule).includes('\n')
}

/** Intervalo [início, fim) do VALOR da declaração, em offset absoluto do HTML. */
export function declValueRange(ctx: DocContext, decl: Declaration): [number, number] {
  const start = abs(ctx, decl.source!.start!.offset) + decl.prop.length + (decl.raws.between ?? ': ').length
  return [start, start + decl.value.length]
}

/** true quando a declaração não termina em ';' — precisa de um antes de acrescentar outra. */
export function needsSemicolon(ctx: DocContext, decl: Declaration): boolean {
  return !textOf(ctx, decl).trimEnd().endsWith(';')
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/css-offsets.test.ts`
Esperado: PASS, 8 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/css-offsets.ts test/server/css-offsets.test.ts
git commit -m "feat: helpers de offset de CSS + teste que fixa a semântica exclusiva do postcss"
```

---

### Task 4: Convenção de breakpoint e localização de regras

**Files:**
- Create: `src/server/convention.ts`
- Test: `test/server/convention.test.ts`

**Interfaces:**
- Consumes: `DocContext` da Task 2.
- Produces:
```ts
export type Convention = 'mobile-first' | 'desktop-first' | 'indefinido'
export interface Breakpoint { kind: 'min' | 'max'; px: number; node: AtRule }
export interface ConventionInfo { convention: Convention; min: number; max: number; bps: Breakpoint[] }
export function detectConvention(ctx: DocContext): ConventionInfo
export function findRule(ctx: DocContext, selector: string, mediaParams?: string | null): Rule | null
export function findMedia(ctx: DocContext, params: string): AtRule | null
export function parseMediaQuery(params: string): { kind: 'min' | 'max'; px: number } | null
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/convention.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { load } from '../../src/server/load.js'
import { detectConvention, findRule, findMedia, parseMediaQuery } from '../../src/server/convention.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('convenção de breakpoint', () => {
  it('detecta desktop-first no fixture mínimo', () => {
    const info = detectConvention(load(fixture('minimo.html')))
    expect(info.convention).toBe('desktop-first')
    expect(info.max).toBe(2)
    expect(info.min).toBe(0)
    expect(info.bps.map(b => b.px)).toEqual([900, 600])
  })

  it('detecta desktop-first no arquivo real', () => {
    const info = detectConvention(load(fixture('landing.html')))
    expect(info.convention).toBe('desktop-first')
    expect(info.bps.some(b => b.px === 760 && b.kind === 'max')).toBe(true)
  })

  it('ignora @media não dimensional', () => {
    const info = detectConvention(load(fixture('landing.html')))
    // prefers-reduced-motion não pode virar breakpoint
    expect(info.bps.every(b => Number.isFinite(b.px))).toBe(true)
  })

  it('parseMediaQuery lê min e max, e rejeita o resto', () => {
    expect(parseMediaQuery('(max-width: 760px)')).toEqual({ kind: 'max', px: 760 })
    expect(parseMediaQuery('(min-width: 48rem)')).toBeNull()   // só px por enquanto
    expect(parseMediaQuery('(prefers-reduced-motion: reduce)')).toBeNull()
  })
})

describe('localização de regras', () => {
  const ctx = load(fixture('minimo.html'))

  it('findRule acha regra do escopo raiz', () => {
    expect(findRule(ctx, '.titulo')?.selector).toBe('.titulo')
  })

  it('findRule distingue regra dentro de @media', () => {
    const raiz = findRule(ctx, '.titulo', null)
    const dentro = findRule(ctx, '.titulo', '(max-width: 900px)')
    expect(raiz).not.toBe(null)
    expect(dentro).not.toBe(null)
    expect(raiz).not.toBe(dentro)
    expect(dentro!.parent!.type).toBe('atrule')
  })

  it('findMedia acha o bloco pelo params', () => {
    expect(findMedia(ctx, '(max-width: 600px)')?.params).toBe('(max-width: 600px)')
    expect(findMedia(ctx, '(max-width: 999px)')).toBeNull()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/convention.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/convention.js'`

- [ ] **Step 3: Implementar**

`src/server/convention.ts`:

```ts
import type { AtRule, Rule } from 'postcss'
import type { DocContext } from './load.js'

export type Convention = 'mobile-first' | 'desktop-first' | 'indefinido'

export interface Breakpoint {
  kind: 'min' | 'max'
  px: number
  node: AtRule
}

export interface ConventionInfo {
  convention: Convention
  min: number
  max: number
  bps: Breakpoint[]
}

/** Lê uma media query dimensional em px. Devolve null para tudo que não for isso. */
export function parseMediaQuery(params: string): { kind: 'min' | 'max'; px: number } | null {
  const min = /min-width:\s*(\d+)px/.exec(params)
  if (min) return { kind: 'min', px: Number(min[1]) }
  const max = /max-width:\s*(\d+)px/.exec(params)
  if (max) return { kind: 'max', px: Number(max[1]) }
  return null
}

/**
 * Determina se o arquivo é escrito mobile-first ou desktop-first,
 * contando min-width contra max-width. Empate é 'indefinido'.
 */
export function detectConvention(ctx: DocContext): ConventionInfo {
  let min = 0
  let max = 0
  const bps: Breakpoint[] = []

  ctx.root.walkAtRules('media', at => {
    const parsed = parseMediaQuery(at.params)
    if (!parsed) return                     // prefers-reduced-motion, print, etc.
    if (parsed.kind === 'min') min++
    else max++
    bps.push({ ...parsed, node: at })
  })

  const convention: Convention = min > max ? 'mobile-first' : max > min ? 'desktop-first' : 'indefinido'
  return { convention, min, max, bps }
}

/** Params do @media que contém a regra, ou null se ela está na raiz. */
function mediaOf(rule: Rule): string | null {
  const parent = rule.parent
  return parent && parent.type === 'atrule' && (parent as AtRule).name === 'media'
    ? (parent as AtRule).params
    : null
}

export function findRule(ctx: DocContext, selector: string, mediaParams: string | null = null): Rule | null {
  let found: Rule | null = null
  ctx.root.walkRules(r => {
    if (!found && r.selector === selector && mediaOf(r) === mediaParams) found = r
  })
  return found
}

export function findMedia(ctx: DocContext, params: string): AtRule | null {
  let found: AtRule | null = null
  ctx.root.walkAtRules('media', at => {
    if (!found && at.params === params) found = at
  })
  return found
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/convention.test.ts`
Esperado: PASS, 7 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/convention.ts test/server/convention.test.ts
git commit -m "feat: detecção de convenção de breakpoint e localização de regras"
```

---

### Task 5: Operações de edição — trocar valor e acrescentar declaração

**Files:**
- Create: `src/server/apply.ts`
- Test: `test/server/apply-decl.test.ts`

**Interfaces:**
- Consumes: `DocContext`, `abs` (Task 2); helpers (Task 3); `findRule` (Task 4).
- Produces:
```ts
export class Editor {
  constructor(ctx: DocContext)
  setDeclValue(rule: Rule, prop: string, value: string): void
  addDecl(rule: Rule, prop: string, value: string): void
  addRuleTo(container: Rule['parent'], selector: string, decls: Record<string, string>): void
  ensureMedia(px: number, kind: 'min' | 'max', selector: string, decls: Record<string, string>): { placedAfter: number | 'início' }
  toString(): string
  get dirty(): boolean
}
```
`addRuleTo` e `ensureMedia` são implementados na Task 6; nesta task existem como stubs que lançam.

- [ ] **Step 1: Escrever o teste que falha**

`test/server/apply-decl.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { load, index } from '../../src/server/load.js'
import { findRule } from '../../src/server/convention.js'
import { Editor } from '../../src/server/apply.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

/** Reparseia o resultado — falha em qualquer CSS quebrado. */
function reparse(html: string) {
  const ctx = index(html)
  expect(() => postcss.parse(ctx.css)).not.toThrow()
  return ctx
}

describe('setDeclValue', () => {
  it('troca o valor no lugar sem tocar em mais nada', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.setDeclValue(findRule(ctx, '.titulo')!, 'font-size', '34px')
    const out = ed.toString()

    expect(out).toContain('font-size: 34px;')
    expect(out).not.toContain('clamp(2rem, 5vw, 4rem)')
    // nada mais mudou
    expect(out).toContain('color: var(--lava);')
    expect(out).toContain('padding: 4px 8px }')
    reparse(out)
  })

  it('preserva a notação das outras declarações', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.setDeclValue(findRule(ctx, '.titulo')!, 'color', 'var(--lava)')
    expect(ed.toString()).toContain('color: var(--lava);')
    reparse(ed.toString())
  })
})

describe('addDecl', () => {
  it('acrescenta numa regra multilinha usando a indentação do vizinho', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.addDecl(findRule(ctx, '.titulo')!, 'text-wrap', 'balance')
    const out = ed.toString()

    expect(out).toContain('      color: var(--lava);\n      text-wrap: balance;')
    reparse(out)
  })

  it('acrescenta numa regra de uma linha, inserindo o ; que faltava', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.addDecl(findRule(ctx, '.chip')!, 'opacity', '0.9')
    const out = ed.toString()

    expect(out).toContain('.chip { display: inline-block; padding: 4px 8px; opacity: 0.9; }')
    expect(out).not.toContain(';;')
    reparse(out)
  })

  it('não duplica ; quando a última já tem', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.addDecl(findRule(ctx, '.card')!, 'opacity', '0.9')
    expect(ed.toString()).not.toContain(';;')
    reparse(ed.toString())
  })

  it('várias edições convivem no mesmo Editor', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.setDeclValue(findRule(ctx, '.titulo')!, 'font-size', '34px')
    ed.addDecl(findRule(ctx, '.chip')!, 'opacity', '0.9')
    const out = ed.toString()
    expect(out).toContain('font-size: 34px;')
    expect(out).toContain('opacity: 0.9;')
    reparse(out)
  })

  it('dirty indica se houve edição', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    expect(ed.dirty).toBe(false)
    ed.setDeclValue(findRule(ctx, '.titulo')!, 'font-size', '34px')
    expect(ed.dirty).toBe(true)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/apply-decl.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/apply.js'`

- [ ] **Step 3: Implementar**

`src/server/apply.ts`:

```ts
import MagicString from 'magic-string'
import type { Declaration, Rule } from 'postcss'
import { abs, type DocContext } from './load.js'
import { declValueRange, indentOf, isOneLine, needsSemicolon, textOf } from './css-offsets.js'

/**
 * Acumula todas as edições num único MagicString sobre o texto ORIGINAL.
 * Todos os offsets são do documento original — o MagicString reconcilia.
 */
export class Editor {
  private readonly ms: MagicString
  private edits = 0

  constructor(private readonly ctx: DocContext) {
    this.ms = new MagicString(ctx.html)
  }

  get dirty(): boolean {
    return this.edits > 0
  }

  toString(): string {
    return this.ms.toString()
  }

  /** Nível 1 da política: a declaração existe, troca só o valor. */
  setDeclValue(rule: Rule, prop: string, value: string): void {
    const decl = rule.nodes.find(
      (n): n is Declaration => n.type === 'decl' && n.prop === prop,
    )
    if (!decl) throw new Error(`declaração ${prop} não existe em ${rule.selector}`)
    const [start, end] = declValueRange(this.ctx, decl)
    this.ms.overwrite(start, end, value)
    this.edits++
  }

  /** Nível 2 da política: a regra existe, acrescenta a declaração nela. */
  addDecl(rule: Rule, prop: string, value: string): void {
    const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl')

    if (decls.length === 0) {
      // regra vazia: insere logo depois da chave de abertura
      const at = abs(this.ctx, rule.source!.start!.offset) + textOf(this.ctx, rule).indexOf('{') + 1
      this.ms.appendLeft(at, ` ${prop}: ${value};`)
      this.edits++
      return
    }

    const last = decls.at(-1)!
    const semi = needsSemicolon(this.ctx, last) ? ';' : ''
    // end.offset é EXCLUSIVO, então já é o ponto "logo depois" da declaração
    const at = abs(this.ctx, last.source!.end!.offset)

    this.ms.appendLeft(
      at,
      isOneLine(this.ctx, rule)
        ? `${semi} ${prop}: ${value};`
        : `${semi}\n${indentOf(last)}${prop}: ${value};`,
    )
    this.edits++
  }

  addRuleTo(): void {
    throw new Error('implementado na Task 6')
  }

  ensureMedia(): never {
    throw new Error('implementado na Task 6')
  }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/apply-decl.test.ts`
Esperado: PASS, 6 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/apply.ts test/server/apply-decl.test.ts
git commit -m "feat: trocar valor e acrescentar declaração preservando formatação"
```

---

### Task 6: Operações de edição — criar regra e criar bloco `@media`

**Files:**
- Modify: `src/server/apply.ts` (substituir os stubs `addRuleTo` e `ensureMedia`)
- Test: `test/server/apply-media.test.ts`

**Interfaces:**
- Consumes: `Editor` da Task 5; `detectConvention`, `findMedia` da Task 4.
- Produces: `addRuleTo(container, selector, decls)` e `ensureMedia(px, kind, selector, decls)` funcionando, com a assinatura já declarada na Task 5.

- [ ] **Step 1: Escrever o teste que falha**

`test/server/apply-media.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { load, index } from '../../src/server/load.js'
import { findMedia } from '../../src/server/convention.js'
import { Editor } from '../../src/server/apply.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

function reparse(html: string) {
  const ctx = index(html)
  expect(() => postcss.parse(ctx.css)).not.toThrow()
  return ctx
}

describe('addRuleTo', () => {
  it('cria regra dentro de @media que já existe', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.addRuleTo(findMedia(ctx, '(max-width: 600px)')!, '.chip', { 'font-size': '12px' })
    const out = ed.toString()

    expect(out).toContain('.chip { font-size: 12px; }')
    // ficou DENTRO do bloco de 600px, não do de 900px
    const bloco600 = out.slice(out.indexOf('@media (max-width: 600px)'))
    expect(bloco600.slice(0, bloco600.indexOf('}', bloco600.indexOf('{') + 1) + 1)).toContain('.chip')
    reparse(out)
  })
})

describe('ensureMedia', () => {
  it('reaproveita o bloco quando o breakpoint já existe', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.ensureMedia(600, 'max', '.chip', { 'font-size': '12px' })
    const out = ed.toString()
    expect((out.match(/@media \(max-width: 600px\)/g) ?? []).length).toBe(1)
    reparse(out)
  })

  it('cria bloco novo na ordem desktop-first (max-width decrescente)', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const r = ed.ensureMedia(400, 'max', '.titulo', { 'font-size': '24px' })
    const out = ed.toString()

    expect(r.placedAfter).toBe(600)
    const i900 = out.indexOf('@media (max-width: 900px)')
    const i600 = out.indexOf('@media (max-width: 600px)')
    const i400 = out.indexOf('@media (max-width: 400px)')
    expect(i900).toBeLessThan(i600)
    expect(i600).toBeLessThan(i400)
    reparse(out)
  })

  it('bloco novo mais largo entra ANTES dos existentes em desktop-first', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const r = ed.ensureMedia(1200, 'max', '.titulo', { 'font-size': '48px' })
    const out = ed.toString()

    expect(r.placedAfter).toBe('início')
    expect(out.indexOf('@media (max-width: 1200px)')).toBeLessThan(out.indexOf('@media (max-width: 900px)'))
    reparse(out)
  })

  it('no arquivo real, cria @media 480 entre o 760 e o prefers-reduced-motion', () => {
    const ctx = load(fixture('landing.html'))
    const ed = new Editor(ctx)
    ed.ensureMedia(480, 'max', '.hero h1', { 'font-size': '28px' })
    const out = ed.toString()

    const i760 = out.indexOf('@media (max-width: 760px)')
    const i480 = out.indexOf('@media (max-width: 480px)')
    const iMotion = out.indexOf('@media (prefers-reduced-motion')
    expect(i760).toBeLessThan(i480)
    expect(i480).toBeLessThan(iMotion)

    const ctx2 = reparse(out)
    let antes = 0, depois = 0
    ctx.root.walkRules(() => antes++)
    ctx2.root.walkRules(() => depois++)
    expect(depois).toBe(antes + 1)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/apply-media.test.ts`
Esperado: FAIL — `implementado na Task 6`

- [ ] **Step 3: Implementar**

Em `src/server/apply.ts`, acrescentar os imports e substituir os dois stubs:

```ts
import type { AtRule, Container, Declaration, Rule } from 'postcss'
import { detectConvention, findMedia } from './convention.js'
```

```ts
  /** Nível 3 da política: cria uma regra dentro de um container existente. */
  addRuleTo(container: Container, selector: string, decls: Record<string, string>): void {
    const last = container.nodes.at(-1)
    if (!last) throw new Error('container vazio não é suportado no M1')

    const ind = indentOf(last)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    this.ms.appendLeft(abs(this.ctx, last.source!.end!.offset), `\n${ind}${selector} { ${body} }`)
    this.edits++
  }

  /**
   * Garante que existe um @media para o breakpoint e põe a regra dentro dele.
   * Bloco novo entra respeitando a convenção do arquivo:
   * desktop-first => max-width decrescente; mobile-first => min-width crescente.
   */
  ensureMedia(
    px: number,
    kind: 'min' | 'max',
    selector: string,
    decls: Record<string, string>,
  ): { placedAfter: number | 'início' } {
    const params = `(${kind}-width: ${px}px)`

    const existente = findMedia(this.ctx, params)
    if (existente) {
      this.addRuleTo(existente, selector, decls)
      return { placedAfter: px }
    }

    const info = detectConvention(this.ctx)
    const mesmoTipo = info.bps.filter(b => b.kind === kind)
    if (mesmoTipo.length === 0) {
      throw new Error(`arquivo não tem nenhum @media com ${kind}-width para servir de âncora`)
    }

    const desktopFirst = info.convention !== 'mobile-first'
    const ordenados = [...mesmoTipo].sort((a, b) => (desktopFirst ? b.px - a.px : a.px - b.px))

    let ancora: (typeof ordenados)[number] | null = null
    for (const b of ordenados) {
      if (desktopFirst ? b.px > px : b.px < px) ancora = b
      else break
    }

    const primeiro = ordenados[0]!
    const ind = indentOf((ancora ?? primeiro).node)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    const bloco = `\n${ind}@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}`

    if (ancora) {
      this.ms.appendLeft(abs(this.ctx, ancora.node.source!.end!.offset), bloco)
    } else {
      // O offset de inserção já vem DEPOIS do whitespace que existe no arquivo, então
      // repor `ind` aqui dobraria a indentação (8 espaços entre vizinhos de 4).
      // O `\n${ind}` do fim é que reposiciona o bloco original.
      this.ms.appendRight(
        abs(this.ctx, primeiro.node.source!.start!.offset),
        `@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}\n${ind}`,
      )
    }

    this.edits++
    return { placedAfter: ancora ? ancora.px : 'início' }
  }
```

Atualizar a assinatura declarada na classe removendo os stubs `addRuleTo(): void` e `ensureMedia(): never`.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/apply-media.test.ts`
Esperado: PASS, 5 testes.

- [ ] **Step 5: Rodar a suíte inteira**

Run: `npm test`
Esperado: PASS, todos os testes das Tasks 1-6.

- [ ] **Step 6: Commit**

```bash
git add src/server/apply.ts test/server/apply-media.test.ts
git commit -m "feat: criar regra e criar bloco @media na posição correta da convenção"
```

---

### Task 7: Política de gravação e contagem de alvos

Este é o coração do produto. Recebe testes desproporcionais ao seu tamanho de propósito.

**Files:**
- Create: `src/server/policy.ts`
- Test: `test/server/policy.test.ts`

**Interfaces:**
- Consumes: tudo das Tasks 2-6.
- Produces:
```ts
export interface PatchRequest {
  selector: string            // seletor da regra que o cliente resolveu como governante
  prop: string
  value: string
  media: string | null        // params do @media ativo, ou null para a regra base
  targetSelector: string      // seletor usado para CONTAR os alvos no documento
}
export type Decision =
  | { level: 1; kind: 'set-value'; rule: Rule; targets: number }
  | { level: 2; kind: 'add-decl'; rule: Rule; targets: number }
  | { level: 3; kind: 'create-rule'; media: string | null; targets: number }
  | { level: 4; kind: 'inline'; reason: string; targets: number }
export function decide(ctx: DocContext, req: PatchRequest): Decision
export function countTargets(ctx: DocContext, selector: string): number
export function execute(ed: Editor, ctx: DocContext, req: PatchRequest, d: Decision): void
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/policy.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { load, index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, countTargets, execute, type PatchRequest } from '../../src/server/policy.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))
const reparse = (html: string) => {
  const c = index(html)
  expect(() => postcss.parse(c.css)).not.toThrow()
  return c
}

describe('countTargets', () => {
  const ctx = load(fixture('minimo.html'))

  it('conta quantos elementos o seletor atinge', () => {
    expect(countTargets(ctx, '.titulo')).toBe(1)
    expect(countTargets(ctx, '.chip')).toBe(2)
    expect(countTargets(ctx, '.card')).toBe(2)
    expect(countTargets(ctx, '.inexistente')).toBe(0)
  })
})

describe('decide', () => {
  const ctx = load(fixture('minimo.html'))
  const req = (p: Partial<PatchRequest>): PatchRequest => ({
    selector: '.titulo', prop: 'font-size', value: '34px',
    media: null, targetSelector: '.titulo', ...p,
  })

  it('nível 1 quando a declaração já existe na regra', () => {
    const d = decide(ctx, req({}))
    expect(d.level).toBe(1)
    expect(d.kind).toBe('set-value')
    expect(d.targets).toBe(1)
  })

  it('nível 2 quando a regra existe mas a propriedade não', () => {
    const d = decide(ctx, req({ prop: 'text-wrap', value: 'balance' }))
    expect(d.level).toBe(2)
    expect(d.kind).toBe('add-decl')
  })

  it('nível 3 quando a regra não existe naquele @media', () => {
    // `.chip` existe na raiz mas em nenhum @media — `.titulo` NÃO serve aqui,
    // porque o fixture já tem `.titulo` dentro dos dois blocos @media.
    const d = decide(ctx, req({ selector: '.chip', targetSelector: '.chip', media: '(max-width: 600px)', prop: 'font-size' }))
    expect(d.level).toBe(3)
    expect(d.kind).toBe('create-rule')
  })

  it('reporta a contagem de alvos para o cliente decidir', () => {
    const d = decide(ctx, req({ selector: '.card', targetSelector: '.card', prop: 'opacity', value: '0.5' }))
    expect(d.targets).toBe(2)
  })

  it('nível 4 só quando não há seletor utilizável', () => {
    const d = decide(ctx, req({ selector: '', targetSelector: '' }))
    expect(d.kind).toBe('inline')
    // estreitamento pelo discriminante — `reason` só existe no nível 4, e isso
    // dispensa cast; o expect acima garante que o ramo é alcançado.
    if (d.kind === 'inline') {
      expect(d.level).toBe(4)
      expect(d.reason).toBeTruthy()
    }
  })
})

describe('execute — o pipeline completo', () => {
  it('nível 1: troca o valor', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()
    expect(out).toContain('font-size: 34px;')
    reparse(out)
  })

  // Este exercita o nível 2 (a regra `.titulo` já existe dentro do @media do fixture),
  // e não o nível 3 — mas a asserção é a garantia central do produto.
  it('nível 2 dentro de @media: o valor do desktop fica INTACTO', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = {
      selector: '.titulo', prop: 'font-size', value: '24px',
      media: '(max-width: 600px)', targetSelector: '.titulo',
    }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()

    // esta é a garantia central do produto
    expect(out).toContain('font-size: clamp(2rem, 5vw, 4rem);')
    const bloco = out.slice(out.indexOf('@media (max-width: 600px)'))
    expect(bloco).toContain('font-size: 24px')
    reparse(out)
  })

  it('nunca escreve !important', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' }
    execute(ed, ctx, req, decide(ctx, req))
    expect(ed.toString()).not.toContain('!important')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/policy.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/policy.js'`

- [ ] **Step 3: Implementar**

`src/server/policy.ts`:

```ts
import * as CSSselect from 'css-select'
import type { Declaration, Rule } from 'postcss'
import type { DocContext } from './load.js'
import { findMedia, findRule, parseMediaQuery } from './convention.js'
import type { Editor } from './apply.js'

export interface PatchRequest {
  selector: string
  prop: string
  value: string
  media: string | null
  targetSelector: string
}

export type Decision =
  | { level: 1; kind: 'set-value'; rule: Rule; targets: number }
  | { level: 2; kind: 'add-decl'; rule: Rule; targets: number }
  | { level: 3; kind: 'create-rule'; media: string | null; targets: number }
  | { level: 4; kind: 'inline'; reason: string; targets: number }

/** Quantos elementos do documento o seletor atinge. Alimenta o diálogo de confirmação. */
export function countTargets(ctx: DocContext, selector: string): number {
  if (!selector.trim()) return 0
  try {
    return CSSselect.selectAll(selector, ctx.doc as never).length
  } catch {
    return 0
  }
}

/**
 * Política de gravação, na ordem da spec §7.3. Para no primeiro nível aplicável.
 * O nível 4 (inline) é fallback declarado, nunca conveniência.
 */
export function decide(ctx: DocContext, req: PatchRequest): Decision {
  const targets = countTargets(ctx, req.targetSelector)

  if (!req.selector.trim()) {
    return { level: 4, kind: 'inline', reason: 'elemento sem seletor estável', targets }
  }

  const rule = findRule(ctx, req.selector, req.media)

  if (rule) {
    const jaTem = rule.nodes.some(
      (n): n is Declaration => n.type === 'decl' && n.prop === req.prop,
    )
    return jaTem
      ? { level: 1, kind: 'set-value', rule, targets }
      : { level: 2, kind: 'add-decl', rule, targets }
  }

  return { level: 3, kind: 'create-rule', media: req.media, targets }
}

/** Aplica a decisão no Editor. Nunca escreve !important. */
export function execute(ed: Editor, ctx: DocContext, req: PatchRequest, d: Decision): void {
  if (req.value.includes('!important')) {
    throw new Error('!important é proibido pela política de gravação')
  }

  switch (d.kind) {
    case 'set-value':
      ed.setDeclValue(d.rule, req.prop, req.value)
      return

    case 'add-decl':
      ed.addDecl(d.rule, req.prop, req.value)
      return

    case 'create-rule': {
      if (d.media === null) {
        // sem @media: cria a regra no fim do bloco raiz
        ed.addRuleTo(ctx.root, req.selector, { [req.prop]: req.value })
        return
      }
      const existente = findMedia(ctx, d.media)
      if (existente) {
        ed.addRuleTo(existente, req.selector, { [req.prop]: req.value })
        return
      }
      const parsed = parseMediaQuery(d.media)
      if (!parsed) throw new Error(`media query não dimensional não recebe escrita automática: ${d.media}`)
      ed.ensureMedia(parsed.px, parsed.kind, req.selector, { [req.prop]: req.value })
      return
    }

    case 'inline':
      throw new Error(`fallback inline não implementado no M1 (motivo: ${d.reason})`)
  }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/policy.test.ts`
Esperado: PASS, 9 testes.

- [ ] **Step 4b: Testes que a execução revelou faltar** (as guardas existem no código, mas nenhum teste as exercitava)

Acrescente ao mesmo arquivo, no describe `execute`:

```ts
  it('rejeita !important lançando, em vez de silenciosamente gravar', () => {
    const ctx = load(fixture('minimo.html'))
    const r: PatchRequest = { selector: '.titulo', prop: 'font-size', value: '34px !important', media: null, targetSelector: '.titulo' }
    // matcher obrigatório: `toThrow()` puro casaria com qualquer exceção acidental
    expect(() => execute(new Editor(ctx), ctx, r, decide(ctx, r))).toThrow(/proibido pela política/)
  })

  it('nível 3 com @media AUSENTE do arquivo: cria o bloco na ordem desktop-first', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    // 480px não existe no fixture — força o ramo ensureMedia, não o findMedia
    const r: PatchRequest = { selector: '.chip', prop: 'font-size', value: '10px', media: '(max-width: 480px)', targetSelector: '.chip' }
    execute(ed, ctx, r, decide(ctx, r))
    const out = ed.toString()

    expect(out).toContain('@media (max-width: 480px)')
    const i900 = out.indexOf('@media (max-width: 900px)')
    const i600 = out.indexOf('@media (max-width: 600px)')
    const i480 = out.indexOf('@media (max-width: 480px)')
    expect(i600).toBeGreaterThan(i900)
    expect(i480).toBeGreaterThan(i600)
    reparse(out)
  })

  it('recusa media query não dimensional', () => {
    const ctx = load(fixture('minimo.html'))
    const r: PatchRequest = { selector: '.titulo', prop: 'font-size', value: '20px', media: '(prefers-color-scheme: dark)', targetSelector: '.titulo' }
    const d = decide(ctx, r)
    expect(d.level).toBe(3)   // garante que chega ao nível 3 antes de lançar
    expect(() => execute(new Editor(ctx), ctx, r, d)).toThrow(/não dimensional/)
  })
```

O `toThrow(/não dimensional/)` do último é deliberado: um `toThrow()` sem matcher casaria também com um `TypeError` acidental de ler `.px` de `null`, e passaria em silêncio se a guarda fosse removida num refactor futuro.

- [ ] **Step 5: Commit**

```bash
git add src/server/policy.ts test/server/policy.test.ts
git commit -m "feat: política de gravação em 4 níveis com contagem de alvos"
```

---

### Task 8: Escrita atômica com guarda de sha e reparse de regressão

**Files:**
- Create: `src/server/write.ts`
- Test: `test/server/write.test.ts`

**Interfaces:**
- Consumes: `DocContext` (Task 2).
- Produces:
```ts
export class ShaConflictError extends Error { readonly code = 409 }
export class CssRegressionError extends Error {}
export function writeAtomic(file: string, content: string, expectedSha: string): { sha: string }
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/write.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeAtomic, ShaConflictError, CssRegressionError } from '../../src/server/write.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

const VALIDO = `<!DOCTYPE html><html><head><style>.a { color: red; }</style></head><body><p class="a">x</p></body></html>`
const QUEBRADO = `<!DOCTYPE html><html><head><style>.a { color: red; ;; } }</style></head><body></body></html>`

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-'))
  file = join(dir, 'index.html')
  writeFileSync(file, VALIDO)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('writeAtomic', () => {
  it('grava quando o sha confere e devolve o sha novo', () => {
    const novo = VALIDO.replace('color: red', 'color: blue')
    const r = writeAtomic(file, novo, sha(VALIDO))
    expect(readFileSync(file, 'utf8')).toBe(novo)
    expect(r.sha).toBe(sha(novo))
  })

  it('recusa com 409 quando o arquivo mudou no disco', () => {
    writeFileSync(file, VALIDO.replace('red', 'green'))   // alguém mexeu (Claude Code)
    expect(() => writeAtomic(file, VALIDO.replace('red', 'blue'), sha(VALIDO)))
      .toThrow(ShaConflictError)
  })

  it('não deixa o arquivo corrompido quando o sha não bate', () => {
    const antes = readFileSync(file, 'utf8')
    writeFileSync(file, VALIDO.replace('red', 'green'))
    try { writeAtomic(file, 'lixo', sha(antes)) } catch { /* esperado */ }
    expect(readFileSync(file, 'utf8')).toBe(VALIDO.replace('red', 'green'))
  })

  it('recusa conteúdo cujo CSS não reparseia', () => {
    expect(() => writeAtomic(file, QUEBRADO, sha(VALIDO))).toThrow(CssRegressionError)
    expect(readFileSync(file, 'utf8')).toBe(VALIDO)     // original intacto
  })

  it('não deixa arquivo temporário para trás', () => {
    writeAtomic(file, VALIDO.replace('red', 'blue'), sha(VALIDO))
    expect(readdirSync(dir)).toEqual(['index.html'])
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/write.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/write.js'`

- [ ] **Step 3: Implementar**

`src/server/write.ts`:

```ts
import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import postcss from 'postcss'
import { index } from './load.js'

export class ShaConflictError extends Error {
  readonly code = 409
  constructor(message = 'o arquivo mudou no disco desde que foi carregado') {
    super(message)
    this.name = 'ShaConflictError'
  }
}

export class CssRegressionError extends Error {
  constructor(cause: string) {
    super(`o CSS resultante não reparseia: ${cause}`)
    this.name = 'CssRegressionError'
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/**
 * Grava o conteúdo se e somente se:
 *  1. o arquivo no disco ainda tem o sha esperado (senão 409); e
 *  2. o CSS do conteúdo novo reparseia sem erro.
 * A escrita é atômica: temporário + rename.
 */
export function writeAtomic(file: string, content: string, expectedSha: string): { sha: string } {
  const atual = readFileSync(file, 'utf8')
  if (sha256(atual) !== expectedSha) throw new ShaConflictError()

  try {
    postcss.parse(index(content).css)
  } catch (e) {
    throw new CssRegressionError(e instanceof Error ? e.message : String(e))
  }

  // sufixo único: duas instâncias do Pincel no mesmo arquivo não podem colidir
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.zk-tmp`
  try {
    writeFileSync(tmp, content, 'utf8')
    // Reconfere IMEDIATAMENTE antes do rename. Sem isto existe uma janela entre a
    // primeira conferência e o rename em que uma escrita externa (Claude Code
    // editando o mesmo arquivo) seria sobrescrita em silêncio.
    if (sha256(readFileSync(file, 'utf8')) !== expectedSha) throw new ShaConflictError()
    renameSync(tmp, file)
  } catch (e) {
    // limpeza best-effort: se o unlink falhar, o erro ORIGINAL é que deve subir
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch { /* ignorado de propósito */ }
    throw e
  }

  return { sha: sha256(content) }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/write.test.ts`
Esperado: PASS, 5 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/write.ts test/server/write.test.ts
git commit -m "feat: escrita atômica com guarda de sha e reparse de regressão"
```

---

### Task 9: Rede de segurança em git

**Files:**
- Create: `src/server/git.ts`
- Test: `test/server/git.test.ts`

**Interfaces:**
- Consumes: nada das tasks anteriores.
- Produces:
```ts
export function isRepo(dir: string): boolean
export function initRepo(dir: string): void
export function commitEdit(dir: string, file: string, message: string): { sha: string } | null
```
`initRepo` **nunca** é chamado sem confirmação do usuário — quem pergunta é a Task 11 (CLI/servidor).

- [ ] **Step 1: Escrever o teste que falha**

`test/server/git.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isRepo, initRepo, commitEdit } from '../../src/server/git.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-git-'))
  writeFileSync(join(dir, 'index.html'), '<html><head><style>.a{color:red}</style></head><body></body></html>')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('git', () => {
  it('isRepo é falso antes e verdadeiro depois do init', () => {
    expect(isRepo(dir)).toBe(false)
    initRepo(dir)
    expect(isRepo(dir)).toBe(true)
  })

  it('commitEdit cria um commit com a mensagem dada', () => {
    initRepo(dir)
    const r = commitEdit(dir, 'index.html', 'pincel: .a color')
    expect(r).not.toBeNull()

    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: .a color')
  })

  it('commitEdit devolve null quando não há mudança', () => {
    initRepo(dir)
    commitEdit(dir, 'index.html', 'primeiro')
    expect(commitEdit(dir, 'index.html', 'segundo')).toBeNull()
  })

  it('commits sucessivos aparecem no histórico', () => {
    initRepo(dir)
    commitEdit(dir, 'index.html', 'pincel: edição 1')
    appendFileSync(join(dir, 'index.html'), '\n<!-- x -->')
    commitEdit(dir, 'index.html', 'pincel: edição 2')

    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: edição 1')
    expect(log).toContain('pincel: edição 2')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/git.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/git.js'`

- [ ] **Step 3: Implementar**

`src/server/git.ts`:

```ts
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const git = (dir: string, args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

export function isRepo(dir: string): boolean {
  return existsSync(join(dir, '.git'))
}

/** Só deve ser chamado depois de o usuário confirmar. Ver Task 11. */
export function initRepo(dir: string): void {
  git(dir, ['init'])
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.name=ZARK Pincel', '-c', 'user.email=pincel@zark.local',
            'commit', '-m', 'chore: estado antes do ZARK Pincel'])
}

/**
 * Faz um commit da edição. Devolve null se não havia nada para commitar.
 * Usa identidade própria via -c para não depender da config global do usuário.
 */
export function commitEdit(dir: string, file: string, message: string): { sha: string } | null {
  git(dir, ['add', '--', file])

  const pendente = git(dir, ['status', '--porcelain', '--', file]).trim()
  if (!pendente) return null

  git(dir, ['-c', 'user.name=ZARK Pincel', '-c', 'user.email=pincel@zark.local',
            'commit', '-m', message, '--', file])

  return { sha: git(dir, ['rev-parse', 'HEAD']).trim() }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/git.test.ts`
Esperado: PASS, 4 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/git.ts test/server/git.test.ts
git commit -m "feat: rede de segurança em git com um commit por edição"
```

---

### Task 10: Carimbo em memória

**Files:**
- Create: `src/server/stamp.ts`
- Test: `test/server/stamp.test.ts`

**Interfaces:**
- Consumes: `DocContext`, `abs` (Task 2).
- Produces:
```ts
export interface StampedRule { selector: string; media: string | null; props: string[] }
export interface Stamped { html: string; rules: StampedRule[]; count: number }
export function stamp(ctx: DocContext, overlayScript: string): Stamped
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/stamp.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { load } from '../../src/server/load.js'
import { stamp } from '../../src/server/stamp.js'

const path = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('stamp', () => {
  it('carimba data-zk-id em todo elemento do body', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    expect(s.html).toContain('data-zk-id="')
    expect(s.count).toBeGreaterThanOrEqual(5)   // h1 + 2 span + 2 div
    // ids são únicos e sequenciais
    const ids = [...s.html.matchAll(/data-zk-id="(\d+)"/g)].map(m => Number(m[1]))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('exporta as regras com seletor, media e propriedades', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    const titulo = s.rules.find(r => r.selector === '.titulo' && r.media === null)
    expect(titulo?.props).toContain('font-size')

    const noMedia = s.rules.find(r => r.selector === '.titulo' && r.media === '(max-width: 900px)')
    expect(noMedia?.props).toContain('letter-spacing')
  })

  it('injeta __ZK_RULES e o script do overlay', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, 'console.log("overlay aqui")')
    expect(s.html).toContain('window.__ZK_RULES')
    expect(s.html).toContain('window.__ZK_SHA')
    expect(s.html).toContain('console.log("overlay aqui")')
  })

  it('O CARIMBO NUNCA VAI AO DISCO — o arquivo original fica intacto', () => {
    const antes = readFileSync(path('minimo.html'), 'utf8')
    const ctx = load(path('minimo.html'))
    stamp(ctx, '/* overlay */')
    expect(readFileSync(path('minimo.html'), 'utf8')).toBe(antes)
    expect(antes).not.toContain('data-zk-id')
    expect(ctx.html).not.toContain('data-zk-id')
  })

  it('funciona no arquivo real', () => {
    const ctx = load(path('landing.html'))
    const s = stamp(ctx, '/* overlay */')
    expect(s.count).toBeGreaterThan(50)
    expect(s.rules.some(r => r.selector === '.hero h1')).toBe(true)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/stamp.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/stamp.js'`

- [ ] **Step 3: Implementar**

`src/server/stamp.ts`:

```ts
import MagicString from 'magic-string'
import * as CSSselect from 'css-select'
import type { AtRule } from 'postcss'
import type { DocContext } from './load.js'

export interface StampedRule {
  selector: string
  media: string | null
  props: string[]
}

export interface Stamped {
  html: string
  rules: StampedRule[]
  count: number
}

interface LocatedElement {
  name: string
  attribs: Record<string, string>
  sourceCodeLocation?: { startTag?: { startOffset: number; endOffset: number } }
}

/**
 * Produz a cópia SERVIDA do documento: cada elemento ganha data-zk-id e a
 * página recebe __ZK_RULES + __ZK_SHA + o overlay.
 * Nada disso toca o disco — o carimbo só existe nesta string.
 */
export function stamp(ctx: DocContext, overlayScript: string): Stamped {
  const ms = new MagicString(ctx.html)

  const elementos = CSSselect.selectAll(
    'body *:not(script):not(style)',
    ctx.doc as never,
  ) as unknown as LocatedElement[]

  let count = 0
  for (const el of elementos) {
    const startTag = el.sourceCodeLocation?.startTag
    if (!startTag) continue                       // elemento implícito, sem origem no arquivo
    // insere logo depois do nome da tag: "<div" -> "<div data-zk-id=N"
    const at = startTag.startOffset + 1 + el.name.length
    ms.appendLeft(at, ` data-zk-id="${count}"`)
    count++
  }

  const rules: StampedRule[] = []
  ctx.root.walkRules(r => {
    const parent = r.parent
    const media = parent && parent.type === 'atrule' && (parent as AtRule).name === 'media'
      ? (parent as AtRule).params
      : null
    rules.push({
      selector: r.selector,
      media,
      props: r.nodes.filter(n => n.type === 'decl').map(n => (n as { prop: string }).prop),
    })
  })

  // Escapar `<` como <: sem isto, um seletor contendo `</script` (plausível num
  // seletor de atributo) fecha a tag mais cedo e o overlay morre em silêncio.
  // `<` só ocorre dentro de string na saída do JSON.stringify, e \uXXXX é escape
  // válido ali — o JSON.parse do navegador devolve o valor idêntico.
  const esc = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c')

  const payload = `<script>
window.__ZK_RULES = ${esc(rules)};
window.__ZK_SHA = ${esc(ctx.sha)};
</script>
<script type="module">
${overlayScript}
</script>`

  const fechaBody = ctx.html.lastIndexOf('</body>')
  if (fechaBody === -1) ms.append(payload)
  else ms.appendLeft(fechaBody, payload)

  return { html: ms.toString(), rules, count }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/stamp.test.ts`
Esperado: PASS, 5 testes.

- [ ] **Step 5: Commit**

```bash
git add src/server/stamp.ts test/server/stamp.test.ts
git commit -m "feat: carimbo data-zk-id em memória, sem tocar no disco"
```

---

### Task 11: Resolvedor de cascata no cliente

**Files:**
- Create: `src/client/cascade.ts`
- Test: `test/client/cascade.test.ts`

**Interfaces:**
- Consumes: formato `StampedRule` da Task 10 (via `window.__ZK_RULES`).
- Produces:
```ts
export interface Governing { selector: string; media: string | null; specificity: number }
export function activeMedia(rules: StampedRule[], matcher?: (q: string) => boolean): string | null
export function resolveGoverning(el: Element, prop: string, rules: StampedRule[], mediaAtivo: string | null): Governing | null
export function specificityOf(selector: string): number
```

- [ ] **Step 1: Escrever o teste que falha**

`test/client/cascade.test.ts`:

```ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { resolveGoverning, specificityOf, activeMedia } from '../../src/client/cascade.js'
import type { StampedRule } from '../../src/server/stamp.js'

const RULES: StampedRule[] = [
  { selector: '.titulo', media: null, props: ['font-size', 'color'] },
  { selector: 'h1', media: null, props: ['font-size'] },
  { selector: '.titulo', media: '(max-width: 600px)', props: ['line-height'] },
  { selector: '.card', media: null, props: ['border'] },
]

function montar() {
  document.body.innerHTML = `<h1 class="titulo">Olá</h1><div class="card">a</div>`
  return document.querySelector('h1')!
}

describe('specificityOf', () => {
  it('classe vence elemento', () => {
    expect(specificityOf('.titulo')).toBeGreaterThan(specificityOf('h1'))
  })
  it('id vence classe', () => {
    expect(specificityOf('#x')).toBeGreaterThan(specificityOf('.titulo'))
  })
  it('seletor composto soma', () => {
    expect(specificityOf('.a .b')).toBeGreaterThan(specificityOf('.a'))
  })
})

describe('resolveGoverning', () => {
  it('escolhe a regra de maior especificidade que declara a propriedade', () => {
    const el = montar()
    const g = resolveGoverning(el, 'font-size', RULES, null)
    expect(g?.selector).toBe('.titulo')       // .titulo (0,1,0) vence h1 (0,0,1)
  })

  it('devolve null quando nenhuma regra declara a propriedade', () => {
    const el = montar()
    expect(resolveGoverning(el, 'letter-spacing', RULES, null)).toBeNull()
  })

  it('ignora regras de outro @media', () => {
    const el = montar()
    const g = resolveGoverning(el, 'line-height', RULES, null)
    expect(g).toBeNull()
  })

  it('acha a regra do @media quando ele está ativo', () => {
    const el = montar()
    const g = resolveGoverning(el, 'line-height', RULES, '(max-width: 600px)')
    expect(g?.selector).toBe('.titulo')
    expect(g?.media).toBe('(max-width: 600px)')
  })

  it('não confunde elementos diferentes', () => {
    montar()
    const card = document.querySelector('.card')!
    expect(resolveGoverning(card, 'font-size', RULES, null)).toBeNull()
    expect(resolveGoverning(card, 'border', RULES, null)?.selector).toBe('.card')
  })

  it('não explode com seletor inválido', () => {
    const el = montar()
    const ruins: StampedRule[] = [{ selector: '::-webkit-lixo(', media: null, props: ['font-size'] }]
    expect(() => resolveGoverning(el, 'font-size', ruins, null)).not.toThrow()
  })
})

describe('activeMedia', () => {
  it('devolve o @media dimensional ativo mais específico', () => {
    const rules: StampedRule[] = [
      { selector: '.a', media: '(max-width: 900px)', props: ['x'] },
      { selector: '.a', media: '(max-width: 600px)', props: ['x'] },
    ]
    // simula viewport de 500px: as duas queries batem; a mais estreita vence
    expect(activeMedia(rules, q => q === '(max-width: 900px)' || q === '(max-width: 600px)'))
      .toBe('(max-width: 600px)')
  })

  it('devolve null quando nenhuma bate', () => {
    const rules: StampedRule[] = [{ selector: '.a', media: '(max-width: 600px)', props: ['x'] }]
    expect(activeMedia(rules, () => false)).toBeNull()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/client/cascade.test.ts`
Esperado: FAIL — `Cannot find module '../../src/client/cascade.js'`

- [ ] **Step 3: Implementar**

`src/client/cascade.ts`:

```ts
import type { StampedRule } from '../server/stamp.js'

export interface Governing {
  selector: string
  media: string | null
  specificity: number
}

/**
 * Especificidade como número único comparável: a*10000 + b*100 + c.
 * Suficiente para desempate — não precisamos do vetor completo.
 */
export function specificityOf(selector: string): number {
  const limpo = selector
    .replace(/::[\w-]+(\([^)]*\))?/g, '')      // pseudo-elementos não contam como classe
    .replace(/\s*[>+~]\s*/g, ' ')

  const ids = (limpo.match(/#[\w-]+/g) ?? []).length
  const classes = (limpo.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+(\([^)]*\))?/g) ?? []).length
  const tipos = (limpo.match(/(^|\s)[a-zA-Z][\w-]*/g) ?? []).length

  return ids * 10000 + classes * 100 + tipos
}

/** Descobre qual @media dimensional está ativo agora. O mais estreito vence. */
export function activeMedia(
  rules: StampedRule[],
  matcher: (q: string) => boolean = q => window.matchMedia(q).matches,
): string | null {
  const dimensionais = [...new Set(rules.map(r => r.media).filter((m): m is string => m !== null))]
    .filter(m => /(min|max)-width/.test(m))
    .filter(matcher)

  if (dimensionais.length === 0) return null

  // Função de CHAVE, pura por elemento — comparador que olha só `a` é
  // não-transitivo e dá vencedores diferentes conforme a ordem de entrada.
  // Quanto maior a chave, mais específica: entre max-width vence a mais estreita;
  // entre min-width vence a maior; misturando os dois, max-width prevalece
  // (escolha determinística e documentada; o corpus alvo é desktop-first).
  const chave = (q: string): number => {
    const px = Number(/(\d+)px/.exec(q)?.[1] ?? 0)
    return q.includes('max-width') ? 1_000_000 - px : px
  }

  return [...dimensionais].sort((a, b) => chave(b) - chave(a))[0] ?? null
}

/**
 * Qual regra governa a propriedade neste elemento, dentro do @media ativo.
 * Espelha o que o motor do Chrome faz — validado contra CSS.getMatchedStylesForNode.
 */
export function resolveGoverning(
  el: Element,
  prop: string,
  rules: StampedRule[],
  mediaAtivo: string | null,
): Governing | null {
  let melhor: Governing | null = null

  for (const r of rules) {
    // Regra SEM @media se aplica sempre — só se pula regra de OUTRO @media.
    // Tratar `null` como "media diferente" faria o resolvedor devolver null
    // sempre que qualquer breakpoint estivesse ativo, mesmo com regra base válida.
    if (r.media !== null && r.media !== mediaAtivo) continue
    if (!r.props.includes(prop)) continue

    let bate = false
    try {
      bate = el.matches(r.selector)
    } catch {
      continue                                   // seletor que o navegador não aceita
    }
    if (!bate) continue

    const esp = specificityOf(r.selector)
    // empate vai para a última declarada, como manda a cascata
    if (!melhor || esp >= melhor.specificity) {
      melhor = { selector: r.selector, media: r.media, specificity: esp }
    }
  }

  return melhor
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/client/cascade.test.ts`
Esperado: PASS, 11 testes.

- [ ] **Step 5: Commit**

```bash
git add src/client/cascade.ts test/client/cascade.test.ts
git commit -m "feat: resolvedor de cascata no cliente com desempate por especificidade"
```

---

### Task 12: Servidor HTTP, canal WebSocket e CLI

**Files:**
- Create: `src/server/serve.ts`
- Create: `src/cli.ts`
- Test: `test/server/serve.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 7, 8, 9, 10.
- Produces:
```ts
export interface PincelServer { port: number; close(): Promise<void> }
export interface ServeOptions { file: string; port?: number; overlayScript: string; useGit?: boolean }
export function serve(opts: ServeOptions): Promise<PincelServer>
```
Mensagens do canal:
```ts
type ClientMsg = { type: 'patch'; req: PatchRequest; sha: string; confirmMultiple?: boolean }
type ServerMsg =
  | { type: 'ok'; sha: string; level: number; targets: number }
  | { type: 'confirm'; targets: number; selector: string; level: number }
  | { type: 'conflict' }
  | { type: 'error'; message: string }
  | { type: 'reload'; sha: string }
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/serve.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-serve-'))
  file = join(dir, 'index.html')
  copyFileSync(fixture('minimo.html'), file)
  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const conectar = () =>
  new Promise<WebSocket>(res => {
    const ws = new WebSocket(`ws://localhost:${server.port}`)
    ws.on('open', () => res(ws))
  })

const trocar = (ws: WebSocket, msg: unknown) =>
  new Promise<Record<string, unknown>>(res => {
    ws.once('message', d => res(JSON.parse(String(d))))
    ws.send(JSON.stringify(msg))
  })

describe('serve', () => {
  it('serve o html carimbado, mas o arquivo no disco continua limpo', async () => {
    const body = await (await fetch(`http://localhost:${server.port}/`)).text()
    expect(body).toContain('data-zk-id="')
    expect(body).toContain('window.__ZK_RULES')
    expect(readFileSync(file, 'utf8')).not.toContain('data-zk-id')
  })

  it('aplica um patch e grava no arquivo', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' },
    })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)
    expect(readFileSync(file, 'utf8')).toContain('font-size: 34px;')
    ws.close()
  })

  it('pede confirmação quando a regra atinge mais de um elemento', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card' },
    })

    expect(r.type).toBe('confirm')
    expect(r.targets).toBe(2)
    expect(readFileSync(file, 'utf8')).not.toContain('opacity')   // não gravou ainda
    ws.close()
  })

  it('grava quando o cliente confirma', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha, confirmMultiple: true,
      req: { selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card' },
    })

    expect(r.type).toBe('ok')
    expect(readFileSync(file, 'utf8')).toContain('opacity: 0.5;')
    ws.close()
  })

  it('devolve conflito quando o sha está velho', async () => {
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: 'shavelho'.repeat(8),
      req: { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' },
    })
    expect(r.type).toBe('conflict')
    ws.close()
  })

  it('grava dentro do @media quando o cliente informa o breakpoint', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: {
        selector: '.titulo', prop: 'font-size', value: '24px',
        media: '(max-width: 600px)', targetSelector: '.titulo',
      },
    })

    expect(r.type).toBe('ok')
    const out = readFileSync(file, 'utf8')
    expect(out).toContain('font-size: clamp(2rem, 5vw, 4rem);')   // desktop intacto
    expect(out.slice(out.indexOf('@media (max-width: 600px)'))).toContain('24px')
    ws.close()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/server/serve.test.ts`
Esperado: FAIL — `Cannot find module '../../src/server/serve.js'`

- [ ] **Step 3: Implementar o servidor**

`src/server/serve.ts`:

```ts
import { createServer, type Server } from 'node:http'
import { dirname, basename } from 'node:path'
import { WebSocketServer } from 'ws'
import { load, type DocContext } from './load.js'
import { stamp } from './stamp.js'
import { Editor } from './apply.js'
import { decide, execute, type PatchRequest } from './policy.js'
import { writeAtomic, ShaConflictError, CssRegressionError } from './write.js'
import { commitEdit, isRepo } from './git.js'

export interface ServeOptions {
  file: string
  port?: number
  overlayScript: string
  useGit?: boolean
}

export interface PincelServer {
  port: number
  close(): Promise<void>
}

interface ClientMsg {
  type: 'patch'
  req: PatchRequest
  sha: string
  confirmMultiple?: boolean
}

export async function serve(opts: ServeOptions): Promise<PincelServer> {
  const dir = dirname(opts.file)
  const usarGit = opts.useGit !== false && isRepo(dir)
  let ctx: DocContext = load(opts.file)

  const http: Server = createServer((req, res) => {
    if (req.url === '/__zk/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ sha: ctx.sha, file: basename(opts.file) }))
      return
    }
    const { html } = stamp(ctx, opts.overlayScript)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(html)
  })

  const port = await new Promise<number>(resolve => {
    http.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = http.address()
      resolve(typeof addr === 'object' && addr ? addr.port : 0)
    })
  })

  const wss = new WebSocketServer({ server: http })

  wss.on('connection', ws => {
    ws.on('message', raw => {
      let msg: ClientMsg
      try {
        msg = JSON.parse(String(raw)) as ClientMsg
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'mensagem inválida' }))
        return
      }
      if (msg.type !== 'patch') return

      try {
        if (msg.sha !== ctx.sha) {
          ws.send(JSON.stringify({ type: 'conflict' }))
          return
        }

        const d = decide(ctx, msg.req)

        if (d.targets > 1 && !msg.confirmMultiple) {
          ws.send(JSON.stringify({
            type: 'confirm', targets: d.targets, selector: msg.req.targetSelector, level: d.level,
          }))
          return
        }

        const ed = new Editor(ctx)
        execute(ed, ctx, msg.req, d)

        const { sha } = writeAtomic(opts.file, ed.toString(), ctx.sha)

        if (usarGit) {
          const alvo = msg.req.media ? `${msg.req.selector} @${msg.req.media}` : msg.req.selector
          commitEdit(dir, basename(opts.file), `pincel: ${alvo} ${msg.req.prop}`)
        }

        ctx = load(opts.file)
        ws.send(JSON.stringify({ type: 'ok', sha, level: d.level, targets: d.targets }))
      } catch (e) {
        if (e instanceof ShaConflictError) {
          ctx = load(opts.file)
          ws.send(JSON.stringify({ type: 'conflict' }))
          return
        }
        const message = e instanceof CssRegressionError || e instanceof Error ? e.message : String(e)
        ws.send(JSON.stringify({ type: 'error', message }))
      }
    })
  })

  return {
    port,
    close: () =>
      new Promise<void>(resolve => {
        for (const c of wss.clients) c.terminate()
        wss.close(() => http.close(() => resolve()))
      }),
  }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/server/serve.test.ts`
Esperado: PASS, 6 testes.

- [ ] **Step 5: Implementar a CLI**

`src/cli.ts`:

```ts
#!/usr/bin/env node
import { resolve, dirname, join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { serve } from './server/serve.js'
import { isRepo, initRepo } from './server/git.js'

const alvo = resolve(process.argv[2] ?? 'index.html')

if (!existsSync(alvo)) {
  console.error(`✗ arquivo não encontrado: ${alvo}`)
  process.exit(1)
}

const dir = dirname(alvo)
let usarGit = isRepo(dir)

if (!usarGit) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const r = (await rl.question(
    `\n  Esta pasta não é um repositório git.\n` +
    `  O ZARK Pincel usa git para você poder desfazer qualquer edição.\n\n` +
    `  Posso rodar "git init" em ${dir}? [s/N] `,
  )).trim().toLowerCase()
  rl.close()

  if (r === 's' || r === 'sim') {
    initRepo(dir)
    usarGit = true
    console.log('  ✓ repositório criado\n')
  } else {
    console.log('  → seguindo sem rede de segurança. Suas edições NÃO poderão ser desfeitas.\n')
  }
}

const overlayScript = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'client', 'overlay.js'),
  'utf8',
)

const server = await serve({ file: alvo, overlayScript, useGit: usarGit })
const url = `http://localhost:${server.port}`

console.log(`  ZARK Pincel  ·  ${url}`)
console.log(`  editando: ${alvo}`)
console.log(`  git: ${usarGit ? 'ligado' : 'desligado'}\n`)

const abrir = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
const { spawn } = await import('node:child_process')
spawn(abrir, [url], { stdio: 'ignore', detached: true }).unref()
```

- [ ] **Step 6: Commit**

```bash
git add src/server/serve.ts src/cli.ts test/server/serve.test.ts
git commit -m "feat: servidor HTTP, canal WebSocket e CLI"
```

---

### Task 13: Overlay mínimo

**Files:**
- Create: `src/client/overlay.ts`
- Test: `test/client/overlay.test.ts`

**Interfaces:**
- Consumes: `resolveGoverning`, `activeMedia` (Task 11); mensagens do canal (Task 12).
- Produces:
```ts
export function selecionavel(el: Element): { ok: true } | { ok: false; motivo: string }
export function escolherAlvo(el: Element, viewportArea: number): Element
export function seletorDe(el: Element): string
export function montarOverlay(root: ShadowRoot, enviar: (m: unknown) => void): void
```

- [ ] **Step 1: Escrever o teste que falha**

`test/client/overlay.test.ts`:

```ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { selecionavel, escolherAlvo, seletorDe } from '../../src/client/overlay.js'

describe('selecionavel', () => {
  it('aceita elemento carimbado', () => {
    document.body.innerHTML = `<h1 data-zk-id="3">x</h1>`
    expect(selecionavel(document.querySelector('h1')!)).toEqual({ ok: true })
  })

  it('RECUSA elemento sem carimbo e explica o porquê', () => {
    document.body.innerHTML = `<h1>x</h1>`
    const r = selecionavel(document.querySelector('h1')!)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.motivo).toContain('JavaScript')
    }
  })
})

describe('escolherAlvo', () => {
  it('desce para o filho quando o candidato é container grande', () => {
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec"><article data-zk-id="2" id="art">x</article></section>`
    const sec = document.getElementById('sec')!
    const art = document.getElementById('art')!

    // section ocupa 90% do viewport, article ocupa 10%
    sec.getBoundingClientRect = () => ({ width: 900, height: 900 }) as DOMRect
    art.getBoundingClientRect = () => ({ width: 300, height: 300 }) as DOMRect

    expect(escolherAlvo(sec, 1000 * 1000).id).toBe('art')
  })

  it('mantém o elemento quando ele é pequeno', () => {
    document.body.innerHTML = `<article data-zk-id="2" id="art">x</article>`
    const art = document.getElementById('art')!
    art.getBoundingClientRect = () => ({ width: 300, height: 300 }) as DOMRect
    expect(escolherAlvo(art, 1000 * 1000).id).toBe('art')
  })
})

describe('seletorDe', () => {
  it('usa id quando existe', () => {
    document.body.innerHTML = `<h1 id="titulo" class="a b">x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('#titulo')
  })

  it('usa as classes quando não há id', () => {
    document.body.innerHTML = `<h1 class="titulo grande">x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('.titulo.grande')
  })

  it('ignora as classes internas do pincel', () => {
    document.body.innerHTML = `<h1 class="titulo zk-hover">x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('.titulo')
  })

  it('cai no nome da tag quando não há id nem classe', () => {
    document.body.innerHTML = `<h1>x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('h1')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run test/client/overlay.test.ts`
Esperado: FAIL — `Cannot find module '../../src/client/overlay.js'`

- [ ] **Step 3: Implementar**

`src/client/overlay.ts`:

```ts
import { activeMedia, resolveGoverning } from './cascade.js'
import type { StampedRule } from '../server/stamp.js'

const CLASSES_INTERNAS = /^zk-/

/**
 * Só é editável o que existe no arquivo fonte. Elemento criado por JavaScript
 * não tem data-zk-id, logo não tem onde ser gravado — e nós dizemos isso na cara
 * do usuário em vez de fingir que funcionou.
 */
export function selecionavel(el: Element): { ok: true } | { ok: false; motivo: string } {
  return el.hasAttribute('data-zk-id')
    ? { ok: true }
    : { ok: false, motivo: 'Este elemento foi criado por JavaScript e não existe no arquivo. Não há onde gravar a edição.' }
}

/** Se o candidato ocupa mais de 40% do viewport, ele é container: desce para o filho. */
export function escolherAlvo(el: Element, viewportArea: number): Element {
  let atual = el
  for (let i = 0; i < 4; i++) {
    const r = atual.getBoundingClientRect()
    if (r.width * r.height <= viewportArea * 0.4) break
    const filho = [...atual.children].find(c => c.hasAttribute('data-zk-id'))
    if (!filho) break
    atual = filho
  }
  return atual
}

/** Seletor estável para o elemento: id > classes do autor > tag. */
export function seletorDe(el: Element): string {
  if (el.id) return `#${el.id}`

  const classes = [...el.classList].filter(c => !CLASSES_INTERNAS.test(c))
  if (classes.length) return classes.map(c => `.${c}`).join('')

  return el.tagName.toLowerCase()
}

/** Monta a UI dentro do shadow root. Chamado só no navegador. */
export function montarOverlay(root: ShadowRoot, enviar: (m: unknown) => void): void {
  const rules = (window as unknown as { __ZK_RULES: StampedRule[] }).__ZK_RULES
  const sha = (window as unknown as { __ZK_SHA: string }).__ZK_SHA

  const style = document.createElement('style')
  style.textContent = `
    .contorno { position: fixed; pointer-events: none; border: 2px solid #F56F10; z-index: 2147483647; }
    .painel { position: fixed; right: 16px; bottom: 16px; background: #16130f; color: #f6f2ec;
              font: 13px/1.4 ui-monospace, monospace; padding: 12px 14px; border-radius: 10px;
              border: 1px solid rgba(246,242,236,.16); min-width: 260px; }
    .painel b { color: #F56F10; }
    .aviso { color: #ffb37a; }
    button { background: #F56F10; color: #16130f; border: 0; border-radius: 6px;
             padding: 6px 10px; font: inherit; font-weight: 600; cursor: pointer; }
  `
  const contorno = document.createElement('div')
  contorno.className = 'contorno'
  contorno.style.display = 'none'

  const painel = document.createElement('div')
  painel.className = 'painel'
  painel.textContent = 'clique num elemento'

  root.append(style, contorno, painel)

  let alvo: Element | null = null

  document.addEventListener('mousemove', e => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    if (!sob || root.contains(sob)) return
    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight)
    const r = el.getBoundingClientRect()
    Object.assign(contorno.style, {
      display: 'block', top: `${r.top}px`, left: `${r.left}px`,
      width: `${r.width}px`, height: `${r.height}px`,
    })
  })

  document.addEventListener('click', e => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    if (!sob || root.contains(sob)) return
    e.preventDefault()
    e.stopPropagation()

    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight)
    const pode = selecionavel(el)
    if (!pode.ok) {
      painel.innerHTML = `<span class="aviso">${pode.motivo}</span>`
      alvo = null
      return
    }

    alvo = el
    const media = activeMedia(rules)
    const gov = resolveGoverning(el, 'font-size', rules, media)
    const atual = getComputedStyle(el).fontSize

    painel.innerHTML = `
      <div><b>${seletorDe(el)}</b></div>
      <div>font-size: ${atual}</div>
      <div>regra: ${gov ? gov.selector : '(nenhuma — vai criar)'}</div>
      <div>${media ? `● ${media}` : '● desktop (regra base)'}</div>
      <div style="margin-top:8px"><button id="menos">A−</button> <button id="mais">A+</button></div>`

    const passo = (delta: number) => () => {
      if (!alvo) return
      const px = Math.round(parseFloat(getComputedStyle(alvo).fontSize) + delta)
      enviar({
        type: 'patch', sha,
        req: {
          selector: gov?.selector ?? seletorDe(alvo),
          prop: 'font-size',
          value: `${px}px`,
          media,
          targetSelector: gov?.selector ?? seletorDe(alvo),
        },
      })
    }
    root.getElementById?.('mais')?.addEventListener('click', passo(2))
    root.getElementById?.('menos')?.addEventListener('click', passo(-2))
  }, true)
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run test/client/overlay.test.ts`
Esperado: PASS, 8 testes.

- [ ] **Step 5: Rodar a suíte inteira e o typecheck**

```bash
npm test
npm run typecheck
```

Esperado: PASS em ambos.

- [ ] **Step 6: Commit**

```bash
git add src/client/overlay.ts test/client/overlay.test.ts
git commit -m "feat: overlay mínimo com seleção, badge de breakpoint e controle de font-size"
```

---

### Task 14: Aceitação ponta a ponta no arquivo real

**Files:**
- Create: `test/aceitacao.test.ts`
- Create: `README.md`

**Interfaces:**
- Consumes: tudo.
- Produces: a prova de que o M1 está pronto.

- [ ] **Step 1: Escrever o teste de aceitação**

`test/aceitacao.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import postcss from 'postcss'
import { serve, type PincelServer } from '../src/server/serve.js'
import { index } from '../src/server/load.js'
import { initRepo } from '../src/server/git.js'

const fixture = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-e2e-'))
  file = join(dir, 'index.html')
  copyFileSync(fixture('landing.html'), file)
  initRepo(dir)
  server = await serve({ file, overlayScript: '/* noop */', useGit: true })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const estado = async () =>
  JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()) as { sha: string }

const patch = (ws: WebSocket, msg: unknown) =>
  new Promise<Record<string, unknown>>(res => {
    ws.once('message', d => res(JSON.parse(String(d))))
    ws.send(JSON.stringify(msg))
  })

const conectar = () =>
  new Promise<WebSocket>(res => {
    const ws = new WebSocket(`ws://localhost:${server.port}`)
    ws.on('open', () => res(ws))
  })

describe('M1 — critério de pronto', () => {
  it('edita o h1 do hero em largura mobile e o desktop fica intacto', async () => {
    const antes = readFileSync(file, 'utf8')
    const ws = await conectar()

    const r = await patch(ws, {
      type: 'patch', sha: (await estado()).sha,
      req: {
        selector: '.hero h1', prop: 'font-size', value: '34px',
        media: '(max-width: 760px)', targetSelector: '.hero h1',
      },
    })
    expect(r.type).toBe('ok')

    const depois = readFileSync(file, 'utf8')

    // 1. o clamp do desktop está intacto
    expect(depois).toContain('font-size: clamp(2.6rem, 7vw, 5.4rem);')

    // 2. o valor novo está DENTRO do @media de 760
    const bloco = depois.slice(depois.indexOf('@media (max-width: 760px)'))
    expect(bloco.slice(0, bloco.indexOf('\n    }'))).toContain('font-size: 34px')

    // 3. o CSS reparseia e ganhou exatamente uma regra
    const a = index(antes), b = index(depois)
    expect(() => postcss.parse(b.css)).not.toThrow()
    let ra = 0, rb = 0
    a.root.walkRules(() => ra++); b.root.walkRules(() => rb++)
    expect(rb).toBe(ra + 1)

    // 4. o diff é pequeno — nada foi reformatado
    const linhasAntes = antes.split('\n'), linhasDepois = depois.split('\n')
    expect(linhasDepois.length).toBe(linhasAntes.length + 1)

    // 5. nenhum carimbo vazou para o disco
    expect(depois).not.toContain('data-zk-id')
    expect(depois).not.toContain('__ZK_RULES')

    // 6. proibições
    expect(depois).not.toContain('!important')
    expect(depois).not.toContain('position: absolute')

    // 7. git registrou a edição
    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: .hero h1')

    ws.close()
  })

  it('sobrevive a edição concorrente do Claude Code', async () => {
    const ws = await conectar()
    const sha = (await estado()).sha

    // alguém reescreve o arquivo por fora
    const atual = readFileSync(file, 'utf8')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(file, atual.replace('<title>', '<title>editado '))

    const r = await patch(ws, {
      type: 'patch', sha,
      req: { selector: '.hero h1', prop: 'font-size', value: '99px', media: null, targetSelector: '.hero h1' },
    })

    expect(r.type).toBe('conflict')
    expect(readFileSync(file, 'utf8')).not.toContain('99px')
    ws.close()
  })

  it('dez edições seguidas não degradam o arquivo', async () => {
    const ws = await conectar()
    for (let i = 0; i < 10; i++) {
      const r = await patch(ws, {
        type: 'patch', sha: (await estado()).sha,
        req: {
          selector: '.hero h1', prop: 'font-size', value: `${30 + i}px`,
          media: '(max-width: 760px)', targetSelector: '.hero h1',
        },
      })
      expect(r.type).toBe('ok')
    }

    const final = readFileSync(file, 'utf8')
    expect(() => postcss.parse(index(final).css)).not.toThrow()
    expect(final).toContain('font-size: 39px')
    expect((final.match(/@media \(max-width: 760px\)/g) ?? []).length).toBe(1)
    expect(final).not.toContain(';;')
    ws.close()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar ou passar**

Run: `npx vitest run test/aceitacao.test.ts`
Esperado: PASS, 3 testes. Se falhar, o defeito está nas tasks anteriores — corrigir lá, não aqui.

- [ ] **Step 3: Verificação manual no Chrome**

```bash
mkdir -p /tmp/pincel-manual
cp /Users/renankennedy/Projetos/Renanzk/zark-ensaios-landing/index.html /tmp/pincel-manual/index.html
npm run pincel -- /tmp/pincel-manual/index.html
```

O runner é `vite-node`, não `node --experimental-strip-types`: o resolvedor ESM do Node não remapeia `.js`→`.ts`, e o projeto inteiro usa import com extensão `.js` (exigência de ESM + TypeScript). O `vite-node` já vem com o vitest. O script `pincel` no `package.json` é `"vite-node src/cli.ts --"`.

Confirmar na tela, um a um:
1. A página abre igual ao original.
2. Passar o mouse desenha contorno laranja no elemento certo.
3. Clicar no `h1` do hero mostra `.hero h1`, o `font-size` atual e a regra governante.
4. Estreitar a janela para menos de 760px muda o badge para `● (max-width: 760px)`.
5. Clicar em `A+` muda a fonte na tela.
6. `git log` na pasta mostra o commit; `git diff HEAD~1` mostra só a linha esperada.
7. Abrir `/tmp/pincel-manual/index.html` num editor: **nenhum `data-zk-id`**.

- [ ] **Step 4: Escrever o README**

`README.md`:

````markdown
# ZARK Pincel

Editor visual para HTML estático que grava as mudanças **no arquivo fonte**, na regra CSS certa e dentro do `@media` certo.

## Uso

```bash
node src/cli.ts caminho/do/index.html
```

Abre o Chrome com o editor. Clique num elemento, ajuste, e a mudança é gravada no arquivo.

## Estado: M1 (espinha dorsal)

Funciona: selecionar elemento, ver a regra governante e o breakpoint ativo, ajustar `font-size`, gravação cirúrgica com commit git por edição.

Ainda não: cor, espaçamento, texto, estrutura, arrastar, handoff para IA. Ver o plano em `docs/superpowers/plans/`.

## Limite conhecido

Elemento criado por JavaScript não existe no arquivo fonte, logo não pode ser editado. O overlay bloqueia a seleção e explica.

## Créditos

Contém código de [ProjectVisBug](https://github.com/GoogleChromeLabs/ProjectVisBug) (Apache-2.0) — ver `third_party/visbug/`. Não afiliado ao Google.
Contém código de [ClickDeck](https://github.com/ningsiii/ClickDeck) (MIT).
````

- [ ] **Step 5: Commit**

```bash
git add test/aceitacao.test.ts README.md
git commit -m "test: aceitação ponta a ponta do M1 no arquivo real"
```

---

## Auto-revisão do plano

**Cobertura da spec:**

| Requisito da spec | Task |
|---|---|
| §5.2 passos 1-2 (parse5 + postcss) | 2, 3 |
| §5.2 passo 3 (carimbo em memória) | 10 |
| §5.2 passos 4-6 (overlay, cascata, breakpoint) | 11, 13 |
| §5.2 passo 7 (canal) | 12 |
| §5.2 passo 8 (contagem de alvos) | 7, 12 |
| §5.2 passo 9 (política) | 7 |
| §5.2 passo 10 (convenção de @media) | 4, 6 |
| §5.2 passo 11 (sha, atômico, git) | 8, 9 |
| §7.2 âncora posicional | 10 |
| §7.3 política de 4 níveis | 7 |
| §7.3 preservação de notação | 5, 7, 14 |
| §7.4 ordem do @media | 6 |
| §9.1 limite do JavaScript | 13 |
| §9.2 armadilha do offset | 3 |
| §10 reparse após escrita | 8 |

**Fora do escopo do M1, adiado por decisão:**
- §5.2 passo 12 (watcher `chokidar`) — o M1 detecta conflito por `sha` e devolve 409, que é a metade que protege o arquivo. A recarga automática do overlay entra no M2.
- Nível 4 da política (inline) — `execute` lança em vez de implementar. O M1 não tem caso que chegue lá; implementar sem caso de uso real seria adivinhação.
- A biblioteca `specificity` foi **removida do plano** na varredura de pré-voo (decisão do Renan, 2026-07-25): o cálculo é próprio na Task 11.

**Conflitos plano × rubrica adjudicados no pré-voo** (decisão do Renan: o plano governa):
- Task 1 tem teste de fixture, que não exercita código de produção. Intencional — protege contra o fixture ser corrompido silenciosamente, o que invalidaria todas as tasks seguintes.
- Task 5 cria stubs que lançam, substituídos na Task 6. Intencional — mantém o gate de revisão entre "editar declaração" e "criar @media", que são as duas operações mais arriscadas do motor.

**Consistência de tipos:** `PatchRequest`, `Decision`, `StampedRule`, `DocContext` e `Governing` são definidos uma vez e importados. `Editor.addRuleTo` é declarado como stub na Task 5 e substituído na Task 6 com a mesma assinatura.

**Placeholders:** nenhum. Todo passo de código tem o código.
