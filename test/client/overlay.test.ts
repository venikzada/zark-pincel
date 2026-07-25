// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { selecionavel, escolherAlvo, seletorDe } from '../../src/client/overlay.js'

describe('selecionavel', () => {
  it('aceita elemento carimbado', () => {
    document.body.innerHTML = `<h1 data-zk-id="3">x</h1>`
    expect(selecionavel(document.querySelector('h1')!)).toEqual({ ok: true })
  })

  it('RECUSA elemento sem carimbo e explica o porquê', () => {
    document.body.innerHTML = `<h1>x</h1>`
    const r = selecionavel(document.querySelector('h1')!)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.motivo).toContain('JavaScript')
    }
  })
})

describe('escolherAlvo', () => {
  it('desce para o filho quando o candidato é container grande', () => {
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec"><article data-zk-id="2" id="art">x</article></section>`
    const sec = document.getElementById('sec')!
    const art = document.getElementById('art')!

    // section ocupa 90% do viewport, article ocupa 10%
    sec.getBoundingClientRect = () => ({ width: 900, height: 900 }) as DOMRect
    art.getBoundingClientRect = () => ({ width: 300, height: 300 }) as DOMRect

    expect(escolherAlvo(sec, 1000 * 1000).id).toBe('art')
  })

  it('mantém o elemento quando ele é pequeno', () => {
    document.body.innerHTML = `<article data-zk-id="2" id="art">x</article>`
    const art = document.getElementById('art')!
    art.getBoundingClientRect = () => ({ width: 300, height: 300 }) as DOMRect
    expect(escolherAlvo(art, 1000 * 1000).id).toBe('art')
  })
})

describe('seletorDe', () => {
  it('usa id quando existe', () => {
    document.body.innerHTML = `<h1 id="titulo" class="a b">x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('#titulo')
  })

  it('usa as classes quando não há id', () => {
    document.body.innerHTML = `<h1 class="titulo grande">x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('.titulo.grande')
  })

  it('ignora as classes internas do pincel', () => {
    document.body.innerHTML = `<h1 class="titulo zk-hover">x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('.titulo')
  })

  it('cai no nome da tag quando não há id nem classe', () => {
    document.body.innerHTML = `<h1>x</h1>`
    expect(seletorDe(document.querySelector('h1')!)).toBe('h1')
  })
})
