import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { load } from '../../src/server/load.js'
import { stamp } from '../../src/server/stamp.js'

const path = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('stamp', () => {
  it('carimba data-zk-id em todo elemento do body', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    expect(s.html).toContain('data-zk-id="')
    expect(s.count).toBeGreaterThanOrEqual(5)   // h1 + 2 span + 2 div
    // ids são únicos e sequenciais
    const ids = [...s.html.matchAll(/data-zk-id="(\d+)"/g)].map(m => Number(m[1]))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('exporta as regras com seletor, media e propriedades', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    const titulo = s.rules.find(r => r.selector === '.titulo' && r.media === null)
    expect(titulo?.props).toContain('font-size')

    const noMedia = s.rules.find(r => r.selector === '.titulo' && r.media === '(max-width: 900px)')
    expect(noMedia?.props).toContain('letter-spacing')
  })

  it('injeta __ZK_RULES e o script do overlay', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, 'console.log("overlay aqui")')
    expect(s.html).toContain('window.__ZK_RULES')
    expect(s.html).toContain('window.__ZK_SHA')
    expect(s.html).toContain('console.log("overlay aqui")')
  })

  it('O CARIMBO NUNCA VAI AO DISCO — o arquivo original fica intacto', () => {
    const antes = readFileSync(path('minimo.html'), 'utf8')
    const ctx = load(path('minimo.html'))
    stamp(ctx, '/* overlay */')
    expect(readFileSync(path('minimo.html'), 'utf8')).toBe(antes)
    expect(antes).not.toContain('data-zk-id')
    expect(ctx.html).not.toContain('data-zk-id')
  })

  it('funciona no arquivo real', () => {
    const ctx = load(path('landing.html'))
    const s = stamp(ctx, '/* overlay */')
    expect(s.count).toBeGreaterThan(50)
    expect(s.rules.some(r => r.selector === '.hero h1')).toBe(true)
  })
})
