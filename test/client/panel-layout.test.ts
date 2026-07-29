// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { calcularPosicaoPainel, reposicionarPainel, limparPosicaoPainel, type Retangulo } from '../../src/client/panel/layout.js'

const JANELA = { largura: 1280, altura: 800 }
const PAINEL = { largura: 300, altura: 400 }

/** Retângulo do painel resultante de um {top,left} — pro teste comparar geometria, não só números soltos. */
const retanguloDoPainel = (pos: { top: number; left: number }): Retangulo => ({
  top: pos.top, left: pos.left, right: pos.left + PAINEL.largura, bottom: pos.top + PAINEL.altura,
})

const sobrepoem = (a: Retangulo, b: Retangulo): boolean =>
  !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)

describe('calcularPosicaoPainel — o painel nunca cobre o elemento selecionado', () => {
  it('elemento no canto inferior-direito: painel foge pra outro canto', () => {
    const alvo: Retangulo = { top: 600, left: 900, right: 1264, bottom: 784 }
    const pos = calcularPosicaoPainel(JANELA, PAINEL, alvo)
    expect(sobrepoem(retanguloDoPainel(pos), alvo)).toBe(false)
  })

  it('elemento no canto superior-esquerdo: painel continua no canto padrão (baixo-direita)', () => {
    const alvo: Retangulo = { top: 0, left: 0, right: 200, bottom: 100 }
    const pos = calcularPosicaoPainel(JANELA, PAINEL, alvo)
    expect(sobrepoem(retanguloDoPainel(pos), alvo)).toBe(false)
    // preferência de sempre: baixo-direita quando ele não colide
    expect(pos).toEqual({ top: JANELA.altura - PAINEL.altura - 16, left: JANELA.largura - PAINEL.largura - 16 })
  })

  it('elemento bem no centro da tela: qualquer um dos quatro cantos escapa dele', () => {
    const alvo: Retangulo = { top: 350, left: 540, right: 740, bottom: 450 }
    const pos = calcularPosicaoPainel(JANELA, PAINEL, alvo)
    expect(sobrepoem(retanguloDoPainel(pos), alvo)).toBe(false)
  })

  // e se tiver mais de um alvo possível (elemento grande, quase a tela toda)?
  it('elemento enorme cobrindo quase toda a viewport: escolhe o canto que sobra, sem estourar', () => {
    const alvo: Retangulo = { top: 0, left: 0, right: 1200, bottom: 750 }
    const pos = calcularPosicaoPainel(JANELA, PAINEL, alvo)
    // não há canto totalmente livre: a função não pode lançar, e devolve uma posição válida (fallback)
    expect(pos.top).toBeTypeOf('number')
    expect(pos.left).toBeTypeOf('number')
  })

  it('elemento no canto superior-direito: painel vai para baixo-esquerda (segunda preferência) se baixo-direita colidir', () => {
    // alvo ocupa a metade direita inteira, de cima a baixo — baixo-direita colide,
    // baixo-esquerda não
    const alvo: Retangulo = { top: 0, left: 700, right: 1280, bottom: 800 }
    const pos = calcularPosicaoPainel(JANELA, PAINEL, alvo)
    expect(sobrepoem(retanguloDoPainel(pos), alvo)).toBe(false)
    expect(pos.left).toBeLessThan(700)
  })
})

describe('FALSIFICABILIDADE — se a função sempre devolvesse o canto padrão, o teste do canto inferior-direito falharia', () => {
  it('prova: o canto padrão sozinho colide com um alvo que ocupa o canto inferior-direito', () => {
    const alvo: Retangulo = { top: 600, left: 900, right: 1264, bottom: 784 }
    const cantoPadrao = { top: JANELA.altura - PAINEL.altura - 16, left: JANELA.largura - PAINEL.largura - 16 }
    expect(sobrepoem(retanguloDoPainel(cantoPadrao), alvo)).toBe(true)
  })
})

describe('reposicionarPainel / limparPosicaoPainel — integração com o DOM', () => {
  it('aplica top/left calculados e zera right/bottom', () => {
    document.body.innerHTML = '<div id="p"></div>'
    const el = document.getElementById('p') as HTMLElement
    Object.defineProperty(el, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: 400, configurable: true })

    reposicionarPainel(el, { top: 600, left: 900, right: 1264, bottom: 784 })

    expect(el.style.right).toBe('auto')
    expect(el.style.bottom).toBe('auto')
    expect(el.style.top).not.toBe('')
    expect(el.style.left).not.toBe('')
  })

  it('limparPosicaoPainel desfaz o posicionamento inline', () => {
    document.body.innerHTML = '<div id="p"></div>'
    const el = document.getElementById('p') as HTMLElement
    el.style.top = '10px'
    el.style.left = '20px'
    el.style.right = 'auto'
    el.style.bottom = 'auto'

    limparPosicaoPainel(el)

    expect(el.style.top).toBe('')
    expect(el.style.left).toBe('')
    expect(el.style.right).toBe('')
    expect(el.style.bottom).toBe('')
  })
})
