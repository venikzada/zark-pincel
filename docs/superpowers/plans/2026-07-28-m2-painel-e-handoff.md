# ZARK Pincel — M2 (painel completo + handoff para IA) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transformar a espinha dorsal do M1 na ferramenta que o Renan descreveu: editar texto no lugar, mudar cor preservando `var(--x)`, ajustar espaçamento — e, para o que o editor não resolve, gerar um contexto cirúrgico que a IA entende de primeira.

**Architecture:** Tudo assenta no motor do M1 sem alterá-lo. O painel do overlay ganha controles que emitem o mesmo `PatchRequest` já existente; duas operações novas (texto e atributo) entram como níveis próprios na política de gravação; e o handoff é um módulo novo que lê o estado do overlay e escreve artefato em disco.

**Tech Stack:** o do M1. Nenhuma dependência nova além do que já está instalado.

**Spec:** [`../specs/2026-07-25-editor-visual-html-design.md`](../specs/2026-07-25-editor-visual-html-design.md) §8 (M2 e M4)
**Base:** M1 completo — 108 testes, `src/server/{load,css-offsets,convention,apply,policy,write,git,stamp,bundle,serve}.ts`, `src/client/{cascade,overlay}.ts`, `src/cli.ts`.

## Global Constraints

Valem todas as do M1, sem exceção. Repetidas aqui porque cada uma já foi violada uma vez:

- **`postcss` `source.end.offset` é EXCLUSIVO.** Nunca somar `+1`.
- **A última declaração de uma regra pode não ter `;`.**
- **Nunca `!important`.** Nunca empilhar seletor artificialmente.
- **Nunca achatar valor herdado.** Editar no mobile grava no `@media`; o desktop fica intacto.
- **Nunca converter notação de cor.** `var(--lava)` continua `var(--lava)`. O pega-cor oferece as variáveis do arquivo ANTES de hex.
- **Nunca gerar `position:absolute`** a partir de gesto de layout.
- **O carimbo `data-zk-id` nunca vai ao disco.**
- **Escrita atômica** (tmp + rename) e **reparse do CSS após toda escrita**.
- **Proibido `any`, `@ts-ignore`, `@ts-expect-error`, relaxar `tsconfig.json`.**
- **`expect(...).toThrow()` sem matcher casa com qualquer exceção** — sempre discriminar.
- **Nunca dobrar a implementação para um teste passar.** Discordância → PARE e reporte NEEDS_CONTEXT.
- **Nunca fabricar teste que finja exercitar algo.** Não testável sem mock pesado → `it.todo()` explicando.
- **Idioma:** superfície de API exportada em inglês; variáveis locais livres; comentários, mensagens ao usuário e commits em português.
- **Atribuição:** código forkado do ClickDeck (MIT) vive em `third_party/clickdeck/` com a licença original e header de modificação. Proibido usar os nomes "VisBug" ou "Google".
- Versões: as do M1. `esbuild` fixo em `0.21.5`.

## Lição do M1 que vale para todo teste deste plano

Nove defeitos foram encontrados no M1 e **oito estavam no plano, não na execução**. O padrão: os testes cobriam sempre o caso mais simples — um filho, um `@media` que já existia, uma regra sem competidora. **Ao escrever cada teste deste plano, pergunte "e se tiver mais de um?"** e cubra o caso plural. Onde a correção for de comportamento, prove a falsificabilidade: reverta o código, veja o teste falhar, restaure.

---

## Estrutura de arquivos

| Arquivo | Responsabilidade | Novo? |
|---|---|---|
| `src/server/text.ts` | Localizar e substituir o nó de texto de um elemento no fonte | ✅ |
| `src/server/policy.ts` | + operação `set-text`; roteamento por tipo de patch | modificar |
| `src/client/panel/typography.ts` | Controles de tipografia | ✅ |
| `src/client/panel/color.ts` | Pega-cor com variáveis do arquivo primeiro | ✅ |
| `src/client/panel/spacing.ts` | Margin, padding, gap | ✅ |
| `src/client/panel/index.ts` | Monta o painel, roteia para os grupos | ✅ |
| `src/client/edit-text.ts` | Edição in-place com `contenteditable` | ✅ |
| `src/client/handoff.ts` | Gera o artefato de contexto e a linha para colar | ✅ |
| `src/server/handoff-store.ts` | Grava artefato e fila em `.zark-pincel/` | ✅ |
| `third_party/clickdeck/` | Peças MIT forkadas, com atribuição | ✅ |

---

### Task 1: Atribuição e peças forkadas do ClickDeck

**Files:**
- Create: `third_party/clickdeck/LICENSE`, `third_party/clickdeck/NOTICE.md`
- Create: `third_party/clickdeck/css-facts.ts`, `third_party/clickdeck/snap.ts`
- Test: `test/third_party/clickdeck.test.ts`

**Interfaces:**
- Produces: `cssFacts(el: Element): Record<string, string>` — computed styles curados, só o que diverge do default. `computeActiveGuides(...)` e `snapRectToGuides(...)` para o M3.

- [ ] **Step 1: Copiar a licença e escrever o NOTICE**

```bash
cp research/ClickDeck/LICENSE third_party/clickdeck/LICENSE
```

`third_party/clickdeck/NOTICE.md`:

```markdown
# Código de terceiros

## ClickDeck (MIT)
Origem: https://github.com/ningsiii/ClickDeck
Copyright (c) 2026 ClickDeck contributors — licença completa em `LICENSE`.

Arquivos derivados, com modificações:
- `css-facts.ts` — de `src/export/css-facts.ts`
- `snap.ts` — de `src/content/intent-ghost.ts` (funções `computeActiveGuides` e `snapRectToGuides`)

Modificações: remoção do acoplamento à API de extensão, adaptação de tipos ao
TypeScript estrito deste projeto, e tradução de comentários.
```

Cada arquivo copiado começa com:

```ts
/**
 * Derivado de ClickDeck (MIT) — https://github.com/ningsiii/ClickDeck
 * Modificado por ZARK. Licença original em ./LICENSE, detalhes em ./NOTICE.md
 */
```

- [ ] **Step 2: Escrever o teste que falha**

`test/third_party/clickdeck.test.ts`:

```ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cssFacts } from '../../third_party/clickdeck/css-facts.js'

const arq = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')

describe('atribuição', () => {
  it('a licença MIT do ClickDeck está presente', () => {
    expect(arq('../../third_party/clickdeck/LICENSE')).toContain('MIT License')
  })

  it('cada arquivo derivado declara a origem', () => {
    for (const f of ['css-facts.ts', 'snap.ts']) {
      const src = arq(`../../third_party/clickdeck/${f}`)
      expect(src, `${f} sem atribuição`).toContain('Derivado de ClickDeck')
    }
  })
})

describe('cssFacts', () => {
  it('devolve só o que diverge do default', () => {
    document.body.innerHTML = `<p id="a" style="font-size: 22px">x</p>`
    const f = cssFacts(document.getElementById('a')!)
    expect(f['font-size']).toBe('22px')
    // um valor que é o default do navegador não deve aparecer
    expect(Object.keys(f)).not.toContain('float')
  })

  it('não estoura em elemento sem estilo nenhum', () => {
    document.body.innerHTML = `<span id="b">y</span>`
    expect(() => cssFacts(document.getElementById('b')!)).not.toThrow()
  })
})
```

- [ ] **Step 3: Rodar e ver falhar** — `npx vitest run test/third_party/clickdeck.test.ts`, esperado FAIL por módulo inexistente.

- [ ] **Step 4: Portar os arquivos**

Copiar de `research/ClickDeck/src/export/css-facts.ts` e as funções `computeActiveGuides`/`snapRectToGuides` de `research/ClickDeck/src/content/intent-ghost.ts`. Ao portar: remover o que depende de tipos internos do ClickDeck, adaptar ao `strict` (sem `any`), traduzir comentários, e manter o header de atribuição.

**Corrigir ao portar** (defeitos conhecidos, mapeados na pesquisa): se alguma função trouxer o padrão `\\d` dentro de regex literal, corrigir para `\d` — no original isso faz `width: 50%` virar `70px`.

- [ ] **Step 5: Rodar, ver passar, rodar `npm run typecheck` e `npm test`, commitar**

```bash
git add third_party/ test/third_party/
git commit -m "feat: peças MIT do ClickDeck com atribuição"
```

---

### Task 2: Gravar texto no arquivo fonte

O motor do M1 só sabe editar CSS. Editar o texto de um elemento é outra operação: mexe no HTML, não na folha de estilo.

**Files:**
- Create: `src/server/text.ts`
- Test: `test/server/text.test.ts`

**Interfaces:**
- Consumes: `DocContext` (`load.ts`), `Editor` (`apply.ts`).
- Produces:
```ts
export interface TextTarget { zkId: number }
export function findTextRange(ctx: DocContext, zkId: number): [number, number] | null
export function setText(ed: Editor, ctx: DocContext, zkId: number, texto: string): void
export function escapeHtmlText(s: string): string
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/text.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { findTextRange, setText, escapeHtmlText } from '../../src/server/text.js'
import postcss from 'postcss'

const doc = (corpo: string) =>
  index(`<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body>${corpo}</body></html>`)

/** Reparseia — falha em qualquer HTML/CSS quebrado. */
const reparse = (html: string) => {
  const c = index(html)
  expect(() => postcss.parse(c.css)).not.toThrow()
  return c
}

describe('escapeHtmlText', () => {
  it('escapa os três caracteres que quebram markup', () => {
    expect(escapeHtmlText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d')
  })
  it('não escapa aspas — não estamos em contexto de atributo', () => {
    expect(escapeHtmlText('diz "oi"')).toBe('diz "oi"')
  })
})

describe('setText', () => {
  it('troca o texto preservando a tag e os atributos', () => {
    const ctx = doc(`<h1 class="t" id="x">Antes</h1>`)
    const ed = new Editor(ctx)
    // o carimbo é o índice do elemento; o h1 é o primeiro elemento do body
    setText(ed, ctx, 0, 'Depois')
    const out = ed.toString()

    expect(out).toContain('<h1 class="t" id="x">Depois</h1>')
    expect(out).not.toContain('Antes')
    reparse(out)
  })

  it('escapa markup vindo do usuário em vez de injetar', () => {
    const ctx = doc(`<p>oi</p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 0, '<script>alert(1)</script>')
    const out = ed.toString()

    expect(out).not.toContain('<script>alert(1)</script>')
    expect(out).toContain('&lt;script&gt;')
    reparse(out)
  })

  it('funciona quando há VÁRIOS elementos irmãos — não troca o errado', () => {
    const ctx = doc(`<p>um</p><p>dois</p><p>três</p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 1, 'DOIS')          // o segundo
    const out = ed.toString()

    expect(out).toContain('<p>um</p>')
    expect(out).toContain('<p>DOIS</p>')
    expect(out).toContain('<p>três</p>')
    reparse(out)
  })

  it('recusa elemento com filhos elementares, em vez de destruí-los', () => {
    const ctx = doc(`<p>oi <strong>forte</strong></p>`)
    const ed = new Editor(ctx)
    expect(() => setText(ed, ctx, 0, 'novo')).toThrow(/filhos/)
  })

  it('aceita elemento vazio', () => {
    const ctx = doc(`<p></p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 0, 'agora tem')
    expect(ed.toString()).toContain('<p>agora tem</p>')
    reparse(ed.toString())
  })
})
```

- [ ] **Step 2: Rodar e ver falhar** — esperado FAIL por módulo inexistente.

- [ ] **Step 3: Implementar**

`src/server/text.ts`:

```ts
import * as CSSselect from 'css-select'
import { abs, type DocContext } from './load.js'
import type { Editor } from './apply.js'

/**
 * Escapa o que quebraria o markup. NÃO escapa aspas: o texto vai para conteúdo
 * de elemento, não para valor de atributo, e escapar aspas ali sujaria o arquivo.
 */
export function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

interface NoDeTexto {
  type: string
  sourceCodeLocation?: { startOffset: number; endOffset: number }
}

interface ElementoLocalizado {
  name: string
  childNodes?: NoDeTexto[]
  sourceCodeLocation?: {
    startTag?: { endOffset: number }
    endTag?: { startOffset: number }
  }
}

/** Enésimo elemento carimbável do body — mesma ordem que o `stamp` usa. */
function elementoPorZkId(ctx: DocContext, zkId: number): ElementoLocalizado | null {
  const todos = CSSselect.selectAll(
    'body *:not(script):not(style)',
    ctx.doc as never,
  ) as unknown as ElementoLocalizado[]

  const comOrigem = todos.filter(e => e.sourceCodeLocation?.startTag)
  return comOrigem[zkId] ?? null
}

/**
 * Intervalo [início, fim) do CONTEÚDO do elemento no arquivo — entre o fim da
 * tag de abertura e o início da tag de fechamento.
 */
export function findTextRange(ctx: DocContext, zkId: number): [number, number] | null {
  const el = elementoPorZkId(ctx, zkId)
  const loc = el?.sourceCodeLocation
  if (!loc?.startTag || !loc.endTag) return null
  return [loc.startTag.endOffset, loc.endTag.startOffset]
}

/**
 * Substitui o texto do elemento. Recusa elementos que contenham outros
 * elementos — trocar o conteúdo ali apagaria a estrutura do autor.
 */
export function setText(ed: Editor, ctx: DocContext, zkId: number, texto: string): void {
  const el = elementoPorZkId(ctx, zkId)
  if (!el) throw new Error(`elemento ${zkId} não encontrado no arquivo`)

  const temFilhoElemento = (el.childNodes ?? []).some(n => n.type === 'tag' || n.type === 'script')
  if (temFilhoElemento) {
    throw new Error('elemento tem filhos elementares — editar o texto apagaria a estrutura')
  }

  const faixa = findTextRange(ctx, zkId)
  if (!faixa) throw new Error('elemento não tem tag de fechamento no arquivo')

  ed.overwriteRange(faixa[0], faixa[1], escapeHtmlText(texto))
}
```

- [ ] **Step 4: Expor `overwriteRange` no `Editor`**

Em `src/server/apply.ts`, acrescentar à classe:

```ts
  /** Sobrescreve um intervalo bruto do arquivo. Usado por operações de HTML. */
  overwriteRange(inicio: number, fim: number, texto: string): void {
    if (inicio === fim) this.ms.appendLeft(inicio, texto)
    else this.ms.overwrite(inicio, fim, texto)
    this.edits++
  }
```

O ramo do `appendLeft` existe porque `MagicString.overwrite` lança em intervalo vazio, que é o caso do elemento sem conteúdo.

- [ ] **Step 5: Rodar, ver passar, `npm run typecheck`, `npm test`, commitar**

---

### Task 3: A política aceita operação de texto

**Files:**
- Modify: `src/server/policy.ts`
- Test: `test/server/policy-text.test.ts`

**Interfaces:**
- Produces: `PatchRequest` ganha uma variante. O tipo passa a ser união discriminada:
```ts
export type PatchRequest =
  | { kind: 'style'; selector: string; prop: string; value: string; media: string | null; targetSelector: string }
  | { kind: 'text'; zkId: number; texto: string }
```

- [ ] **Step 1: Escrever o teste que falha**

`test/server/policy-text.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, execute, type PatchRequest } from '../../src/server/policy.js'

const doc = () =>
  index(`<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body><p class="a">antes</p></body></html>`)

describe('política com operação de texto', () => {
  it('decide roteia texto para a operação própria', () => {
    const ctx = doc()
    const r: PatchRequest = { kind: 'text', zkId: 0, texto: 'depois' }
    const d = decide(ctx, r)
    expect(d.kind).toBe('set-text')
  })

  it('execute grava o texto', () => {
    const ctx = doc()
    const ed = new Editor(ctx)
    const r: PatchRequest = { kind: 'text', zkId: 0, texto: 'depois' }
    execute(ed, ctx, r, decide(ctx, r))
    expect(ed.toString()).toContain('<p class="a">depois</p>')
  })

  it('operação de texto não conta alvos nem pede confirmação', () => {
    const ctx = doc()
    const d = decide(ctx, { kind: 'text', zkId: 0, texto: 'x' })
    expect(d.targets).toBe(1)
  })

  it('estilo continua funcionando como antes', () => {
    const ctx = doc()
    const r: PatchRequest = {
      kind: 'style', selector: '.a', prop: 'color', value: 'blue',
      media: null, targetSelector: '.a',
    }
    expect(decide(ctx, r).kind).toBe('set-value')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar.**

- [ ] **Step 3: Implementar** — em `policy.ts`, transformar `PatchRequest` na união acima, acrescentar `{ level: 0; kind: 'set-text'; zkId: number; targets: 1 }` ao tipo `Decision`, e rotear no início de `decide` e de `execute`. **Todos os `PatchRequest` existentes ganham `kind: 'style'`** — atualize os testes que os constroem, sem alterar nenhuma asserção.

⚠️ Este passo toca código já revisado. Se alguma asserção existente precisar mudar de VALOR (e não só ganhar o campo `kind`), PARE e reporte NEEDS_CONTEXT.

- [ ] **Step 4: Rodar tudo, `npm run typecheck`, commitar.**

---

### Task 4: Edição de texto in-place no overlay

**Files:**
- Create: `src/client/edit-text.ts`
- Modify: `src/client/overlay.ts`
- Test: `test/client/edit-text.test.ts`

**Interfaces:**
- Produces:
```ts
export function podeEditarTexto(el: Element): { ok: true } | { ok: false; motivo: string }
export function iniciarEdicao(el: HTMLElement, aoConfirmar: (texto: string) => void): () => void
```

- [ ] **Step 1: Escrever o teste que falha**

`test/client/edit-text.test.ts`:

```ts
// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { podeEditarTexto, iniciarEdicao } from '../../src/client/edit-text.js'

describe('podeEditarTexto', () => {
  it('aceita elemento só com texto', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi</p>`
    expect(podeEditarTexto(document.getElementById('a')!)).toEqual({ ok: true })
  })

  it('recusa elemento com filhos elementares e explica', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi <b>forte</b></p>`
    const r = podeEditarTexto(document.getElementById('a')!)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.motivo).toMatch(/estrutura|filhos/i)
  })

  it('recusa elemento sem carimbo', () => {
    document.body.innerHTML = `<p id="a">oi</p>`
    expect(podeEditarTexto(document.getElementById('a')!).ok).toBe(false)
  })
})

describe('iniciarEdicao', () => {
  it('liga contenteditable e desliga ao encerrar', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi</p>`
    const el = document.getElementById('a') as HTMLElement
    const encerrar = iniciarEdicao(el, () => {})

    expect(el.isContentEditable || el.getAttribute('contenteditable') === 'true').toBe(true)
    encerrar()
    expect(el.hasAttribute('contenteditable')).toBe(false)
  })

  it('confirma no Enter com o texto novo, e não deixa o Enter quebrar linha', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    const aoConfirmar = vi.fn()
    iniciarEdicao(el, aoConfirmar)

    el.textContent = 'depois'
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    el.dispatchEvent(ev)

    expect(aoConfirmar).toHaveBeenCalledWith('depois')
    expect(ev.defaultPrevented).toBe(true)
  })

  it('Escape cancela e restaura o texto original', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    const aoConfirmar = vi.fn()
    iniciarEdicao(el, aoConfirmar)

    el.textContent = 'rascunho'
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

    expect(aoConfirmar).not.toHaveBeenCalled()
    expect(el.textContent).toBe('antes')
  })

  it('não deixa o contenteditable sobreviver ao cancelamento', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    iniciarEdicao(el, () => {})
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(el.hasAttribute('contenteditable')).toBe(false)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar.**

- [ ] **Step 3: Implementar**

`src/client/edit-text.ts`:

```ts
/**
 * Edição de texto no lugar. O elemento vira contenteditable durante a edição e
 * volta ao normal ao encerrar — o atributo NUNCA pode sobreviver, senão ficaria
 * no DOM da página do usuário.
 */

export function podeEditarTexto(el: Element): { ok: true } | { ok: false; motivo: string } {
  if (!el.hasAttribute('data-zk-id')) {
    return { ok: false, motivo: 'Este elemento foi criado por JavaScript e não existe no arquivo.' }
  }
  if (el.children.length > 0) {
    return { ok: false, motivo: 'Este elemento contém outros elementos — editar o texto apagaria a estrutura interna.' }
  }
  return { ok: true }
}

export function iniciarEdicao(el: HTMLElement, aoConfirmar: (texto: string) => void): () => void {
  const original = el.textContent ?? ''
  el.setAttribute('contenteditable', 'plaintext-only')
  el.focus()

  const encerrar = (): void => {
    el.removeAttribute('contenteditable')
    el.removeEventListener('keydown', naTecla)
    el.removeEventListener('blur', noBlur)
  }

  const naTecla = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()          // Enter confirma; sem isso quebraria linha
      e.stopPropagation()
      const texto = el.textContent ?? ''
      encerrar()
      if (texto !== original) aoConfirmar(texto)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      el.textContent = original   // restaura antes de encerrar
      encerrar()
    }
  }

  const noBlur = (): void => {
    const texto = el.textContent ?? ''
    encerrar()
    if (texto !== original) aoConfirmar(texto)
  }

  el.addEventListener('keydown', naTecla)
  el.addEventListener('blur', noBlur)
  return encerrar
}
```

- [ ] **Step 4: Ligar no overlay** — duplo-clique num elemento chama `podeEditarTexto`; se ok, `iniciarEdicao` com callback que envia `{ kind:'text', zkId, texto }`. Se não ok, mostra o motivo no painel. **O duplo-clique não pode disparar a seleção normal** — `stopPropagation`.

- [ ] **Step 5: Rodar tudo, typecheck, commitar.**

---

### Task 5: Painel de cor com as variáveis do arquivo primeiro

**Files:**
- Create: `src/client/panel/color.ts`
- Test: `test/client/panel-color.test.ts`

**Interfaces:**
- Produces:
```ts
export interface VariavelCor { nome: string; valor: string }
export function variaveisDeCor(rules: StampedRule[]): VariavelCor[]
export function ehCor(valor: string): boolean
export function montarPegaCor(root: ShadowRoot, vars: VariavelCor[], atual: string, aoEscolher: (v: string) => void): HTMLElement
```

- [ ] **Step 1: Escrever o teste que falha**

`test/client/panel-color.test.ts`:

```ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { variaveisDeCor, ehCor } from '../../src/client/panel/color.js'
import type { StampedRule } from '../../src/server/stamp.js'

const REGRAS: StampedRule[] = [
  { selector: ':root', media: null, props: ['--lava', '--bg', '--espaco'] },
  { selector: '.a', media: null, props: ['color'] },
]

describe('ehCor', () => {
  it('reconhece as notações que aparecem em CSS real', () => {
    for (const v of ['#F56F10', '#fff', 'rgb(1,2,3)', 'rgba(1,2,3,.5)', 'hsl(1 2% 3%)', 'red', 'var(--lava)']) {
      expect(ehCor(v), v).toBe(true)
    }
  })
  it('rejeita o que não é cor', () => {
    for (const v of ['24px', '1.5', 'sans-serif', 'clamp(1rem, 2vw, 3rem)']) {
      expect(ehCor(v), v).toBe(false)
    }
  })
})

describe('variaveisDeCor', () => {
  it('lista as variáveis do arquivo cujo valor é cor', () => {
    // valores vêm do computed style do :root
    document.documentElement.style.setProperty('--lava', '#F56F10')
    document.documentElement.style.setProperty('--bg', '#0c0b0a')
    document.documentElement.style.setProperty('--espaco', '24px')

    const vars = variaveisDeCor(REGRAS)
    const nomes = vars.map(v => v.nome)

    expect(nomes).toContain('--lava')
    expect(nomes).toContain('--bg')
    expect(nomes).not.toContain('--espaco')   // não é cor
  })

  it('devolve lista vazia sem estourar quando não há :root', () => {
    expect(() => variaveisDeCor([{ selector: '.x', media: null, props: ['color'] }])).not.toThrow()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar.**

- [ ] **Step 3: Implementar.** `ehCor` por reconhecimento de notação; `variaveisDeCor` lê os `props` que começam com `--` das regras `:root`, resolve o valor via `getComputedStyle(document.documentElement).getPropertyValue(nome)`, e filtra por `ehCor`. O `montarPegaCor` renderiza **primeiro** as variáveis como amostras clicáveis, e só depois um `<input type="color">` como saída de escape — e ao escolher uma variável, o valor emitido é `var(--nome)`, nunca o hex resolvido.

- [ ] **Step 4: Teste de integração da garantia central**

Acrescente ao mesmo arquivo:

```ts
it('escolher uma variável emite var(--nome), NUNCA o hex resolvido', () => {
  // este é o teste que protege o design system do cliente
  const emitido: string[] = []
  document.documentElement.style.setProperty('--lava', '#F56F10')
  const root = document.createElement('div').attachShadow({ mode: 'open' })
  const el = montarPegaCor(root, [{ nome: '--lava', valor: '#F56F10' }], 'red', v => emitido.push(v))
  root.append(el)

  const amostra = root.querySelector('[data-var="--lava"]') as HTMLElement
  amostra.click()

  expect(emitido).toEqual(['var(--lava)'])
  expect(emitido[0]).not.toContain('#F56F10')
})
```

- [ ] **Step 5: Rodar tudo, typecheck, commitar.**

---

### Task 6: Painel de tipografia e espaçamento

**Files:**
- Create: `src/client/panel/typography.ts`, `src/client/panel/spacing.ts`, `src/client/panel/index.ts`
- Modify: `src/client/overlay.ts` (usar o painel novo)
- Test: `test/client/panel.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Controle { prop: string; rotulo: string; tipo: 'passo' | 'opcoes' | 'texto'; passo?: number; unidade?: string; opcoes?: string[] }
export const TIPOGRAFIA: Controle[]
export const ESPACAMENTO: Controle[]
export function montarPainel(root: ShadowRoot, ctx: ContextoDoPainel): HTMLElement
```

- [ ] **Step 1: Escrever o teste que falha** — cobrindo: cada controle emite `PatchRequest` com a `prop` certa; o passo de `font-size` respeita a unidade do valor atual (não converte `rem` em `px`); o badge de breakpoint aparece; e o diálogo de "essa regra atinge N elementos" aparece quando o servidor responde `confirm`.

**Cubra o caso plural:** um controle que funcione com uma propriedade e quebre com outra é o defeito típico aqui.

- [ ] **Step 2-5:** implementar, rodar, typecheck, commitar.

**Controles do M2** (declarativos, para o painel ser dados e não `if`):

```ts
export const TIPOGRAFIA: Controle[] = [
  { prop: 'font-size',      rotulo: 'Tamanho',    tipo: 'passo',   passo: 1 },
  { prop: 'font-weight',    rotulo: 'Peso',       tipo: 'opcoes',  opcoes: ['300','400','500','600','700'] },
  { prop: 'line-height',    rotulo: 'Entrelinha', tipo: 'passo',   passo: 0.05 },
  { prop: 'letter-spacing', rotulo: 'Kerning',    tipo: 'passo',   passo: 0.005, unidade: 'em' },
  { prop: 'text-align',     rotulo: 'Alinhar',    tipo: 'opcoes',  opcoes: ['left','center','right'] },
  { prop: 'text-transform', rotulo: 'Caixa',      tipo: 'opcoes',  opcoes: ['none','uppercase','capitalize'] },
]

export const ESPACAMENTO: Controle[] = [
  { prop: 'margin-top',    rotulo: 'Margem topo',   tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'margin-bottom', rotulo: 'Margem baixo',  tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'padding',       rotulo: 'Recheio',       tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'gap',           rotulo: 'Espaço entre',  tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'opacity',       rotulo: 'Opacidade',     tipo: 'passo', passo: 0.05 },
  { prop: 'border-radius', rotulo: 'Canto',         tipo: 'passo', passo: 2, unidade: 'px' },
]
```

**Regra dura do passo:** se o valor atual está em `rem`, o passo é em `rem`; se está em `px`, em `px`. **Nunca converter a unidade do autor** — é a mesma família de garantia do "nunca achatar valor herdado".

---

### Task 7: Handoff para IA — o artefato de contexto

**Files:**
- Create: `src/server/handoff-store.ts`, `src/client/handoff.ts`
- Test: `test/server/handoff.test.ts`, `test/client/handoff.test.ts`

**Interfaces:**
- Produces:
```ts
// cliente
export interface ContextoElemento {
  seletor: string; xpath: string; zkId: number
  linhaNoArquivo: number | null
  html: string; htmlVizinhos: string
  regras: { selector: string; media: string | null; props: string[] }[]
  cssFacts: Record<string, string>
  breakpointAtivo: string | null
}
export function coletarContexto(el: Element, rules: StampedRule[]): ContextoElemento
export function xpathDe(el: Element): string

// servidor
export function gravarPedido(dir: string, ctx: ContextoElemento, pedido: string): { arquivo: string; linha: string }
```

- [ ] **Step 1: Escrever o teste que falha**

Pontos que os testes precisam provar:
- `xpathDe` gera XPath **posicional** com índices, e dois irmãos idênticos recebem XPaths diferentes. *(Cubra o caso plural — é o ponto inteiro do XPath.)*
- `coletarContexto` traz a linha do arquivo (vinda do `data-zk-id` resolvido no servidor) e não `null` quando o elemento existe no fonte.
- `gravarPedido` cria `.zark-pincel/pedidos/<tag>_<id>.json` e **acrescenta** em `.zark-pincel/pendentes.md` sem apagar o que já estava.
- A linha devolvida para o clipboard contém o pedido em português **e** a referência ao arquivo.
- Dois pedidos seguidos geram dois arquivos distintos e duas linhas na fila.

- [ ] **Step 2-5:** implementar, rodar, typecheck, commitar.

**Formato da linha para colar** (ideia reimplementada do stagewise — o código deles é AGPL, o formato não é código):

```
põe um selo de "novo" no canto [](.zark-pincel/pedidos/article_card-3.json)
```

**Regra:** o artefato vai **inteiro** para a IA quando referenciado; truncar perde a intenção. O `.zark-pincel/` entra no `.gitignore` do projeto do cliente.

---

### Task 8: O botão de handoff no overlay

**Files:**
- Modify: `src/client/overlay.ts`, `src/server/serve.ts` (mensagem `handoff` no protocolo)
- Test: `test/server/serve-handoff.test.ts`

- [ ] Campo de texto no painel: "o que você quer aqui?" → botão **Pedir pra IA**.
- [ ] Ao enviar: cliente coleta contexto, manda `{ type:'handoff', ctx, pedido }`; servidor grava e devolve `{ type:'handoff-ok', linha }`; overlay copia a linha para o clipboard e confirma na tela.
- [ ] Teste ponta a ponta pelo WebSocket, como os do M1.
- [ ] O `PatchRequest` da guarda de tipo `ehPatch` precisa aceitar a mensagem nova **sem afrouxar a validação existente**.

---

### Task 9: Aceitação do M2

**Files:**
- Create: `test/aceitacao-m2.test.ts`
- Modify: `README.md`

Critério de pronto, contra cópia do arquivo real:
1. Editar o texto de um `<p>` grava no HTML, escapado, sem tocar em mais nada.
2. Trocar cor escolhendo `var(--lava)` grava **`var(--lava)`**, não hex.
3. Ajustar `padding` em largura mobile grava dentro do `@media (max-width: 760px)`.
4. Um pedido de handoff cria o JSON e a linha na fila, e o JSON contém a linha do arquivo.
5. Dez operações misturadas (texto, cor, espaço) seguidas: CSS reparseia, HTML reparseia, sem `;;`, sem `data-zk-id` no disco, um commit git por operação.
6. Nenhuma operação produz `!important` nem `position:absolute`.

- [ ] Verificação manual no Chrome (feita pelo dono do projeto, não pelo implementador).

---

## Fora do escopo do M2 (declarado)

- **Arrastar com snap ao layout** e reordenação — vai para o M3. O `snap.ts` da Task 1 já entra portado, sem consumidor.
- **Duplicar, deletar, esconder, trocar imagem** — M3.
- **Recarga automática do overlay** quando o arquivo muda por fora (o `chokidar`) — o M1 já devolve 409 e protege o arquivo; a recarga é conforto.
- **Nível 4 da política (inline)** continua lançando; nenhum caso do M2 chega lá.
