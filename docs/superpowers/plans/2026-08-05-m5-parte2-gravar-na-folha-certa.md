# M5 (parte 2) — gravar na folha certa

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O ZARK Pincel abre um HTML cujo CSS vive em arquivos `.css` separados e grava a edição **no arquivo que de fato governa o elemento**. É o milestone que faz `design-system-apps/html/index.html` — que hoje nem abre — funcionar.

**Architecture:** A parte 1 já entregou `DocContext.fontes` (todas as folhas, cada uma com arquivo, sha, offset-base e AST próprios) e `fonteDaRegra(ctx, rule)`. Falta o resto do motor deixar de assumir uma fonte só. A ordem das tasks é deliberada: **a escrita migra ANTES da leitura**. Enquanto a busca só devolver regras da fonte de compatibilidade, um `Editor` que já saiba gravar em qualquer fonte é inofensivo; o inverso — a busca achar uma regra externa antes de a escrita saber lidar com ela — reproduz exatamente a corrupção de HTML que o review final da parte 1 pegou.

**Tech Stack:** TypeScript estrito, Node 20+, parse5, postcss, magic-string, css-select, vitest, happy-dom, Chrome real via CDP.

## Global Constraints

- Proibido `any`, `@ts-ignore`, `@ts-expect-error`, e relaxar `tsconfig.json`.
- Nunca dobrar a implementação para um teste passar → PARE e reporte NEEDS_CONTEXT.
- Nunca alterar asserção ou valor esperado de teste existente. **Exceção declarada, só na Task 4:** os testes que hoje travam "documento sem `<style>` é recusado" precisam inverter, porque é justamente o comportamento que este plano existe para mudar. Nenhuma outra.
- `toThrow()` sempre com matcher.
- Nunca fabricar teste que finja exercitar algo → `it.todo()` explicando.
- Comentários e mensagens de erro em português; não traduza nomes de API que já existem.
- `npm run typecheck` limpo e grep de `any`/`ts-ignore` vazio são condição para DONE.
- **Ao escrever cada teste, pergunte "e se tiver mais de um?"** — 8 dos 9 defeitos do M1 vieram de testes que só cobriam o caso simples. Aqui "mais de um" é o tema inteiro.
- Falsificabilidade obrigatória: reverter a correção, ver o teste falhar, restaurar, colar a saída real no relatório.

## Sobre o nível de detalhe das tasks

A Task 1 traz o código dos testes por extenso, porque é a que pode perder trabalho do
usuário — meia edição gravada entre dois arquivos. As Tasks 2, 3 e 4 trazem os testes
**especificados**, não escritos: cada um diz o cenário, a ação e o resultado esperado, sem
ambiguidade, mas o código é do implementador.

Isso é decisão consciente, não descuido. O que **não** é aceitável: se algum teste
especificado não puder ser escrito exatamente como descrito — porque o cenário não se monta,
porque a asserção é ambígua, ou porque exigiria mudar algo fora da task — **PARE e reporte
NEEDS_CONTEXT**. Aproximar o teste do que é fácil de escrever é a forma mais comum de um
plano virar teatro.

## A regra que domina este plano

**Meia edição aplicada é pior que edição nenhuma.** Uma edição pode tocar dois arquivos. Se o segundo falhar depois de o primeiro ter sido gravado, o projeto do usuário fica num estado que nem ele nem a ferramenta sabem descrever — e o desfazer, que guarda o conteúdo de um arquivo só por passo, não consegue voltar. Todas as conferências acontecem antes de qualquer gravação.

## O que a parte 1 entregou (você consome isto)

```typescript
// src/server/load.ts
export interface FonteCss {
  tipo: 'inline' | 'arquivo'
  arquivo: string        // caminho absoluto e REAL
  css: string
  base: number           // offset onde o CSS começa dentro do arquivo
  fim: number            // base + css.length, em unidades de String
  ordem: number          // posição no documento — a cascata
  root: Root             // postcss.parse(css)
  sha: string            // sha do ARQUIVO inteiro
  textoDoArquivo: string // texto integral do arquivo
}
export interface DocContext {
  html: string; doc: unknown; sha: string
  fontes: FonteCss[]
  ignoradas: FolhaIgnorada[]
  css: string; root: Root; cssStart: number   // @deprecated — saem na Task 4
}
export function abs(fonte: FonteCss, cssOffset: number): number
export function abs(ctx: DocContext, cssOffset: number): number   // @deprecated
export function fonteDaRegra(ctx: DocContext, rule: Rule): FonteCss | null
```

`fonteDaRegra` compara `rule.root()` com `fonte.root` **por identidade**. Dois `<style>` no mesmo HTML são duas fontes no mesmo arquivo — comparar caminho devolveria a errada.

## Estrutura de arquivos

| Arquivo | Task | Responsabilidade |
|---|---|---|
| `src/server/apply.ts` | 1 | `Editor` com um `MagicString` por ARQUIVO |
| `src/server/write.ts` | 1 | `writeAllAtomic` — confere todos os shas antes de gravar qualquer um |
| `src/server/css-sources.ts` | 2 | dedupe, auto-referência, `<base href>` |
| `src/server/convention.ts` | 3 | `findRule`/`findMedia`/`detectConvention` sobre N fontes |
| `src/server/stamp.ts` | 3 | `__ZK_RULES` reúne as fontes em ordem de documento |
| `src/server/policy.ts` | 4 | nível 3 escolhe a folha certa; nível 5 nasce na folha da regra |
| `src/server/serve.ts` | 4 | sha por arquivo, commit único, folhas invisíveis, fim da compat |

---

### Task 1: Escrita em N arquivos

**Files:**
- Modify: `src/server/apply.ts`, `src/server/write.ts`
- Test: `test/server/apply-multi.test.ts` (criar), `test/server/write.test.ts`

**Interfaces:**
- Consumes: `FonteCss`, `abs(fonte, off)`, `fonteDaRegra` da parte 1.
- Produces:

```typescript
// apply.ts — a classe mantém o nome e os métodos; muda o que ela escreve em cima
export class Editor {
  constructor(ctx: DocContext)
  get dirty(): boolean
  /** Conteúdo final de cada arquivo TOCADO. Chave: caminho absoluto. */
  arquivosAlterados(): Map<string, string>
  /** @deprecated Só o arquivo HTML. Existe enquanto serve.ts não migra (Task 4). */
  toString(): string
  // setDeclValue, addDecl, addRuleTo, ensureMedia, insertRuleAfter, overwriteRange: assinaturas inalteradas
}

// write.ts
export interface ArquivoParaGravar { arquivo: string; conteudo: string; shaEsperado: string }
/** Grava todos ou nenhum. Devolve arquivo -> sha novo. */
export function writeAllAtomic(arquivos: ArquivoParaGravar[]): Map<string, string>
```

**Regras:**
- O `MagicString` é indexado por **arquivo**, não por fonte: dois `<style>` no mesmo HTML compartilham o mesmo texto base (`fonte.textoDoArquivo`), e dois `MagicString` sobre o mesmo texto perderiam edições um do outro.
- Cada método deriva a fonte da regra com `fonteDaRegra` e usa `abs(fonte, …)`. Regra sem fonte conhecida **lança** com mensagem explícita — nunca escreve no arquivo errado por omissão.
- `writeAllAtomic` confere **todos** os shas antes de gravar **qualquer** arquivo, e reconfere o sha de cada arquivo imediatamente antes do seu próprio `rename` (a janela TOCTOU que `writeAtomic` já fecha, agora por arquivo).
- A checagem de reparse do CSS passa a receber o CSS da fonte diretamente, em vez de `index(conteudo).css`. **Isto é obrigatório**: o caminho atual lança "Nenhum CSS editável" para todo `.css` puro (obrigação 5 herdada da parte 1).

- [ ] **Step 1: Write the failing test**

```typescript
// test/server/apply-multi.test.ts
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { writeAllAtomic, ShaConflictError } from '../../src/server/write.js'
import type { Rule } from 'postcss'

let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })

/** Projeto com uma folha externa e um <style>, ambos declarando `.card`. */
function projeto(): { html: string; css: string } {
  dir = mkdtempSync(join(tmpdir(), 'multi-'))
  const css = join(dir, 'components.css')
  const html = join(dir, 'index.html')
  writeFileSync(css, '.card { padding: 8px; }\n', 'utf8')
  writeFileSync(html, `<html><head>
<link rel="stylesheet" href="components.css">
<style>.titulo { font-size: 20px; }</style>
</head><body><div class="card"><h1 class="titulo">Oi</h1></div></body></html>
`, 'utf8')
  return { html, css }
}

/** A regra `seletor` dentro da fonte de índice `i`. */
const regraDa = (ctx: ReturnType<typeof load>, i: number, seletor: string): Rule => {
  let achada: Rule | null = null
  ctx.fontes[i]!.root.walkRules(r => { if (r.selector === seletor) achada = r })
  if (!achada) throw new Error(`regra ${seletor} não existe na fonte ${i}`)
  return achada
}

describe('Editor sobre N arquivos', () => {
  it('editar regra da folha EXTERNA marca só o .css — o HTML não entra no conjunto', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 0, '.card'), 'padding', '16px')
    const alterados = ed.arquivosAlterados()

    expect([...alterados.keys()]).toEqual([css])
    expect(alterados.get(css)).toContain('padding: 16px')
    expect(alterados.has(html)).toBe(false)
  })

  it('editar regra do <style> marca só o HTML', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 1, '.titulo'), 'font-size', '30px')
    const alterados = ed.arquivosAlterados()

    expect([...alterados.keys()]).toEqual([html])
    expect(alterados.get(html)).toContain('font-size: 30px')
    expect(alterados.has(css)).toBe(false)
  })

  it('plural: uma edição que toca AS DUAS folhas devolve os dois arquivos, cada um com a sua mudança', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 0, '.card'), 'padding', '16px')
    ed.setDeclValue(regraDa(ctx, 1, '.titulo'), 'font-size', '30px')
    const alterados = ed.arquivosAlterados()

    expect(alterados.size).toBe(2)
    expect(alterados.get(css)).toContain('padding: 16px')
    expect(alterados.get(css)).not.toContain('font-size')
    expect(alterados.get(html)).toContain('font-size: 30px')
    expect(alterados.get(html)).not.toContain('padding: 16px')
  })

  it('DOIS <style> no mesmo HTML compartilham o mesmo texto base — nenhuma edição se perde', () => {
    dir = mkdtempSync(join(tmpdir(), 'dois-style-'))
    const html = join(dir, 'index.html')
    writeFileSync(html, `<html><head>
<style>.a { color: red; }</style>
<style>.b { color: blue; }</style>
</head><body></body></html>
`, 'utf8')
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 0, '.a'), 'color', 'green')
    ed.setDeclValue(regraDa(ctx, 1, '.b'), 'color', 'purple')
    const saida = ed.arquivosAlterados().get(html) ?? ''

    // As DUAS têm que sobreviver. Um MagicString por FONTE perderia a primeira.
    expect(saida).toContain('color: green')
    expect(saida).toContain('color: purple')
  })

  it('regra órfã (de um root que não é de nenhuma fonte) é RECUSADA, não gravada às cegas', () => {
    const { html } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)
    const outroCtx = load(html)   // roots diferentes, mesmo conteúdo

    expect(() => ed.setDeclValue(regraDa(outroCtx, 0, '.card'), 'padding', '16px'))
      .toThrow(/não pertence a nenhuma folha/)
  })
})

describe('writeAllAtomic — todos ou nenhum', () => {
  it('grava os dois arquivos e devolve o sha novo de cada um', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const fonteCss = ctx.fontes[0]!
    const fonteHtml = ctx.fontes[1]!

    const shas = writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: fonteCss.sha },
      { arquivo: html, conteudo: ctx.html.replace('20px', '30px'), shaEsperado: fonteHtml.sha },
    ])

    expect(shas.size).toBe(2)
    expect(readFileSync(css, 'utf8')).toContain('16px')
    expect(readFileSync(html, 'utf8')).toContain('30px')
    expect(shas.get(css)).not.toBe(fonteCss.sha)
  })

  it('sha divergente no SEGUNDO arquivo: o PRIMEIRO não pode ter sido tocado', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const cssAntes = readFileSync(css, 'utf8')
    const htmlAntes = readFileSync(html, 'utf8')

    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha },
      { arquivo: html, conteudo: 'qualquer coisa', shaEsperado: 'sha-que-nao-bate' },
    ])).toThrow(ShaConflictError)

    // meia edição aplicada é pior que edição nenhuma
    expect(readFileSync(css, 'utf8')).toBe(cssAntes)
    expect(readFileSync(html, 'utf8')).toBe(htmlAntes)
  })

  it('CSS inválido em UMA das folhas impede a gravação das DUAS', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const cssAntes = readFileSync(css, 'utf8')

    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha },
      { arquivo: html, conteudo: ctx.html.replace('.titulo {', '.titulo {{{'), shaEsperado: ctx.fontes[1]!.sha },
    ])).toThrow()

    expect(readFileSync(css, 'utf8')).toBe(cssAntes)
  })

  it('um .css PURO é validado como CSS — não passa por index(), que exigiria <style>', () => {
    const { css } = projeto()
    const ctx = load(join(dir, 'index.html'))

    // Se a validação ainda usasse index(conteudo).css, isto lançaria
    // "Nenhum CSS editável" para um conteúdo que é CSS perfeitamente válido.
    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha },
    ])).not.toThrow()
    expect(readFileSync(css, 'utf8')).toContain('16px')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/server/apply-multi.test.ts`
Expected: FAIL — `ed.arquivosAlterados is not a function` e `writeAllAtomic` não existe.

- [ ] **Step 3: Implementar**

Em `write.ts`: extraia a validação de CSS para receber o texto do CSS (não o do arquivo inteiro) e mantenha `writeAtomic` funcionando como está — `serve.ts` só migra na Task 4. `writeAllAtomic` faz duas passadas: confere todos os shas e valida todos os CSS; só então grava um por um, cada gravação reconferindo o próprio sha antes do `rename`, e limpando o temporário em caso de erro.

Em `apply.ts`: substitua o `MagicString` único por um `Map<string, MagicString>` criado sob demanda a partir de `fonte.textoDoArquivo`. Cada método começa resolvendo `const fonte = fonteDaRegra(this.ctx, rule)` e lança se for `null`. `toString()` continua devolvendo o do arquivo HTML, para `serve.ts` não quebrar antes da Task 4.

- [ ] **Step 4: Run test to verify it passes, and the WHOLE suite**

Run: `npm test && npm run typecheck`
Expected: tudo verde. Nada de comportamento mudou — a busca ainda só devolve regras da fonte de compatibilidade.

- [ ] **Step 5: Falsificabilidade**

Faça `writeAllAtomic` gravar o primeiro arquivo antes de conferir o sha do segundo. Rode: o teste "sha divergente no SEGUNDO arquivo" tem que falhar mostrando o primeiro arquivo já alterado. Restaure e cole as duas saídas.

- [ ] **Step 6: Commit**

```bash
git add src/server/apply.ts src/server/write.ts test/server/apply-multi.test.ts test/server/write.test.ts
git commit -m "feat(css): Editor grava por arquivo e writeAllAtomic é todos-ou-nenhum"
```

---

### Task 2: As armadilhas da descoberta

**Files:**
- Modify: `src/server/css-sources.ts`
- Test: `test/server/css-sources.test.ts`

São as obrigações herdadas da parte 1. Cada uma vira perda de dado assim que a Task 4 ligar a gravação em folha externa, então elas entram **antes**.

**Regras:**
1. **Dedupe por arquivo.** `<link href="a.css">` + `<link href="./a.css">` + `<link href="sub/../a.css">` hoje produzem três fontes do mesmo arquivo, com `root` distintos. Editar duas regras que caíram em roots diferentes é update perdido. Deduplique por `arquivo` (já canônico), mantendo a **primeira** ocorrência — é a posição dela na cascata que vale.
2. **Caixa do nome no macOS.** `realpathSync` não canoniza caixa. Se o arquivo em disco chama `Tokens.css` e a fonte carrega `/…/tokens.css`, o `rename` da gravação **renomeia o arquivo do usuário** — e quebra a página em deploy Linux. Confirme o nome real com `readdirSync` do diretório e use-o.
3. **Auto-referência.** `<link rel="stylesheet" href="index.html">` no próprio HTML vira fonte com `base: 0` e `css` = o HTML inteiro. Recuse `alvoReal === arquivoHtmlReal`, com motivo novo `'auto-referencia'`.
4. **`<base href>`.** Com `<base href="assets/">` o navegador carrega `assets/tokens.css` e a ferramenta resolve `./tokens.css` — a gravação iria para o arquivo errado, e o usuário veria a página não mudar e outro arquivo mudar sozinho. **Honre o `<base href>`** quando ele for relativo e resolver para dentro da pasta; quando for absoluto ou apontar para fora, trate todas as folhas relativas como `'fora-da-pasta'` em vez de adivinhar.

**Testes obrigatórios:**
1. Três `href` diferentes para o mesmo arquivo → **uma** fonte, com a `ordem` da primeira.
2. `Tokens.css` no disco e `href="tokens.css"` → `arquivo` traz `Tokens.css` (o nome real). Marque `it.skip` com comentário se o sistema de arquivos do CI for sensível a caixa, onde o cenário não existe.
3. `href="index.html"` → recusado com motivo `'auto-referencia'`.
4. `<base href="assets/">` + `href="tokens.css"` com o arquivo em `assets/tokens.css` → resolve para `assets/tokens.css`.
5. `<base href="https://cdn/">` + `href="tokens.css"` → a folha vira `'fora-da-pasta'`, não é lida.
6. Regressão: documento sem `<base>` continua resolvendo igual.

- [ ] **Steps 1-6:** TDD normal, falsificabilidade no teste 1 (remova o dedupe, veja três fontes) e no teste 2.

```bash
git add src/server/css-sources.ts test/server/css-sources.test.ts
git commit -m "fix(css): dedupe por arquivo, nome real no macOS, auto-referencia e <base href>"
```

---

### Task 3: Leitura sobre N fontes

**Files:**
- Modify: `src/server/convention.ts`, `src/server/stamp.ts`
- Test: `test/server/convention.test.ts`, `test/server/stamp.test.ts`

Agora é seguro: o `Editor` já sabe gravar em qualquer fonte.

**Regras:**
- `detectConvention` conta os `@media` de **todas** as fontes.
- `findRule` percorre as fontes em ordem crescente e devolve a **ÚLTIMA** correspondência do conjunto — a que vence a cascata. Isto também fecha o defeito adiado desde o M1 (`findRule` devolvia a primeira), que deixou de ser teórico: duas folhas declarando `.card` é o caso normal.
- `findMedia` passa a receber a **fonte** onde procurar (`findMedia(fonte, params)`) — criar um `@media` numa folha e a regra em outra produz CSS incoerente.
- `stamp` reúne as regras percorrendo as fontes em ordem e acrescenta `fonte: number` (a `ordem`) a cada `StampedRule`. Os campos existentes não mudam de formato.

**Testes obrigatórios:**
1. `.card` nas DUAS folhas → `findRule` devolve o da folha de ordem maior.
2. `.card` só na externa → `findRule` acha o da externa.
3. `detectConvention` soma os `@media` das duas folhas.
4. `__ZK_RULES` traz as regras das duas, e as da folha 1 vêm DEPOIS das da folha 0.
5. Regressão: documento de uma fonte só produz `__ZK_RULES` idêntico ao de antes — compare com um literal.

- [ ] **Steps 1-6:** TDD normal. Falsificabilidade no teste 1 (devolva a primeira correspondência, veja falhar).

```bash
git add src/server/convention.ts src/server/stamp.ts test/server/convention.test.ts test/server/stamp.test.ts
git commit -m "feat(css): busca de regra, convencao e carimbo percorrem todas as folhas"
```

---

### Task 4: Política, servidor, e o fim da compatibilidade

**Files:**
- Modify: `src/server/policy.ts`, `src/server/serve.ts`, `src/server/load.ts`
- Test: `test/server/policy.test.ts`, `test/server/serve.test.ts`, `test/aceitacao.test.ts`, `test/aceitacao-chrome.test.ts`
- Create: `test/fixtures/externo/{index.html,tokens.css,components.css}`

**Regras:**
- **Nível 3:** a regra nova vai para a **última fonte editável em ordem de documento**. Sem nenhuma, cai para o nível 4 (inline) com o motivo declarado.
- **Nível 5 (só este):** a classe modificadora nasce na **mesma fonte** da regra original, logo depois dela. Em outra folha, a ordem entre folhas mudaria quem vence.
- **Sha:** o servidor confere o sha do HTML (que o cliente conhece) **e** o de cada folha contra o disco. Folha mexida por fora → `conflict`, igual ao HTML.
- **Commit:** um por edição, ainda que toque vários arquivos.
- **Folhas invisíveis:** `window.__ZK_IGNORADAS` leva a contagem por motivo, e a barra informa quantas folhas ela não enxerga. É o que evita a ferramenta parecer errada quando uma regra vem de CSS remoto.
- **Fim da compatibilidade:** `ctx.css`, `ctx.root`, `ctx.cssStart` e a sobrecarga `abs(ctx, …)` **saem**. A guarda que recusa documento sem `<style>` sai junto — é o comportamento que este plano existe para mudar.

**Exceção autorizada a testes existentes:** os testes que hoje afirmam que um documento sem `<style>` é recusado precisam inverter. Nenhuma outra asserção pode mudar.

**O fixture** reproduz a forma do `design-system-apps` real: `index.html` **sem nenhum `<style>`**, um `<link>` para o Google Fonts (remoto), e dois `<link>` locais. `tokens.css` define variáveis; `components.css` usa as variáveis e declara `.card` com um `@media`.

**Testes obrigatórios:**
1. **O critério do milestone:** o fixture abre.
2. Editar `.card` grava em `components.css`; `index.html` e `tokens.css` ficam byte a byte idênticos.
3. Nível 3 com duas folhas: a regra nova nasce na de ordem maior.
4. Nível 5 com a regra original na folha externa: a modificadora nasce **na folha externa**.
5. Folha `.css` mexida por fora entre o carregamento e a gravação → `conflict`, nenhum arquivo alterado.
6. Uma edição que toca dois arquivos gera **um** commit.
7. Editar em largura mobile grava no `@media` **do `components.css`**; o desktop fica intacto.
8. Em Chrome real: abrir o fixture, clicar num card, `ArrowUp`, e confirmar que só `components.css` mudou.
9. Em Chrome real: a barra informa 1 folha invisível (a remota).

- [ ] **Steps 1-6:** TDD normal. Mate todo Chrome que abrir.

```bash
git add src/server/policy.ts src/server/serve.ts src/server/load.ts test/
git commit -m "feat(css): grava na folha que governa o elemento; fim da camada de compatibilidade"
```

---

## Critérios de pronto do M5 (spec §5.6)

| # | Critério | Onde é provado |
|---|---|---|
| 1 | `design-system-apps/html/index.html` abre | Task 4, teste 1 |
| 2 | Edição de regra do `components.css` grava lá; o HTML não é tocado | Task 4, teste 2; Task 1, teste 1 |
| 3 | Regra nas duas folhas: vence a de ordem maior, e é ela que recebe | Task 3, teste 1; Task 4, teste 3 |
| 4 | `<link>` remoto ignorado e contado como invisível | parte 1 + Task 4, teste 9 |
| 5 | `<link>` fora da pasta recusado | parte 1 (já provado) |
| 6 | `.css` faltando: avisa e as outras continuam editáveis | parte 1 (já provado) |
| 7 | Arquivos de uma fonte só continuam funcionando idênticos | A suíte inteira, verde ao fim de CADA task |
