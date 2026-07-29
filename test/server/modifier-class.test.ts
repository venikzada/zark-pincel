import { describe, it, expect } from 'vitest'
import { index } from '../../src/server/load.js'
import { classeModificadoraExistente, modifierClassNameFor } from '../../src/server/modifier-class.js'

const doc = (bodyHtml: string) =>
  index(`<!DOCTYPE html><html><head><style>.section-title{color:red}</style></head><body>${bodyHtml}</body></html>`)

describe('classeModificadoraExistente', () => {
  it('null quando o elemento não tem nenhuma classe modificadora nossa', () => {
    const ctx = doc('<h2 class="section-title reveal">Um</h2>')
    expect(classeModificadoraExistente(ctx, 0)).toBeNull()
  })

  it('acha a classe modificadora existente pelo sufixo --zk<id>, entre outras classes do autor', () => {
    const ctx = doc('<h2 class="section-title reveal section-title--zk0">Um</h2>')
    expect(classeModificadoraExistente(ctx, 0)).toBe('section-title--zk0')
  })

  it('não confunde a classe modificadora de OUTRO elemento (zkId errado)', () => {
    const ctx = doc(`
      <h2 class="section-title section-title--zk0">Um</h2>
      <h2 class="section-title">Dois</h2>`)
    expect(classeModificadoraExistente(ctx, 1)).toBeNull()
  })

  it('elemento inexistente devolve null em vez de lançar', () => {
    const ctx = doc('<h2 class="section-title">Um</h2>')
    expect(classeModificadoraExistente(ctx, 99)).toBeNull()
  })
})

describe('modifierClassNameFor', () => {
  it('deriva um nome legível do seletor quando não há classe prévia', () => {
    const ctx = doc('<h2 class="section-title">Um</h2>')
    const r = modifierClassNameFor(ctx, '.section-title', 0)
    expect(r.className).toBe('section-title--zk0')
    expect(r.reused).toBe(false)
  })

  it('reaproveita a classe já presente em vez de derivar uma nova', () => {
    const ctx = doc('<h2 class="section-title reveal section-title--zk0">Um</h2>')
    const r = modifierClassNameFor(ctx, '.section-title.reveal.section-title--zk0', 0)
    expect(r.className).toBe('section-title--zk0')
    expect(r.reused).toBe(true)
  })

  it('sanitiza seletores com # e caracteres não alfanuméricos', () => {
    const ctx = doc('<h2 id="hero">Um</h2>')
    expect(modifierClassNameFor(ctx, '#hero', 0).className).toBe('hero--zk0')
  })

  // e se o elemento SEGUNDO de vários tiver que gerar um nome diferente do
  // primeiro? — o zkId entra no nome, então dois elementos com o MESMO
  // seletor original nunca colidem na classe modificadora
  it('dois elementos com o mesmo seletor original geram classes DIFERENTES (zkId no nome)', () => {
    const ctx = doc(`
      <h2 class="section-title">Um</h2>
      <h2 class="section-title">Dois</h2>`)
    expect(modifierClassNameFor(ctx, '.section-title', 0).className).toBe('section-title--zk0')
    expect(modifierClassNameFor(ctx, '.section-title', 1).className).toBe('section-title--zk1')
  })
})
