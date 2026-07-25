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
  it('desce para o filho quando o candidato é container grande (clique dentro do filho único)', () => {
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec"><article data-zk-id="2" id="art">x</article></section>`
    const sec = document.getElementById('sec')!
    const art = document.getElementById('art')!

    // section ocupa 90% do viewport, article ocupa 10%
    sec.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) as DOMRect
    art.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 }) as DOMRect

    // clique dentro da área do article
    expect(escolherAlvo(sec, 1000 * 1000, { x: 150, y: 150 }).id).toBe('art')
  })

  it('mantém o elemento quando ele é pequeno', () => {
    document.body.innerHTML = `<article data-zk-id="2" id="art">x</article>`
    const art = document.getElementById('art')!
    art.getBoundingClientRect = () => ({ width: 300, height: 300 }) as DOMRect
    expect(escolherAlvo(art, 1000 * 1000).id).toBe('art')
  })

  it('desce para o filho SOB O CURSOR, não para o primeiro carimbado (container com vários filhos)', () => {
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec">
        <div data-zk-id="10" id="c1">a</div>
        <div data-zk-id="11" id="c2">b</div>
        <div data-zk-id="12" id="c3">c</div>
      </section>`
    const sec = document.getElementById('sec')!
    const c1 = document.getElementById('c1')!
    const c2 = document.getElementById('c2')!
    const c3 = document.getElementById('c3')!

    sec.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) as DOMRect
    c1.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) as DOMRect
    c2.getBoundingClientRect = () => ({ left: 200, top: 0, right: 300, bottom: 100, width: 100, height: 100 }) as DOMRect
    c3.getBoundingClientRect = () => ({ left: 400, top: 0, right: 500, bottom: 100, width: 100, height: 100 }) as DOMRect

    // clique dentro do TERCEIRO filho — não do primeiro
    expect(escolherAlvo(sec, 1000 * 1000, { x: 450, y: 50 }).id).toBe('c3')
  })

  it('para no container quando o ponto cai fora de todos os filhos (padding/gap do próprio container)', () => {
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec">
        <div data-zk-id="10" id="c1">a</div>
        <div data-zk-id="11" id="c2">b</div>
        <div data-zk-id="12" id="c3">c</div>
      </section>`
    const sec = document.getElementById('sec')!
    const c1 = document.getElementById('c1')!
    const c2 = document.getElementById('c2')!
    const c3 = document.getElementById('c3')!

    sec.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) as DOMRect
    c1.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) as DOMRect
    c2.getBoundingClientRect = () => ({ left: 200, top: 0, right: 300, bottom: 100, width: 100, height: 100 }) as DOMRect
    c3.getBoundingClientRect = () => ({ left: 400, top: 0, right: 500, bottom: 100, width: 100, height: 100 }) as DOMRect

    // clique numa área do container que não cobre nenhum filho
    expect(escolherAlvo(sec, 1000 * 1000, { x: 700, y: 700 }).id).toBe('sec')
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
