// test/server/css-sources.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync, realpathSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import { descobrirFontes } from '../../src/server/css-sources.js'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'fontes-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

// Detecção ÚNICA, fora dos testes: em CI Linux com filesystem case-sensitive
// (ext4 comum) o teste 2 (caixa do nome) não tem cenário — `tokens.css` e
// `Tokens.css` são arquivos DIFERENTES, então não há bug a reproduzir.
const dirSonda = mkdtempSync(join(tmpdir(), 'sonda-caixa-'))
writeFileSync(join(dirSonda, 'Sonda.txt'), 'x', 'utf8')
const FS_SENSIVEL_A_CAIXA = !existsSync(join(dirSonda, 'sonda.txt'))
rmSync(dirSonda, { recursive: true, force: true })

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
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'tokens.css')))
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

    expect(fontes.map(f => f.arquivo)).toEqual([
      realpathSync(join(dir, 'tokens.css')),
      realpathSync(join(dir, 'components.css')),
    ])
    expect(fontes.map(f => f.ordem)).toEqual([0, 1])
  })

  it('subpasta é permitida', () => {
    const html = '<html><head><link rel="stylesheet" href="css/base.css"></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html, { 'css/base.css': '.d{}' })

    expect(ignoradas).toHaveLength(0)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'css', 'base.css')))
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

  it('falsificabilidade: pasta irmã com prefixo igual não pode ser aceita por engano', () => {
    // <dir>/app/index.html apontando para ../app-outro/x.css.
    // Um `startsWith(dir)` sem separador aceitaria isso, pois
    // "<dir>/app-outro" começa com "<dir>/app". A checagem correta
    // (comparar com `dir + path.sep`) tem que recusar.
    const appDir = join(dir, 'app')
    const outroDir = join(dir, 'app-outro')
    mkdirSync(appDir, { recursive: true })
    mkdirSync(outroDir, { recursive: true })
    writeFileSync(join(outroDir, 'x.css'), '.h{}', 'utf8')

    const arquivoHtml = join(appDir, 'index.html')
    const html = '<html><head><link rel="stylesheet" href="../app-outro/x.css"></head><body></body></html>'
    writeFileSync(arquivoHtml, html, 'utf8')

    const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
    const { fontes, ignoradas } = descobrirFontes(doc, html, arquivoHtml)

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: '../app-outro/x.css', motivo: 'fora-da-pasta' }])
  })

  it('CRITICAL: symlink DENTRO da pasta apontando para fora é recusado (não basta checar o caminho lexical)', () => {
    // projeto/inocente.css -> segredos/privado.css, sendo "segredos" uma
    // pasta IRMÃ de "projeto" (fora da árvore do HTML). `resolve()` sozinho
    // não enxerga o link — só `realpathSync` revela que o alvo de verdade
    // mora fora da pasta permitida.
    const projeto = join(dir, 'projeto')
    const segredos = join(dir, 'segredos')
    mkdirSync(projeto, { recursive: true })
    mkdirSync(segredos, { recursive: true })
    writeFileSync(join(segredos, 'privado.css'), '.secreto{}', 'utf8')
    symlinkSync(join(segredos, 'privado.css'), join(projeto, 'inocente.css'))

    const arquivoHtml = join(projeto, 'index.html')
    const html = '<html><head><link rel="stylesheet" href="inocente.css"></head><body></body></html>'
    writeFileSync(arquivoHtml, html, 'utf8')

    const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
    const { fontes, ignoradas } = descobrirFontes(doc, html, arquivoHtml)

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: 'inocente.css', motivo: 'fora-da-pasta' }])
  })

  it('symlink que aponta para DENTRO da própria pasta continua sendo aceito, e `arquivo` é o ALVO real — não o link', () => {
    // Prova que uma gravação futura (rename atômico) nunca vai escrever em
    // cima do symlink: `arquivo` tem que ser o caminho de `real.css`, não o
    // de `atalho.css`. Devolver o link faria o `rename` substituí-lo por um
    // arquivo comum, destruindo a organização do projeto do usuário.
    const projeto = join(dir, 'projeto2')
    mkdirSync(projeto, { recursive: true })
    writeFileSync(join(projeto, 'real.css'), '.i{}', 'utf8')
    symlinkSync(join(projeto, 'real.css'), join(projeto, 'atalho.css'))

    const arquivoHtml = join(projeto, 'index.html')
    const html = '<html><head><link rel="stylesheet" href="atalho.css"></head><body></body></html>'
    writeFileSync(arquivoHtml, html, 'utf8')

    const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
    const { fontes, ignoradas } = descobrirFontes(doc, html, arquivoHtml)

    expect(ignoradas).toHaveLength(0)
    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(projeto, 'real.css')))
    expect(fontes[0]?.arquivo).not.toBe(join(projeto, 'atalho.css'))
  })

  it('IMPORTANT: query string e fragmento não impedem achar o arquivo real', () => {
    const html = `<html><head>
<link rel="stylesheet" href="base.css?v=2">
<link rel="stylesheet" href="base.css#x">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'base.css': '.j{}' })

    // Contagem revista na Task 2: os dois hrefs resolvem pro MESMO arquivo
    // real, então o dedupe (regra 1) os unifica numa fonte só — os dois
    // continuam achados (não vão pra `ignoradas`, que segue vazio), só que
    // agora coalescidos, exatamente para fechar o update perdido que duas
    // fontes do mesmo arquivo causariam. O propósito original do teste
    // (query/fragmento não impedem achar o arquivo) continua intacto.
    expect(ignoradas).toHaveLength(0)
    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'base.css')))
  })

  it('IMPORTANT: diretório existente não vira arquivo — cai em inexistente', () => {
    const html = '<html><head><link rel="stylesheet" href="assets/"></head><body></body></html>'
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), html, 'utf8')

    const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
    const { fontes, ignoradas } = descobrirFontes(doc, html, join(dir, 'index.html'))

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: 'assets/', motivo: 'inexistente' }])
  })

  it('href absoluto (/etc/passwd) é recusado', () => {
    const html = '<html><head><link rel="stylesheet" href="/etc/passwd"></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: '/etc/passwd', motivo: 'fora-da-pasta' }])
  })

  it('esquema em maiúsculas (HTTPS://) também é tratado como remoto', () => {
    const html = '<html><head><link rel="stylesheet" href="HTTPS://cdn.exemplo.com/x.css"></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: 'HTTPS://cdn.exemplo.com/x.css', motivo: 'remota' }])
  })

  it('<link rel="stylesheet"> sem href é pulado sem virar aviso', () => {
    const html = '<html><head><link rel="stylesheet"><style>.k{}</style></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.tipo).toBe('inline')
    expect(ignoradas).toHaveLength(0)
  })

  it('plural: DOIS <style> no mesmo documento viram duas fontes inline, na ordem', () => {
    const html = `<html><head>
<style>.l1 { color: red }</style>
<style>.l2 { color: green }</style>
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(2)
    expect(fontes.every(f => f.tipo === 'inline')).toBe(true)
    expect(fontes.every(f => f.arquivo === realpathSync(join(dir, 'index.html')))).toBe(true)
    expect(fontes.map(f => f.ordem)).toEqual([0, 1])
    expect(html.slice(fontes[0]!.base, fontes[0]!.fim)).toBe('.l1 { color: red }')
    expect(html.slice(fontes[1]!.base, fontes[1]!.fim)).toBe('.l2 { color: green }')
    expect(ignoradas).toHaveLength(0)
  })

  it('um documento com os TRÊS motivos de ignoradas ao mesmo tempo', () => {
    const html = `<html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2">
<link rel="stylesheet" href="../fora.css">
<link rel="stylesheet" href="sumiu.css">
<style>.m{}</style>
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.tipo).toBe('inline')
    expect(ignoradas).toEqual([
      { href: 'https://fonts.googleapis.com/css2', motivo: 'remota' },
      { href: '../fora.css', motivo: 'fora-da-pasta' },
      { href: 'sumiu.css', motivo: 'inexistente' },
    ])
  })

  it('folha local que não existe: avisa e segue, as outras continuam valendo', () => {
    const html = `<html><head>
<link rel="stylesheet" href="sumiu.css">
<link rel="stylesheet" href="existe.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'existe.css': '.f{}' })

    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'existe.css')))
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

  it('dedupe: TRÊS hrefs diferentes pro MESMO arquivo viram uma única fonte, com a ordem da primeira', () => {
    // "a.css", "./a.css" e "sub/../a.css" resolvem pro mesmo arquivo real.
    // Sem dedupe, viram três `FonteCss` com `root` distintos — editar duas
    // delas em roots diferentes é update perdido garantido.
    const html = `<html><head>
<link rel="stylesheet" href="a.css">
<link rel="stylesheet" href="./a.css">
<link rel="stylesheet" href="sub/../a.css">
<style>.z{}</style>
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'a.css': '.a{}' })

    expect(fontes).toHaveLength(2) // a fonte de a.css (deduplicada) + o <style>
    expect(fontes[0]?.tipo).toBe('arquivo')
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'a.css')))
    expect(fontes[0]?.ordem).toBe(0)
    expect(fontes[1]?.tipo).toBe('inline')
    expect(fontes[1]?.ordem).toBe(1)
    expect(ignoradas).toHaveLength(0)
  })

  ;(FS_SENSIVEL_A_CAIXA ? it.skip : it)(
    'macOS: `Tokens.css` no disco e href="tokens.css" no HTML → `arquivo` traz o nome REAL (`Tokens.css`)',
    () => {
      // `realpathSync` não canoniza caixa: pedir "tokens.css" quando o disco
      // tem "Tokens.css" devolve "tokens.css" de volta, sem erro. Gravar em
      // cima disso faz o `rename` da escrita atômica RENOMEAR o arquivo do
      // usuário — e a página quebra num deploy Linux (case-sensitive).
      const html = '<html><head><link rel="stylesheet" href="tokens.css"></head><body></body></html>'
      const { fontes, ignoradas } = descobrir(html, { 'Tokens.css': ':root { --x: 1px }' })

      expect(ignoradas).toHaveLength(0)
      expect(fontes).toHaveLength(1)
      expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'Tokens.css')))
    },
  )

  it('auto-referência: href="index.html" (mesma caixa) aponta pro próprio HTML e é recusado — regressão', () => {
    // <link rel="stylesheet" href="index.html"> sem a recusa viraria uma
    // fonte com `base: 0` e `css` = o HTML inteiro. Contraparte de mesma
    // caixa do teste de auto-referência COM caixa diferente logo abaixo —
    // prova que a correção de nome real não quebrou o caso simples.
    const html = '<html><head><link rel="stylesheet" href="index.html"></head><body></body></html>'
    const { fontes, ignoradas } = descobrir(html)

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: 'index.html', motivo: 'auto-referencia' }])
  })

  ;(FS_SENSIVEL_A_CAIXA ? it.skip : it)(
    'macOS: auto-referência com CAIXA DIFERENTE — href="INDEX.HTML" também aponta pro próprio HTML',
    () => {
      // `realpathSync` não canoniza caixa: sem corrigir a caixa de `alvoReal`
      // ANTES de compará-lo com `arquivoHtmlReal`, "INDEX.HTML" nunca bateria
      // com "index.html" — a guarda de auto-referência furaria, e nasceria
      // uma fonte tipo 'arquivo' apontando pro próprio HTML (`base: 0`,
      // `fim` = o documento inteiro).
      const html = '<html><head><link rel="stylesheet" href="INDEX.HTML"><style>.a{}</style></head><body></body></html>'
      const { fontes, ignoradas } = descobrir(html)

      expect(ignoradas).toEqual([{ href: 'INDEX.HTML', motivo: 'auto-referencia' }])
      expect(fontes.some(f => f.tipo === 'arquivo')).toBe(false)
      expect(fontes).toHaveLength(1) // só o <style>
      expect(fontes[0]?.tipo).toBe('inline')
    },
  )

  it('<base href="assets/"> relativo: href="tokens.css" resolve para assets/tokens.css, não para a raiz', () => {
    const html = `<html><head>
<base href="assets/">
<link rel="stylesheet" href="tokens.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'assets/tokens.css': ':root{}' })

    expect(ignoradas).toHaveLength(0)
    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'assets', 'tokens.css')))
  })

  it('<base href="https://cdn/"> absoluto: folhas relativas viram fora-da-pasta, sem tentar ler o disco', () => {
    // Existe um "tokens.css" na raiz — se a ferramenta "adivinhasse" a pasta
    // do HTML como fallback, ela acharia esse arquivo ERRADO (o navegador
    // nunca o carregaria, porque a base é remota) e gravaria nele por engano.
    const html = `<html><head>
<base href="https://cdn.exemplo.com/">
<link rel="stylesheet" href="tokens.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'tokens.css': ':root{}' })

    expect(fontes).toHaveLength(0)
    expect(ignoradas).toEqual([{ href: 'tokens.css', motivo: 'fora-da-pasta' }])
  })

  it('<base href=""> seguido de <base href="assets/">: o PRIMEIRO <base> com o atributo manda, mesmo vazio', () => {
    // Pela spec HTML, um `<base href="">` já TRAVA a busca — mesmo com valor
    // vazio, ele CONTA (tem o atributo) e o `<base href="assets/">` seguinte
    // é ignorado. Filtrar por "href não-vazio" pularia o primeiro e deixaria
    // o segundo vencer por engano, resolvendo hrefs relativos dentro de
    // "assets/" quando o navegador resolveria a partir da pasta do HTML.
    // Não existe `assets/tokens.css` neste teste — só o `tokens.css` na
    // raiz — então, com o bug, a folha viraria 'inexistente' em vez de achada.
    const html = `<html><head>
<base href="">
<base href="assets/">
<link rel="stylesheet" href="tokens.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'tokens.css': ':root{}' })

    expect(ignoradas).toHaveLength(0)
    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'tokens.css')))
  })

  it('regressão: documento SEM <base> continua resolvendo hrefs relativos a partir da pasta do HTML', () => {
    const html = `<html><head>
<link rel="stylesheet" href="tokens.css">
</head><body></body></html>`
    const { fontes, ignoradas } = descobrir(html, { 'tokens.css': ':root{}' })

    expect(ignoradas).toHaveLength(0)
    expect(fontes).toHaveLength(1)
    expect(fontes[0]?.arquivo).toBe(realpathSync(join(dir, 'tokens.css')))
  })
})
