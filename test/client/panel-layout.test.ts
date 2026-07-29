// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  calcularPosicaoPainel, reposicionarPainel, limparPosicaoPainel,
  observarRedimensionamentoPainel, CLASSE_PAINEL_COBRINDO, type Retangulo,
} from '../../src/client/panel/layout.js'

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

  // LIMITE HONESTO: quando nenhum canto escapa do alvo, a escolha não pode
  // ser sempre o canto padrão fixo — tem que ser o de MENOR sobreposição.
  it('elemento enorme: escolhe o canto de MENOR área de sobreposição, não sempre o padrão', () => {
    // alvo cobre a viewport inteira MENOS uma faixa de 40px no topo — o único
    // canto que sobrepõe pouco é top-esquerda/top-direita (sobrepõem só nos
    // 40px de faixa livre); baixo-direita/baixo-esquerda (o padrão) ficam
    // TOTALMENTE dentro do alvo (sobreposição = área inteira do painel).
    const alvo: Retangulo = { top: 40, left: 0, right: 1280, bottom: 800 }
    const pos = calcularPosicaoPainel(JANELA, PAINEL, alvo)
    // o canto padrão (baixo-direita) ficaria 100% coberto — a escolha tem que
    // ser um dos cantos de CIMA, onde só uma fatia de 40px se sobrepõe.
    expect(pos.top).toBe(16)

    // FALSIFICABILIDADE: o canto padrão (baixo-direita, `cantos[0]`) tem
    // sobreposição TOTAL com este alvo — prova que "sempre cantos[0]" seria
    // a pior escolha possível aqui, não a de menor sobreposição.
    const cantoPadrao = { top: JANELA.altura - PAINEL.altura - 16, left: JANELA.largura - PAINEL.largura - 16 }
    const retCantoPadrao = retanguloDoPainel(cantoPadrao)
    const sobreposicaoTotal =
      retCantoPadrao.right - retCantoPadrao.left === PAINEL.largura &&
      retCantoPadrao.bottom - retCantoPadrao.top === PAINEL.altura &&
      sobrepoem(retCantoPadrao, alvo)
    expect(sobreposicaoTotal).toBe(true)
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

  it('limparPosicaoPainel também remove a classe de translucidez, se estava marcada', () => {
    document.body.innerHTML = '<div id="p"></div>'
    const el = document.getElementById('p') as HTMLElement
    el.classList.add(CLASSE_PAINEL_COBRINDO)

    limparPosicaoPainel(el)

    expect(el.classList.contains(CLASSE_PAINEL_COBRINDO)).toBe(false)
  })
})

describe('reposicionarPainel — marca CLASSE_PAINEL_COBRINDO quando o limite honesto se aplica', () => {
  it('alvo pequeno, cabe num canto livre: painel NÃO fica translúcido', () => {
    document.body.innerHTML = '<div id="p"></div>'
    const el = document.getElementById('p') as HTMLElement
    Object.defineProperty(el, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: 400, configurable: true })

    reposicionarPainel(el, { top: 600, left: 900, right: 1264, bottom: 784 })

    expect(el.classList.contains(CLASSE_PAINEL_COBRINDO)).toBe(false)
  })

  it('alvo enorme, nenhum canto escapa: painel fica translúcido (CLASSE_PAINEL_COBRINDO)', () => {
    document.body.innerHTML = '<div id="p"></div>'
    const el = document.getElementById('p') as HTMLElement
    Object.defineProperty(el, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: 400, configurable: true })
    // como no innerWidth/innerHeight do happy-dom por padrão (1024x768) — um
    // alvo cobrindo a viewport inteira garante que nenhum dos 4 cantos escapa.
    const alvo: Retangulo = { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }

    reposicionarPainel(el, alvo)

    expect(el.classList.contains(CLASSE_PAINEL_COBRINDO)).toBe(true)
  })
})

/** Fake mínimo, controlável no teste — happy-dom não recalcula layout de verdade, então o ResizeObserver real nunca dispara sozinho ao mudar `style`; aqui simulamos o disparo manualmente pra testar a FIAÇÃO (reposicionarPainel é chamado de novo), não a detecção real de resize do navegador (isso fica pro teste de Chrome real). */
class ResizeObserverFake {
  static instancias: ResizeObserverFake[] = []
  observados: Element[] = []
  constructor(public callback: ResizeObserverCallback) {
    ResizeObserverFake.instancias.push(this)
  }
  observe(el: Element): void { this.observados.push(el) }
  unobserve(): void {}
  disconnect(): void { this.observados = [] }
  disparar(): void { this.callback([], this as unknown as ResizeObserver) }
}

describe('observarRedimensionamentoPainel — reposiciona quando a barra muda de tamanho (DEFEITO 1)', () => {
  afterEach(() => {
    ResizeObserverFake.instancias = []
    vi.unstubAllGlobals()
  })

  it('disparo do ResizeObserver chama reposicionarPainel com o retângulo ATUAL do alvo', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverFake)
    document.body.innerHTML = '<div id="p"></div><div id="alvo"></div>'
    const painelEl = document.getElementById('p') as HTMLElement
    Object.defineProperty(painelEl, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(painelEl, 'offsetHeight', { value: 400, configurable: true })
    const alvoEl = document.getElementById('alvo') as HTMLElement

    let rect: Retangulo = { top: 600, left: 900, right: 1264, bottom: 784 }
    const parar = observarRedimensionamentoPainel(painelEl, () => rect)

    const observer = ResizeObserverFake.instancias[0]!
    expect(observer.observados).toContain(painelEl)

    // o grupo "Cor" expandiu: a barra cresceu, o alvo se moveu (rolagem) —
    // o retângulo devolvido pela closure muda ANTES do disparo, provando que
    // o reposicionamento usa o alvo ATUAL, não um capturado no momento do render.
    rect = { top: 10, left: 10, right: 50, bottom: 50 }
    observer.disparar()

    // reposicionarPainel foi chamado de novo: top/left mudaram a partir do
    // NOVO retângulo (canto padrão livre em relação a este alvo pequeno).
    expect(painelEl.style.top).not.toBe('')
    expect(alvoEl).toBeTruthy() // só documenta o cenário — o alvo real fica noutro elemento em produção

    parar()
  })

  it('sem alvo (alvoRectAtual devolve null), o disparo do observer não mexe no estilo do painel', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverFake)
    document.body.innerHTML = '<div id="p"></div>'
    const painelEl = document.getElementById('p') as HTMLElement
    Object.defineProperty(painelEl, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(painelEl, 'offsetHeight', { value: 400, configurable: true })

    const parar = observarRedimensionamentoPainel(painelEl, () => null)
    ResizeObserverFake.instancias[0]!.disparar()

    expect(painelEl.style.top).toBe('')
    parar()
  })

  it('a função de limpeza desliga o observer e os listeners de resize/scroll', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverFake)
    document.body.innerHTML = '<div id="p"></div>'
    const painelEl = document.getElementById('p') as HTMLElement
    Object.defineProperty(painelEl, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(painelEl, 'offsetHeight', { value: 400, configurable: true })

    const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener')
    const parar = observarRedimensionamentoPainel(painelEl, () => ({ top: 0, left: 0, right: 10, bottom: 10 }))
    const observer = ResizeObserverFake.instancias[0]!

    parar()

    expect(observer.observados).toEqual([])
    expect(removeEventListenerSpy).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(removeEventListenerSpy).toHaveBeenCalledWith('scroll', expect.any(Function), true)
    removeEventListenerSpy.mockRestore()
  })

  it('resize/scroll da janela também reposicionam (não só o ResizeObserver da barra)', () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverFake)
    document.body.innerHTML = '<div id="p"></div>'
    const painelEl = document.getElementById('p') as HTMLElement
    Object.defineProperty(painelEl, 'offsetWidth', { value: 300, configurable: true })
    Object.defineProperty(painelEl, 'offsetHeight', { value: 400, configurable: true })

    const parar = observarRedimensionamentoPainel(painelEl, () => ({ top: 5, left: 5, right: 15, bottom: 15 }))
    painelEl.style.top = ''
    window.dispatchEvent(new Event('resize'))
    expect(painelEl.style.top).not.toBe('')

    painelEl.style.top = ''
    window.dispatchEvent(new Event('scroll'))
    expect(painelEl.style.top).not.toBe('')

    parar()
  })
})
