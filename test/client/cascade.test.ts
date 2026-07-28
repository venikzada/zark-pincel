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

  it('lista com vírgula usa a MAIOR especificidade das partes, não a soma (promovido)', () => {
    // `.a, .b` é uma lista de dois seletores simples — não vira "mais
    // específico" que `.card` só por listar dois. A especificidade da lista
    // é a de uma única parte (100), nunca a soma delas (200, que faria a
    // lista vencer .card por acidente de como o CSS foi escrito).
    expect(specificityOf('.a, .b')).toBe(100)
    expect(specificityOf('.a, .b')).toBe(specificityOf('.a'))
    expect(specificityOf('.a, .b')).toBe(specificityOf('.card'))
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
    // '[unclosed' realmente lança DOMException em happy-dom (ao contrário de
    // '::-webkit-lixo(', que apenas devolve false) — exercita o catch de fato.
    const ruins: StampedRule[] = [{ selector: '[unclosed', media: null, props: ['font-size'] }]
    expect(() => resolveGoverning(el, 'font-size', ruins, null)).not.toThrow()
  })

  it('regra base se aplica mesmo com media ativo, quando a propriedade só está na base', () => {
    const el = montar()
    // 'color' só é declarado na regra base (.titulo, media: null) — precisa
    // ser encontrado mesmo com um @media diferente ativo.
    const g = resolveGoverning(el, 'color', RULES, '(max-width: 600px)')
    expect(g?.selector).toBe('.titulo')
    expect(g?.media).toBeNull()
  })

  it('propriedade na base e no media ativo: a do media vence', () => {
    const el = montar()
    const regras: StampedRule[] = [
      { selector: '.titulo', media: null, props: ['font-size'] },
      { selector: '.titulo', media: '(max-width: 600px)', props: ['font-size'] },
    ]
    const g = resolveGoverning(el, 'font-size', regras, '(max-width: 600px)')
    expect(g?.selector).toBe('.titulo')
    expect(g?.media).toBe('(max-width: 600px)')
  })

  it('traz o valor CRU declarado da regra vencedora (Governing.value)', () => {
    const el = montar()
    const regras: StampedRule[] = [
      { selector: '.titulo', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } },
    ]
    const g = resolveGoverning(el, 'font-size', regras, null)
    expect(g?.value).toBe('clamp(2.6rem, 7vw, 5.4rem)')
  })

  it('regra sem `values` (literal antigo) devolve value null — não quebra', () => {
    const el = montar()
    const g = resolveGoverning(el, 'font-size', RULES, null)
    expect(g?.value).toBeNull()
  })

  it('e se tiver mais de uma regra batendo, cada uma com seu próprio value? o value é da regra VENCEDORA, não de qualquer uma', () => {
    const el = montar()
    const regras: StampedRule[] = [
      { selector: 'h1', media: null, props: ['font-size'], values: { 'font-size': '16px' } },
      { selector: '.titulo', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2rem, 5vw, 4rem)' } },
    ]
    const g = resolveGoverning(el, 'font-size', regras, null)
    expect(g?.selector).toBe('.titulo')
    expect(g?.value).toBe('clamp(2rem, 5vw, 4rem)')
  })

  it('empate de especificidade: a última regra declarada vence', () => {
    document.body.innerHTML = `<h1 class="titulo destaque">Olá</h1>`
    const el = document.querySelector('h1')!
    const regras: StampedRule[] = [
      { selector: '.titulo', media: null, props: ['font-size'] },
      { selector: '.destaque', media: null, props: ['font-size'] },
    ]
    // ambas especificidade 100 (uma classe cada); a última declarada vence
    const g = resolveGoverning(el, 'font-size', regras, null)
    expect(g?.selector).toBe('.destaque')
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

  it('só min-width ativas: a maior vence', () => {
    const rules: StampedRule[] = [
      { selector: '.a', media: '(min-width: 700px)', props: ['x'] },
      { selector: '.a', media: '(min-width: 1000px)', props: ['x'] },
    ]
    expect(activeMedia(rules, () => true)).toBe('(min-width: 1000px)')
  })

  it('min-width e max-width ativas juntas: resultado independe da ordem de entrada', () => {
    const ordemA: StampedRule[] = [
      { selector: '.a', media: '(min-width: 700px)', props: ['x'] },
      { selector: '.a', media: '(max-width: 900px)', props: ['x'] },
    ]
    const ordemB: StampedRule[] = [
      { selector: '.a', media: '(max-width: 900px)', props: ['x'] },
      { selector: '.a', media: '(min-width: 700px)', props: ['x'] },
    ]
    const matcher = () => true
    const resultadoA = activeMedia(ordemA, matcher)
    const resultadoB = activeMedia(ordemB, matcher)
    // prova que o comparador é consistente: mesmo conjunto, ordens diferentes, mesmo vencedor
    expect(resultadoA).toBe(resultadoB)
    expect(resultadoA).toBe('(max-width: 900px)')
  })
})
