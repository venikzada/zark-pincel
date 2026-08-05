# M5 (parte 1) — fundação do CSS externo

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal (parte 1 de 2):** A fundação do CSS externo — descobrir com segurança as folhas de um documento e fazer `DocContext` carregar todas elas, sem que nada do comportamento atual mude. A edição na folha certa vem no plano seguinte.

**Architecture:** `DocContext` deixa de ter UMA fonte de CSS (`css`/`root`/`cssStart`) e passa a ter uma lista de fontes, cada uma com seu arquivo, conteúdo, offset-base e AST próprios. A ordem no documento decide a cascata. Uma regra sabe a que fonte pertence porque `rule.root()` é idêntico ao `root` daquela fonte — não há rastreamento paralelo a manter em sincronia. `Editor` mantém um `MagicString` por arquivo tocado, e a gravação vira uma gravação atômica por arquivo, ainda que uma edição só toque mais de um.

**Tech Stack:** TypeScript estrito, Node 20+, parse5, postcss, magic-string, css-select, vitest, happy-dom, Chrome real via CDP.

## Global Constraints

- Proibido `any`, `@ts-ignore`, `@ts-expect-error`, e relaxar `tsconfig.json`.
- Nunca dobrar a implementação para um teste passar → PARE e reporte NEEDS_CONTEXT.
- Nunca alterar asserção ou valor esperado de teste existente.
- `toThrow()` sempre com matcher.
- Nunca fabricar teste que finja exercitar algo → `it.todo()` explicando.
- Comentários e mensagens de erro em português; não traduza nomes de API que já existem no repositório.
- `npm run typecheck` limpo e grep de `any`/`ts-ignore` vazio são condição para DONE.
- **Ao escrever cada teste, pergunte "e se tiver mais de um?"** — 8 dos 9 defeitos do M1 vieram de testes que só cobriam o caso simples. Neste milestone, "mais de um" é literalmente o tema: mais de uma folha, mais de um arquivo, mais de um sha.
- Falsificabilidade obrigatória: reverter a correção, ver o teste falhar, restaurar, colar a saída real no relatório.

## A regra que domina este milestone

**A suíte inteira que já existe é o guarda-costas da regressão.** Um arquivo com um `<style>` só — que é o caso de 5 dos 6 projetos do acervo do usuário e de quase todos os fixtures — precisa continuar se comportando de forma *idêntica*, byte a byte, depois da generalização. Se um teste antigo quebrar, a mudança regrediu algo: **PARE e reporte**, não conserte o teste.

## Estrutura de arquivos

Só estes dois arquivos são tocados por este plano:

| Arquivo | Responsabilidade |
|---|---|
| `src/server/css-sources.ts` (criar) | Descobre e resolve as folhas de CSS do documento. **A segurança de caminho mora aqui** — é o único lugar que decide se um `href` vira arquivo lido. |
| `src/server/load.ts` (modificar) | `DocContext` passa a carregar `fontes: FonteCss[]`, mantendo `css`/`root`/`cssStart` como campos derivados enquanto os consumidores não migram |

`convention.ts`, `stamp.ts`, `apply.ts`, `write.ts`, `policy.ts` e `serve.ts` **não são tocados aqui** — é a camada de compatibilidade que os mantém funcionando. Eles migram no plano da parte 2.

---

### Task 1: Descoberta e resolução das folhas

**Files:**
- Create: `src/server/css-sources.ts`
- Test: `test/server/css-sources.test.ts`

**Interfaces:**
- Consumes: nada além de `parse5` (o documento já parseado é passado como argumento).
- Produces:

```typescript
export interface FonteDescoberta {
  tipo: 'inline' | 'arquivo'
  /** Caminho ABSOLUTO do arquivo que contém o CSS (o próprio HTML, se inline). */
  arquivo: string
  /** Offset onde o CSS começa DENTRO desse arquivo. Sempre 0 para folha externa. */
  base: number
  /** Fim do CSS dentro do arquivo. Para folha externa, o tamanho do arquivo. */
  fim: number
  /** Posição no documento — decide quem vence empate de especificidade. */
  ordem: number
}

export interface FolhaIgnorada {
  href: string
  motivo: 'remota' | 'fora-da-pasta' | 'inexistente'
}

export interface Descoberta {
  fontes: FonteDescoberta[]
  ignoradas: FolhaIgnorada[]
}

export function descobrirFontes(doc: unknown, html: string, arquivoHtml: string): Descoberta
```

**Regras de segurança — não negocie nenhuma:**

1. `href` com esquema (`http:`, `https:`, `//`, `data:`, `file:`) → ignorada, motivo `'remota'`.
2. O caminho é resolvido e **canonizado** (`path.resolve`), e só então comparado com a pasta do HTML. Comparar a string crua deixa passar `..%2f` e travessias com segmentos vazios. Um caminho que, depois de resolvido, não estiver dentro da pasta do HTML → ignorada, motivo `'fora-da-pasta'`.
3. Arquivo inexistente → ignorada, motivo `'inexistente'`. **Não aborta**: uma folha faltando não pode impedir de editar as outras.
4. `<style>` e `<link>` entram na lista **na ordem em que aparecem no documento**. Essa ordem é a cascata.

- [ ] **Step 1: Write the failing test**

```typescript
// test/server/css-sources.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import { descobrirFontes } from '../../src/server/css-sources.js'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'fontes-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** Escreve o HTML e os .css auxiliares, e devolve o que `descobrirFontes` viu. */
function descobrir(html: string, arquivos: Record<string, string> = {}) {
  const arquivoHtml = join(dir, 'index.html')
  writeFileSync(arquivoHtml, html, 'utf8')
  for (const [nome, conteudo] of Object.entries(arquivos)) {
    const destino = join(dir, nome)
    mkdirSync(join(destino, '..'), { recursive: true })
    writeFileSync(destino, conteudo, 'utf8')
  }
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  return descobrirFontes(doc, html, arquivoHtml)
}

describe('descobrirFontes', () => {
  it('um <style> só: uma fonte inline, base apontando para dentro do bloco', () => {
    const html = '<html><head><style>.a { color: red }</style></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.tipo).toBe('inline')
    expect(fontes[0]?.ordem).toBe(0)
    expect(html.slice(fontes[0]!.base, fontes[0]!.fim)).toBe('.a { color: red }')
    expect(ignoradas).toHaveLength(0)
  })

  it('plural: <link> local + <style> viram DUAS fontes, na ordem do documento', () => {
    const html = `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.b { color: blue }</style>
</head><body></body></html>`
    const { fontes } = descobrir(html, { 'tokens.css': ':root { --x: 1px }' })

    expect(fontes).toHaveLength(2)
    expect(fontes[0]?.tipo).toBe('arquivo')
    expect(fontes[0]?.ordem).toBe(0)
    expect(fontes[0]?.arquivo).toBe(join(dir, 'tokens.css'))
    expect(fontes[0]?.base).toBe(0)
    expect(fontes[1]?.tipo).toBe('inline')
    expect(fontes[1]?.ordem).toBe(1)
  })

  it('plural: DUAS folhas externas mantêm a ordem relativa entre si', () => {
    const html = `<html><head>
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="components.css">
</head><body></body></html>`
    const { fontes } = descobrir(html, { 'tokens.css': ':root{}', 'components.css': '.c{}' })

    expect(fontes.map(f => f.arquivo)).toEqual([join(dir, 'tokens.css'), join(dir, 'components.css')])
    expect(fontes.map(f => f.ordem)).toEqual([0, 1])
  })

  it('subpasta é permitida', () => {
    const html = '<html><head><link rel="stylesheet" href="css/base.css"></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html, { 'css/base.css': '.d{}' })

    expect(ignoradas).toHaveLength(0)
    expect(fontes[0]?.arquivo).toBe(join(dir, 'css', 'base.css'))
  })

  it('folha REMOTA não vira fonte editável e é reportada', () => {
    const html = `<html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
<link rel="stylesheet" href="//cdn.exemplo.com/x.css">
<style>.e{}</style>
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.tipo).toBe('inline')
    expect(ignoradas).toHaveLength(2)
    expect(ignoradas.every(i => i.motivo === 'remota')).toBe(true)
  })

  it('caminho que ESCAPA da pasta do HTML é recusado, mesmo disfarçado', () => {
    const html = `<html><head>
<link rel="stylesheet" href="../fora.css">
<link rel="stylesheet" href="css/../../tambem-fora.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toHaveLength(2)
    expect(ignoradas.every(i => i.motivo === 'fora-da-pasta')).toBe(true)
  })

  it('folha local que não existe: avisa e segue, as outras continuam valendo', () => {
    const html = `<html><head>
<link rel="stylesheet" href="sumiu.css">
<link rel="stylesheet" href="existe.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'existe.css': '.f{}' })

    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(join(dir, 'existe.css'))
    expect(ignoradas).toEqual([{ href: 'sumiu.css', motivo: 'inexistente' }])
  })

  it('<link> que não é stylesheet é ignorado sem virar aviso', () => {
    const html = `<html><head>
<link rel="icon" href="favicon.ico">
<link rel="preconnect" href="https://fonts.gstatic.com">
<style>.g{}</style>
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(1)
    expect(ignoradas).toHaveLength(0)
  })

  it('documento sem CSS nenhum: nenhuma fonte, nenhum aviso, sem estourar', () => {
    const { fontes, ignoradas } = descobrir('<html><head></head><body></body></html>')
    expect(fontes).toHaveLength(0)
    expect(ignoradas).toHaveLength(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/server/css-sources.test.ts`
Expected: FAIL — `Failed to resolve import "../../src/server/css-sources.js"`

- [ ] **Step 3: Write the implementation**

Crie `src/server/css-sources.ts`. Requisitos concretos:

- Use `CSSselect.selectAll('style, link', doc)` para pegar os dois tipos numa varredura só; ordene pelo `sourceCodeLocation.startTag.startOffset` para garantir a ordem do documento independentemente do que o seletor devolva.
- Para `<style>`: `base = startTag.endOffset`, `fim = endTag.startOffset`, `arquivo = arquivoHtml`. Um `<style>` sem `endTag` é pulado (não tem conteúdo delimitado no arquivo).
- Para `<link>`: só entra se o atributo `rel`, comparado em minúsculas e separado por espaços, contiver `stylesheet`. Sem `href`, ou `href` vazio depois de `.trim()`, é pulado silenciosamente (não é aviso — é markup incompleto, não uma folha que a gente se recusou a ler).
- A checagem de esquema aceita `^[a-zA-Z][a-zA-Z0-9+.-]*:` e `^//` como remoto.
- A contenção usa `resolve(dirname(arquivoHtml), href)` e exige que o resultado seja o próprio diretório ou comece por `diretório + path.sep`. **Comparar só com `startsWith(dir)` sem o separador aceita `/projeto-outro` quando o diretório é `/projeto`** — não faça isso.
- `existsSync` decide o motivo `'inexistente'`.
- `ordem` é o índice na lista final de fontes (0, 1, 2…), não o índice entre todos os `<link>`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run test/server/css-sources.test.ts`
Expected: PASS — 9 testes.

- [ ] **Step 5: Falsificabilidade**

Troque a checagem de contenção por um `startsWith` sem o separador de caminho e rode de novo.
Expected: o teste "caminho que ESCAPA da pasta" continua passando (ele usa `..`), então **acrescente antes** um caso que prove o buraco: um HTML em `<dir>/app` apontando para `../app-outro/x.css`, com `<dir>/app-outro/x.css` existindo. Com `startsWith` sem separador, ele passa como se estivesse dentro; com a checagem correta, é recusado. Cole a saída das duas execuções.

- [ ] **Step 6: Commit**

```bash
git add src/server/css-sources.ts test/server/css-sources.test.ts
git commit -m "feat(css): descobre e resolve as folhas de CSS do documento, com contenção de caminho"
```

---

### Task 2: `DocContext` carrega N fontes

**Files:**
- Modify: `src/server/load.ts`
- Test: `test/server/load.test.ts`

**Interfaces:**
- Consumes: `descobrirFontes`, `FonteDescoberta`, `FolhaIgnorada` da Task 1.
- Produces:

```typescript
export interface FonteCss {
  tipo: 'inline' | 'arquivo'
  arquivo: string
  css: string
  base: number
  /** fim em unidades de String (= base + css.length), NUNCA o tamanho em bytes do `stat` */
  fim: number
  ordem: number
  root: Root          // postcss.parse(css)
  /** sha do ARQUIVO inteiro onde esta fonte vive (não do trecho de CSS). */
  sha: string
  /** Texto integral do arquivo onde esta fonte vive. */
  textoDoArquivo: string
}

export interface DocContext {
  html: string
  doc: unknown
  sha: string                    // sha do HTML (inalterado)
  fontes: FonteCss[]
  ignoradas: FolhaIgnorada[]
}

/** Offset absoluto DENTRO DO ARQUIVO da fonte. */
export function abs(fonte: FonteCss, cssOffset: number): number

/** A fonte a que uma regra pertence — comparação de identidade de `root`. */
export function fonteDaRegra(ctx: DocContext, rule: Rule): FonteCss | null
```

**Compatibilidade durante a transição — leia antes de começar.**

`ctx.css`, `ctx.root` e `ctx.cssStart` **continuam existindo** nesta task, como campos derivados da PRIMEIRA fonte inline. Sem nenhuma fonte inline o documento é recusado (a compat só pode descrever o HTML). São marcados `@deprecated` no JSDoc e removidos na Task 5, quando o último consumidor tiver migrado.

> Correção da review final (o plano dizia "ÚLTIMA fonte inline"): a compat tem que ser a **PRIMEIRA**, porque é o que `CSSselect.selectOne('style', doc)` devolvia antes desta task, e o contrato desta parte 1 é INÉRCIA — nenhum comportamento muda. Com a última, um documento com dois `<style>`, ou com um `<style>` dentro de um `<svg>` inline exportado do Figma, passaria a ser editado numa folha diferente da de antes. Escolher a folha "certa pela cascata" é mudança deliberada e pertence à parte 2, junto com o tratamento de cascata de verdade.

Isso não é frouxidão: é o que faz **cada task deste plano terminar com a suíte verde**. A alternativa — quebrar tudo na Task 2 e reconciliar ao longo de três tasks — deixa três revisões sem rede, num refactor que mexe no motor que grava nos arquivos reais do usuário. Um plano que exige "está vermelho, mas é esperado" perde exatamente o sinal que faria a gente notar uma regressão de verdade.

`abs` ganha **sobrecarga**: `abs(fonte, offset)` é a forma nova; `abs(ctx, offset)` continua funcionando sobre a fonte derivada, e sai na Task 5. Distinga pelos campos do primeiro argumento (`'fontes' in x`), nunca por `any`.

- `index(html)` (usado por testes e pelo `writeAtomic`) continua existindo para o caso de um HTML solto sem arquivo em disco: ele produz um contexto só com as fontes inline.

**Erro quando não há fonte editável nenhuma:** a mensagem passa a dizer o que foi procurado e por que cada folha foi descartada. Exemplo do formato exigido:

```
Nenhum CSS editável encontrado em index.html.
Procurei um bloco <style> e folhas .css locais.
Ignoradas:
  - https://fonts.googleapis.com/... (remota: não é um arquivo seu)
  - ../fora.css (fora da pasta do HTML)
  - sumiu.css (arquivo não encontrado)
```

- [ ] **Step 1: Write the failing test**

```typescript
// acrescentar em test/server/load.test.ts
describe('N fontes de CSS', () => {
  it('HTML com <style> só: uma fonte, e o CSS é exatamente o conteúdo do bloco', () => {
    const html = '<html><head><style>.a { color: red }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(1)
    expect(ctx.fontes[0]?.tipo).toBe('inline')
    expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
    expect(ctx.fontes[0]?.root.first).toBeDefined()
  })

  it('plural: <link> local + <style> viram duas fontes com CSS e sha PRÓPRIOS', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-fontes-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), '.card { padding: 8px }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.card { padding: 16px }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(2)
      expect(ctx.fontes[0]?.css).toContain('8px')
      expect(ctx.fontes[1]?.css).toContain('16px')
      expect(ctx.fontes[0]?.arquivo.endsWith('tokens.css')).toBe(true)
      expect(ctx.fontes[1]?.arquivo.endsWith('index.html')).toBe(true)
      // sha do ARQUIVO de cada fonte — dois arquivos diferentes, dois shas
      expect(ctx.fontes[0]?.sha).not.toBe(ctx.fontes[1]?.sha)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('abs soma a base da FONTE, não a de outra — offsets não se cruzam', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-abs-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), '.a { color: red }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.b { color: blue }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)
      const externa = ctx.fontes[0]!
      const inline = ctx.fontes[1]!

      // a folha externa começa no byte 0 do PRÓPRIO arquivo
      expect(abs(externa, 0)).toBe(0)
      // a inline começa depois da tag de abertura, dentro do HTML
      expect(abs(inline, 0)).toBe(inline.base)
      expect(inline.base).toBeGreaterThan(0)
      // e o offset 0 de uma nunca coincide com o da outra
      expect(abs(externa, 0)).not.toBe(abs(inline, 0))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fonteDaRegra devolve a folha dona da regra, não a primeira que tiver o seletor', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-dona-'))
    try {
      // MESMO seletor nas duas folhas: se a busca fosse por texto, erraria
      writeFileSync(join(dir, 'tokens.css'), '.card { padding: 8px }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.card { padding: 16px }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)
      const regraExterna = ctx.fontes[0]!.root.first as Rule
      const regraInline = ctx.fontes[1]!.root.first as Rule

      expect(fonteDaRegra(ctx, regraExterna)).toBe(ctx.fontes[0])
      expect(fonteDaRegra(ctx, regraInline)).toBe(ctx.fontes[1])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sem CSS nenhum: o erro diz o que procurou e por que cada folha foi descartada', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-vazio-'))
    try {
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
<link rel="stylesheet" href="sumiu.css">
</head><body></body></html>`, 'utf8')

      expect(() => load(arquivoHtml)).toThrow(/Nenhum CSS editável/)
      // a mensagem precisa citar os DOIS motivos — um só deixaria o usuário
      // procurando pela folha que ele não sabe que foi descartada
      expect(() => load(arquivoHtml)).toThrow(/remota/)
      expect(() => load(arquivoHtml)).toThrow(/não encontrado/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('compatibilidade: ctx.css e ctx.root continuam apontando para a fonte inline', () => {
    // Garantia de que a suíte antiga continua verde durante a transição.
    const html = '<html><head><style>.a { color: red }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.css).toBe('.a { color: red }')
    expect(ctx.css).toBe(ctx.fontes[0]?.css)
    expect(ctx.root).toBe(ctx.fontes[0]?.root)
    expect(ctx.cssStart).toBe(ctx.fontes[0]?.base)
  })
})
```

> Estes testes usam `mkdtempSync`, `writeFileSync`, `rmSync`, `tmpdir`, `join`,
> `load`, `index`, `abs`, `fonteDaRegra` e o tipo `Rule` do postcss —
> acrescente ao topo do arquivo o que ainda não estiver importado.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/server/load.test.ts`
Expected: FAIL — `ctx.fontes` é `undefined`.

- [ ] **Step 3: Implementar**

Reescreva `load.ts` conforme as interfaces acima. `load(file)` lê o HTML, chama `descobrirFontes`, e para cada fonte lê o arquivo dela (o próprio HTML, no caso inline — sem reler do disco), recorta `css` por `base`/`fim`, e faz `postcss.parse(css)`.

`fonteDaRegra` compara `rule.root()` com `fonte.root` por identidade (`===`). Não use caminho de arquivo: duas fontes podem viver no mesmo arquivo (dois `<style>`).

- [ ] **Step 4: Run test to verify it passes, and the WHOLE suite**

Run: `npm test && npm run typecheck`
Expected: **tudo verde.** Os campos de compatibilidade (`ctx.css`, `ctx.root`, `ctx.cssStart`, `abs(ctx, n)`) existem justamente para isso: nenhum consumidor precisa mudar nesta task.

Se algum teste antigo quebrar, a camada de compatibilidade está incompleta — conserte a CAMADA, nunca o teste. Se não der para manter um consumidor funcionando sem alterar asserção, PARE e reporte NEEDS_CONTEXT.

- [ ] **Step 5: Commit**

```bash
git add src/server/load.ts test/server/load.test.ts
git commit -m "refactor(load): DocContext carrega N fontes de CSS, cada uma com arquivo e sha próprios"
```

---

## O que vem depois deste plano

Este plano entrega a **fundação**: descoberta das folhas e `DocContext` carregando N fontes,
com a camada de compatibilidade mantendo todo o resto funcionando. Nada disso é visível
para o usuário ainda — o motor continua gravando só na fonte inline.

O restante do M5 ganha um plano próprio, escrito **depois que estas duas tasks entrarem**,
contra o código real em vez de contra o código imaginado. As decisões que ele precisa tomar
dependem de coisas que só existem depois da Task 2 (a forma final de `FonteCss`, como
`fonteDaRegra` se comporta com dois `<style>` no mesmo arquivo, o custo real de reparsear N
folhas). Escrever esse código agora seria especulação — e no M4 foi justamente o código
literal, escrito contra o que existe, que pegou meus próprios erros antes de despachar.

O escopo dele, já decidido:

| # | Entrega | Regra que a governa |
|---|---|---|
| 3 | `findRule`/`findMedia`/`detectConvention`/`stamp` sobre N fontes | `findRule` devolve a ÚLTIMA correspondência (a que vence a cascata), não a primeira |
| 4 | `Editor` com um `MagicString` por arquivo; gravação atômica de N arquivos | Todos os shas conferidos antes de gravar qualquer um — meia edição é pior que nenhuma |
| 5 | Nível 3 escolhe a última folha editável; nível 5 nasce na folha da regra original | Um commit por edição, ainda que toque vários arquivos |
| 6 | Aceitação com o fixture que reproduz o `design-system-apps` | O critério do milestone: o arquivo que hoje nem abre passa a abrir e a receber edição |

A remoção dos campos de compatibilidade (`ctx.css`, `ctx.root`, `ctx.cssStart`, `abs(ctx, n)`)
acontece na última task daquele plano, quando o último consumidor tiver migrado.

### Obrigações herdadas — cada uma vira perda de dado quando a gravação ligar

O review final desta parte encontrou cinco armadilhas que **hoje são inofensivas porque ninguém
grava em folha externa**. No dia em que a parte 2 ligar a gravação, cada uma delas vira perda de
trabalho do usuário. Elas são requisito do plano da parte 2, não sugestão.

**1. O mesmo arquivo pode virar duas fontes independentes.** `<link href="a.css">` mais
`<link href="./a.css">` mais `<link href="sub/../a.css">` produzem **três** `FonteCss` do mesmo
arquivo, cada uma com `root` próprio. Editar duas regras que caíram em roots diferentes do mesmo
arquivo é update perdido garantido: a segunda gravação bate no sha da primeira, ou sobrescreve.
→ **Deduplicar por `arquivo` na descoberta.**

**2. No macOS a caixa do nome não é canonizada.** `<link href="Tokens.css">` e
`<link href="tokens.css">` produzem duas fontes com `arquivo` diferente por caixa, mesmo sha,
roots distintos. Pior: se o arquivo em disco chama `Tokens.css` e a fonte carrega
`/…/tokens.css`, o `rename` atômico **renomeia o arquivo do usuário** num sistema de arquivos
insensível a caixa — e quebra a página em qualquer deploy Linux.
→ **Confirmar o nome real (`readdir`) antes de gravar, ou canonizar a caixa.**

**3. Auto-referência não é recusada.** `<link rel="stylesheet" href="index.html">` no próprio
`index.html` é aceito como fonte, com `base: 0` e `css` = o HTML inteiro. Com o isolamento por
folha corrigido, isso vira duas fontes sobre o mesmo arquivo com bases contraditórias, e a
gravação escreve CSS por cima do HTML a partir do offset 0.
→ **Recusar `alvoReal === arquivoHtmlReal`.**

**4. `<base href>` é ignorado.** Com `<base href="assets/">`, o navegador carrega
`assets/tokens.css` e a ferramenta resolve `./tokens.css`. Se os dois existirem, a gravação vai
para o arquivo **errado** — o usuário vê a página não mudar e outro arquivo mudar sozinho.
→ **Honrar `<base>`, ou recusar o documento que o tenha, explicitamente.**

**5. `write.ts` valida o CSS por um caminho que vai deixar de servir.** Ele faz
`postcss.parse(index(content).css)`, que revalida só UM bloco inline. Quando o conteúdo gravado
for um `.css` puro, `index()` vai lançar "Nenhum CSS editável" para toda folha externa.
→ **Trocar a validação por uma que receba o CSS da fonte diretamente.**

Duas observações menores, registradas para não se perderem: `ordem` fica com buraco (0, 2)
quando a folha do meio é ignorada — inofensivo como ordem relativa, mordente se virar índice; e
um `.css` ilegível num documento que tem `<style>` abre **sem aviso na interface**, porque
`ctx.ignoradas` só aparece na mensagem de quando nenhuma fonte sobrou.

Por fim, uma incoerência pré-existente que ficou visível: `css-sources.ts` teve todo o cuidado
de devolver o caminho REAL para não substituir symlink por arquivo comum, mas `serve.ts` grava o
HTML pelo caminho lexical que o usuário digitou. Se o `index.html` for um symlink, `writeAtomic`
o substitui.

---

## Critérios de pronto do M5 (spec §5.6) — e onde cada um cai

Os marcados **(parte 2)** não são provados por este plano.

| # | Critério | Onde é provado |
|---|---|---|
| 1 | `design-system-apps/html/index.html` abre | **(parte 2)** |
| 2 | Edição de regra do `components.css` grava lá; o HTML não é tocado | **(parte 2)** |
| 3 | Regra nas duas folhas: vence a de ordem maior, e é ela que recebe | **(parte 2)** |
| 4 | `<link>` remoto ignorado como fonte | Task 1, teste 5 (a contagem na barra é da parte 2) |
| 5 | `<link>` fora da pasta recusado, com o caminho canônico na mensagem | Task 1, teste 6 |
| 6 | `.css` faltando: avisa e as outras continuam editáveis | Task 1, teste 7 |
| 7 | Arquivos de uma fonte só continuam funcionando idênticos | A suíte inteira que já existe, verde ao fim de CADA task deste plano |
