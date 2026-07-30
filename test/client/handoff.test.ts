// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { xpathDe, coletarContexto } from '../../src/client/handoff.js'
import type { StampedRule } from '../../src/server/stamp.js'

function montarLista(n: number): HTMLElement[] {
  document.body.innerHTML = `<ul class="lista">${Array.from({ length: n }, (_, i) => `<li class="card" data-zk-id="${i}">card ${i}</li>`).join('')}</ul>`
  return [...document.querySelectorAll('.card')] as HTMLElement[]
}

describe('xpathDe', () => {
  it('5 irmãos idênticos geram 5 XPaths distintos', () => {
    const cards = montarLista(5)
    const xpaths = cards.map(xpathDe)
    expect(new Set(xpaths).size).toBe(5)
  })

  it('cada XPath resolve de volta ao próprio elemento, via um resolver posicional equivalente ao document.evaluate (happy-dom não implementa XPath — a resolução real em Chrome está em test/aceitacao-chrome.test.ts)', () => {
    const cards = montarLista(5)
    for (const card of cards) {
      const xpath = xpathDe(card)
      // resolve manualmente o XPath posicional: cada passo tag[n] desce pro
      // n-ésimo filho de mesmo nome — o MESMO algoritmo que document.evaluate
      // aplicaria a um XPath absoluto deste formato.
      const passos = xpath.split('/').filter(Boolean)
      let atual: Element = document.documentElement
      for (const passo of passos.slice(1)) {
        const m = /^([a-z0-9-]+)\[(\d+)\]$/.exec(passo)
        expect(m, `passo malformado: ${passo}`).not.toBeNull()
        if (!m) throw new Error('inalcançável')
        const [, tag, indiceStr] = m
        const indice = Number(indiceStr)
        const filhos = [...atual.children].filter(c => c.tagName.toLowerCase() === tag)
        const proximo = filhos[indice - 1]
        expect(proximo, `filho ${tag}[${indice}] não encontrado`).toBeDefined()
        atual = proximo!
      }
      expect(atual).toBe(card)
    }
  })

  it('caso singular: elemento único (sem irmãos de mesma tag) também recebe um XPath válido (índice 1)', () => {
    document.body.innerHTML = `<section class="unico"></section>`
    const el = document.querySelector('.unico')!
    expect(xpathDe(el)).toMatch(/section\[1\]$/)
  })
})

describe('coletarContexto', () => {
  const regras: StampedRule[] = [
    { selector: '.card', media: null, props: ['color', 'padding'], values: { color: 'var(--lava)', padding: '8px' } },
    { selector: '.card', media: '(max-width: 600px)', props: ['padding'], values: { padding: '4px' } },
    { selector: '.outra-coisa', media: null, props: ['display'], values: { display: 'none' } },
  ]

  it('coleta seletor, xpath, zkId, regras que batem (ignora as que não batem) e serializa em JSON válido', () => {
    const [card] = montarLista(3)
    const ctx = coletarContexto(card!, regras)

    expect(ctx.seletor).toBe('.card')
    expect(ctx.zkId).toBe(0)
    expect(ctx.xpath).toMatch(/li\[1\]$/)
    expect(ctx.regras.map(r => r.selector)).toEqual(['.card', '.card'])
    expect(ctx.regras.some(r => r.selector === '.outra-coisa')).toBe(false)

    // JSON.stringify nunca falha por conteúdo de string (mesmo truncado no
    // meio) — a garantia real é que o objeto INTEIRO sobrevive ao round-trip.
    const bruto = JSON.stringify(ctx)
    expect(() => JSON.parse(bruto)).not.toThrow()
    expect(JSON.parse(bruto)).toEqual(ctx)
  })

  it('plural: dois elementos DIFERENTES (índices 0 e 2) produzem XPaths e zkIds distintos', () => {
    const cards = montarLista(3)
    const ctxA = coletarContexto(cards[0]!, regras)
    const ctxC = coletarContexto(cards[2]!, regras)
    expect(ctxA.xpath).not.toBe(ctxC.xpath)
    expect(ctxA.zkId).not.toBe(ctxC.zkId)
  })

  it('elemento com HTML gigante é truncado e o JSON continua válido, com a marca de corte', () => {
    document.body.innerHTML = `<div class="gigante" data-zk-id="0">${'x'.repeat(5000)}</div>`
    const el = document.querySelector('.gigante')!
    const ctx = coletarContexto(el, [])

    expect(ctx.html.length).toBeLessThan(1600)
    expect(ctx.html.endsWith('…')).toBe(true)
    expect(() => JSON.parse(JSON.stringify(ctx))).not.toThrow()
  })

  it('plural: texto visível gigante E vizinhos gigantes truncam INDEPENDENTEMENTE, cada um com sua própria marca', () => {
    document.body.innerHTML = `
      <p class="antes">${'a'.repeat(2000)}</p>
      <div class="alvo" data-zk-id="1">${'z'.repeat(2000)}</div>
      <p class="depois">${'d'.repeat(2000)}</p>
    `
    const el = document.querySelector('.alvo')!
    const ctx = coletarContexto(el, [])

    expect(ctx.textoVisivel.length).toBeLessThanOrEqual(513)
    expect(ctx.textoVisivel.endsWith('…')).toBe(true)
    expect(ctx.htmlVizinhos).toContain('anterior:')
    expect(ctx.htmlVizinhos).toContain('seguinte:')
    expect(ctx.htmlVizinhos).toContain('…')
  })

  it('sem irmãos: htmlVizinhos diz explicitamente que não há nenhum', () => {
    document.body.innerHTML = `<div class="sozinho" data-zk-id="0">oi</div>`
    const el = document.querySelector('.sozinho')!
    const ctx = coletarContexto(el, [])
    expect(ctx.htmlVizinhos).toBe('(nenhum irmão)')
  })

  it('cssFacts vem achatado (Record<string,string>), com pelo menos "tag" presente', () => {
    const [card] = montarLista(1)
    const ctx = coletarContexto(card!, [])
    expect(ctx.cssFacts.tag).toBe('li')
  })
})
