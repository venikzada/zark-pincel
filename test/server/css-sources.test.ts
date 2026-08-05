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
