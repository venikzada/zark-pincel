import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { load, abs } from '../../src/server/load.js'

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
