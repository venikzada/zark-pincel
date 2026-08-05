import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Rule } from 'postcss'
import { load, index, abs, fonteDaRegra } from '../../src/server/load.js'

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
    ctx.root.walkRules(() => {
      regras++
    })
    expect(regras).toBeGreaterThan(50)
  })
})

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

  it('sem <style> nenhum: mesmo com um .css externo válido, load() lança — a compat não pode apontar pra fora do HTML', () => {
    // Reprodução do Critical da review: se a compat caísse na fonte
    // externa, ctx.root/ctx.cssStart descreveriam o .css enquanto o Editor
    // continua montando o MagicString sobre o HTML — corrupção silenciosa.
    const dir = mkdtempSync(join(tmpdir(), 'load-so-externo-'))
    try {
      writeFileSync(join(dir, 'estilo.css'), '.a { color: red }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="estilo.css">
</head><body></body></html>`, 'utf8')

      expect(() => load(arquivoHtml)).toThrow(/Nenhum CSS editável/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('DUAS fontes inline: a compat aponta para a ÚLTIMA, não a primeira', () => {
    const html = '<html><head><style>.a { color: red }</style><style>.b { color: blue }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(2)
    expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
    expect(ctx.fontes[1]?.css).toBe('.b { color: blue }')
    // a compat é a ÚLTIMA fonte inline — a que vence a cascata
    expect(ctx.css).toBe('.b { color: blue }')
    expect(ctx.root).toBe(ctx.fontes[1]?.root)
    expect(ctx.cssStart).toBe(ctx.fontes[1]?.base)
  })

  it('regressão: um <style> só, com .css externo junto — a compat continua apontando pro <style>', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-regressao-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), '.card { padding: 8px }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.card { padding: 16px }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(2)
      expect(ctx.root).toBe(ctx.fontes[1]?.root) // fontes[1] é o <style>
      expect(ctx.css).toBe(ctx.fontes[1]?.css)
      expect(ctx.cssStart).toBe(ctx.fontes[1]?.base)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
