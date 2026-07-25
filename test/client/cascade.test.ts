// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { resolveGoverning, specificityOf, activeMedia } from '../../src/client/cascade.js'
import type { StampedRule } from '../../src/server/stamp.js'

const RULES: StampedRule[] = [
  { selector: '.titulo', media: null, props: ['font-size', 'color'] },
  { selector: 'h1', media: null, props: ['font-size'] },
  { selector: '.titulo', media: '(max-width: 600px)', props: ['line-height'] },
  { selector: '.card', media: null, props: ['border'] },
]

function montar() {
  document.body.innerHTML = `<h1 class="titulo">Olá</h1><div class="card">a</div>`
  return document.querySelector('h1')!
}

describe('specificityOf', () => {
  it('classe vence elemento', () => {
    expect(specificityOf('.titulo')).toBeGreaterThan(specificityOf('h1'))
  })
  it('id vence classe', () => {
    expect(specificityOf('#x')).toBeGreaterThan(specificityOf('.titulo'))
  })
  it('seletor composto soma', () => {
    expect(specificityOf('.a .b')).toBeGreaterThan(specificityOf('.a'))
  })
})

describe('resolveGoverning', () => {
  it('escolhe a regra de maior especificidade que declara a propriedade', () => {
    const el = montar()
    const g = resolveGoverning(el, 'font-size', RULES, null)
    expect(g?.selector).toBe('.titulo')       // .titulo (0,1,0) vence h1 (0,0,1)
  })

  it('devolve null quando nenhuma regra declara a propriedade', () => {
    const el = montar()
    expect(resolveGoverning(el, 'letter-spacing', RULES, null)).toBeNull()
  })

  it('ignora regras de outro @media', () => {
    const el = montar()
    const g = resolveGoverning(el, 'line-height', RULES, null)
    expect(g).toBeNull()
  })

  it('acha a regra do @media quando ele está ativo', () => {
    const el = montar()
    const g = resolveGoverning(el, 'line-height', RULES, '(max-width: 600px)')
    expect(g?.selector).toBe('.titulo')
    expect(g?.media).toBe('(max-width: 600px)')
  })

  it('não confunde elementos diferentes', () => {
    montar()
    const card = document.querySelector('.card')!
    expect(resolveGoverning(card, 'font-size', RULES, null)).toBeNull()
    expect(resolveGoverning(card, 'border', RULES, null)?.selector).toBe('.card')
  })

  it('não explode com seletor inválido', () => {
    const el = montar()
    const ruins: StampedRule[] = [{ selector: '::-webkit-lixo(', media: null, props: ['font-size'] }]
    expect(() => resolveGoverning(el, 'font-size', ruins, null)).not.toThrow()
  })
})

describe('activeMedia', () => {
  it('devolve o @media dimensional ativo mais específico', () => {
    const rules: StampedRule[] = [
      { selector: '.a', media: '(max-width: 900px)', props: ['x'] },
      { selector: '.a', media: '(max-width: 600px)', props: ['x'] },
    ]
    // simula viewport de 500px: as duas queries batem; a mais estreita vence
    expect(activeMedia(rules, q => q === '(max-width: 900px)' || q === '(max-width: 600px)'))
      .toBe('(max-width: 600px)')
  })

  it('devolve null quando nenhuma bate', () => {
    const rules: StampedRule[] = [{ selector: '.a', media: '(max-width: 600px)', props: ['x'] }]
    expect(activeMedia(rules, () => false)).toBeNull()
  })
})
