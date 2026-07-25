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
