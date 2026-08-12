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
  expect(() => postcss.parse(ctx.fontes[0]!.css)).not.toThrow()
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

  it('propriedade declarada DUAS VEZES (fallback progressivo): edita a ÚLTIMA, que é quem vence a cascata (I2)', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
.titulo { font-size: 2rem; font-size: clamp(2rem, 5vw, 4rem); }
</style>
</head>
<body><h1 class="titulo">a</h1></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.setDeclValue(findRule(ctx, '.titulo')!, 'font-size', '34px')
    const out = ed.toString()

    // a primeira (perdedora na cascata) fica intacta
    expect(out).toContain('font-size: 2rem;')
    // a segunda (vencedora — a última declarada) é a que precisa mudar
    expect(out).toContain('font-size: 34px;')
    expect(out).not.toContain('clamp(2rem, 5vw, 4rem)')
    reparse(out)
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

  it('acrescenta em regra vazia, inserindo logo depois da chave de abertura', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
.vazio {}
</style>
</head>
<body></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.addDecl(findRule(ctx, '.vazio')!, 'color', 'red')
    const out = ed.toString()

    expect(out).toContain('.vazio { color: red;')
    reparse(out)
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
