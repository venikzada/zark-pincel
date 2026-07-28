import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { load, index } from '../../src/server/load.js'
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
    // landing.html tem exatamente 2 @media: (max-width: 760px) e
    // (prefers-reduced-motion: reduce) — só o primeiro é dimensional.
    // `b.px` é sempre finito por construção (Number(regex) ou nunca entra
    // no array), então `every(Number.isFinite)` era tautológico e não
    // provava que o não-dimensional foi de fato excluído.
    expect(info.bps).toHaveLength(1)
    expect(info.bps.some(b => b.px === 760 && b.kind === 'max')).toBe(true)
  })

  it('parseMediaQuery lê min e max, e rejeita o resto', () => {
    expect(parseMediaQuery('(max-width: 760px)')).toEqual({ kind: 'max', px: 760 })
    expect(parseMediaQuery('(min-width: 48rem)')).toBeNull()   // só px por enquanto
    expect(parseMediaQuery('(prefers-reduced-motion: reduce)')).toBeNull()
  })

  it('parseMediaQuery exige fronteira depois do número — "900pxzzz" não é 900px válido (promovido)', () => {
    expect(parseMediaQuery('(max-width: 900pxzzz)')).toBeNull()
    expect(parseMediaQuery('(min-width: 600pxzzz)')).toBeNull()
    // com espaço antes do fechamento continua válido
    expect(parseMediaQuery('(max-width: 900px )')).toEqual({ kind: 'max', px: 900 })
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

describe('findRule ignora regra dentro de @supports/@keyframes/@layer (I1)', () => {
  const html = `<!DOCTYPE html>
<html>
<head>
  <style>
    @supports (display: grid) {
      .card { font-size: 10px; }
    }
    @keyframes girar {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @layer base {
      .card { font-size: 30px; }
    }
    .card { font-size: 20px; }
  </style>
</head>
<body>
  <div class="card">a</div>
</body>
</html>`

  it('acha a regra da RAIZ, não a de dentro do @supports/@layer', () => {
    const ctx = index(html)
    const achada = findRule(ctx, '.card')
    expect(achada).not.toBeNull()
    // a regra certa é a da raiz (font-size: 20px), não a de @supports (10px)
    // nem a de @layer (30px) — as duas são casamento de seletor, mas
    // não-editáveis por estarem dentro de outra at-rule
    const declFontSize = achada!.nodes.find(n => n.type === 'decl' && n.prop === 'font-size')
    expect(declFontSize && 'value' in declFontSize ? declFontSize.value : null).toBe('20px')
  })

  it('devolve null quando o seletor SÓ existe dentro de @supports/@keyframes/@layer', () => {
    const soDentro = `<!DOCTYPE html>
<html>
<head>
  <style>
    @supports (display: grid) { .only-supports { color: red; } }
    @keyframes girar { 0% { opacity: 0; } 100% { opacity: 1; } }
  </style>
</head>
<body></body>
</html>`
    const ctx = index(soDentro)
    expect(findRule(ctx, '.only-supports')).toBeNull()
    expect(findRule(ctx, '0%')).toBeNull()
  })
})
