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

/** Extrai indentação de uma linha que contém um header específico, sem impor quantidade. */
function indentDe(texto: string, header: string): string {
  // Escape special regex characters in the header
  const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`^([ \\t]*)${escaped}`, 'm').exec(texto)
  expect(m, `não achei a linha de ${header}`).not.toBeNull()
  return m![1]!
}

describe('addRuleTo', () => {
  it('cria regra dentro de @media que já existe', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.addRuleTo(findMedia(ctx, '(max-width: 600px)')!, '.chip', { 'font-size': '12px' })
    const out = ed.toString()

    expect(out).toContain('.chip { font-size: 12px; }')
    // ficou DENTRO do bloco de 600px, não do de 900px
    const i600 = out.indexOf('@media (max-width: 600px)')
    const i900 = out.indexOf('@media (max-width: 900px)')
    const endOf600 = out.indexOf('\n    }', i600)
    const endOf900 = out.indexOf('\n    }', i900)
    const bloco600 = out.slice(i600, endOf600 + 6)
    const bloco900 = out.slice(i900, endOf900 + 6)
    expect(bloco600).toContain('.chip')
    expect(bloco900).not.toContain('.chip')
    reparse(out)
  })
})

describe('addRuleTo — regra na raiz nunca pode cair depois do @media (C2)', () => {
  it('regra nova ancorada em ctx.root entra ANTES do primeiro @media, não depois', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    // reproduz o cenário do defeito: elemento com propriedade herdada
    // (sem regra dona), largura desktop, media: null — nível 3 na raiz.
    ed.addRuleTo(ctx.root, 'body > div.card:nth-child(4)', { 'font-size': '18px' })
    const out = ed.toString()

    const iNova = out.indexOf('body > div.card:nth-child(4)')
    const iMedia900 = out.indexOf('@media (max-width: 900px)')
    expect(iNova).toBeGreaterThanOrEqual(0)
    expect(iMedia900).toBeGreaterThanOrEqual(0)
    // a garantia central de C2: a regra base nova nasce ANTES de qualquer @media,
    // senão ela vence o responsivo por ordem de origem em largura mobile.
    expect(iNova).toBeLessThan(iMedia900)
    reparse(out)
  })

  it('regra criada DENTRO de um @media (container != ctx.root) continua indo para o fim daquele bloco', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.addRuleTo(findMedia(ctx, '(max-width: 600px)')!, '.nova-no-media', { 'font-size': '12px' })
    const out = ed.toString()

    const i600 = out.indexOf('@media (max-width: 600px)')
    const i900 = out.indexOf('@media (max-width: 900px)')
    const fimDoBloco600 = out.indexOf('\n    }', i600)
    const bloco600 = out.slice(i600, fimDoBloco600 + 6)
    expect(bloco600).toContain('.nova-no-media')
    // não vazou para o bloco de 900
    const bloco900 = out.slice(i900, out.indexOf('\n    }', i900) + 6)
    expect(bloco900).not.toContain('.nova-no-media')
    reparse(out)
  })

  it('arquivo sem NENHUM @media: regra nova na raiz vai para o fim, sem quebrar', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
.a { color: red; }
.b { color: blue; }
</style>
</head>
<body></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.addRuleTo(ctx.root, '.nova', { color: 'green' })
    const out = ed.toString()

    expect(out.indexOf('.nova {')).toBeGreaterThan(out.indexOf('.b {'))
    reparse(out)
  })

  it('SEM NENHUMA regra base no arquivo (só @media): lança em vez de herdar a forma geométrica do C2 (achado 1)', () => {
    // Se todo filho top-level da raiz é at-rule, herdar o fallback de
    // "último nó" ancoraria a regra base nova no último @media — a mesma
    // forma do defeito original: a regra nasce depois do responsivo e vence
    // por ordem de origem. Sem âncora legítima, o correto é recusar, não
    // gravar em silêncio no lugar errado.
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
@media (max-width: 900px) {
  .titulo { font-size: 24px; }
}
@media (max-width: 600px) {
  .titulo { font-size: 18px; }
}
</style>
</head>
<body><h1 class="titulo">a</h1></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    expect(() => ed.addRuleTo(ctx.root, '.nova', { color: 'red' })).toThrow(/não há regra base/)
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
    ctx.root.walkRules(() => { antes++; return undefined })
    ctx2.root.walkRules(() => { depois++; return undefined })
    expect(depois).toBe(antes + 1)
  })

  it('bloco novo sem âncora (desktop-first) tem indentação correta', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    ed.ensureMedia(1200, 'max', '.titulo', { 'font-size': '48px' })
    const out = ed.toString()

    // Extract indentation without imposing a specific quantity
    const indent1200 = indentDe(out, '@media (max-width: 1200px)')
    const indent900 = indentDe(out, '@media (max-width: 900px)')

    // Both should have the same indentation
    expect(indent1200).toBe(indent900)
    reparse(out)
  })

  it('bloco novo sem âncora (mobile-first) tem indentação correta e ordem crescente', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
  <style>
    body { margin: 0; }
    @media (min-width: 600px) {
      .card { width: 50%; }
    }
    @media (min-width: 900px) {
      .card { width: 33%; }
    }
  </style>
</head>
<body></body>
</html>`

    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.ensureMedia(200, 'min', '.card', { 'padding': '8px' })
    const out = ed.toString()

    // Check order: 200 < 600 < 900
    const i200 = out.indexOf('@media (min-width: 200px)')
    const i600 = out.indexOf('@media (min-width: 600px)')
    const i900 = out.indexOf('@media (min-width: 900px)')
    expect(i200).toBeLessThan(i600)
    expect(i600).toBeLessThan(i900)

    // Check indentation: new block should have same indentation as existing ones
    const indent200 = indentDe(out, '@media (min-width: 200px)')
    const indent600 = indentDe(out, '@media (min-width: 600px)')
    expect(indent200).toBe(indent600)

    reparse(out)
  })
})
