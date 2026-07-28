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

describe('escolherAlvo — subida até o elemento significativo (defeito 2)', () => {
  // elementFromPoint devolve FOLHA (o <em>/<strong>/<a> de dentro), não
  // container — a heurística de descida (>40%) sozinha nunca resolve isto:
  // ela só sabe descer. Estes testes cobrem a subida que falta.

  it('clicar sobre o <em> dentro do h1 seleciona o h1 (plural: <em> não vira alvo)', () => {
    document.body.innerHTML = `
      <h1 class="titulo" data-zk-id="1">Olá <em data-zk-id="2">mundo</em></h1>`
    const em = document.querySelector('em')!
    const h1 = document.querySelector('h1')!

    expect(escolherAlvo(em, 1000 * 1000)).toBe(h1)
  })

  it('clicar no <strong> dentro do parágrafo seleciona o parágrafo', () => {
    document.body.innerHTML = `
      <p class="a" data-zk-id="1">texto <strong data-zk-id="2">forte</strong> aqui</p>`
    const strong = document.querySelector('strong')!
    const p = document.querySelector('p')!

    expect(escolherAlvo(strong, 1000 * 1000)).toBe(p)
  })

  it('span inline COM classe de autor é significativo por si só: seleciona o próprio span', () => {
    document.body.innerHTML = `<span class="chip" data-zk-id="1">x</span>`
    const span = document.querySelector('span')!

    expect(escolherAlvo(span, 1000 * 1000)).toBe(span)
  })

  it('<a> com classe de autor seleciona o próprio <a>', () => {
    document.body.innerHTML = `<a href="#" class="btn" data-zk-id="1">ir</a>`
    const a = document.querySelector('a')!

    expect(escolherAlvo(a, 1000 * 1000)).toBe(a)
  })

  it('<a> SEM classe dentro de um parágrafo com classe seleciona o parágrafo', () => {
    document.body.innerHTML = `
      <p class="t" data-zk-id="1">texto <a href="#" data-zk-id="2">ir</a></p>`
    const a = document.querySelector('a')!
    const p = document.querySelector('p')!

    expect(escolherAlvo(a, 1000 * 1000)).toBe(p)
  })

  it('a subida não ultrapassa um teto >40% do viewport: para no último candidato menor', () => {
    document.body.innerHTML = `
      <section id="gigante" data-zk-id="1">
        <span data-zk-id="2"><em data-zk-id="3">leitura</em></span>
      </section>`
    const gigante = document.getElementById('gigante')!
    const span = document.querySelector('span')!
    const em = document.querySelector('em')!

    // section ocupa 90% do viewport — se a subida chegasse até ela, violaria o teto
    gigante.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) as DOMRect
    // span (nem carimbado nem com classe: não teria parado por significância) fica pequeno
    span.getBoundingClientRect = () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect

    // subiria de em -> span (span ainda não é significativo, mas o PRÓXIMO
    // candidato, a section, estoura o teto) -> para no span, não na section
    expect(escolherAlvo(em, 1000 * 1000)).toBe(span)
  })

  it('elemento sem data-zk-id em qualquer ponto da subida continua bloqueado com a mensagem de sempre', () => {
    // simula conteúdo injetado por JS: nada aqui foi carimbado por stamp.ts
    document.body.innerHTML = `<div><em>x</em></div>`
    const em = document.querySelector('em')!

    const alvo = escolherAlvo(em, 1000 * 1000)
    const r = selecionavel(alvo)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.motivo).toContain('JavaScript')
  })

  it('a descida de container >40% continua funcionando quando o próprio candidato de entrada já é significativo', () => {
    // mesmo teste de descida já existente, agora passando pela subida (que,
    // pra um elemento já significativo e carimbado, não faz nada)
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec"><article data-zk-id="2" id="art">x</article></section>`
    const sec = document.getElementById('sec')!
    const art = document.getElementById('art')!

    sec.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) as DOMRect
    art.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 }) as DOMRect

    expect(escolherAlvo(sec, 1000 * 1000, { x: 150, y: 150 }).id).toBe('art')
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
