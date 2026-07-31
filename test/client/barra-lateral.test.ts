// @vitest-environment happy-dom
//
// Forma da barra lateral (M2 — redesenho): FIXA, de altura total, ancorada à
// direita, com cabeçalho parado no topo e corpo rolável, e um botão que a
// recolhe pra uma aba estreita sem perder a seleção.
//
// LIMITE HONESTO deste arquivo: happy-dom resolve a cascata CSS (é daí que
// sai `getComputedStyle(painel).position`), mas NÃO faz layout —
// `getBoundingClientRect()` devolve zeros pra qualquer elemento. Por isso a
// altura real medida em pixel, e a prova de que a barra não empurra a página,
// vivem em test/aceitacao-chrome.test.ts, em Chrome de verdade. Aqui provamos
// o que happy-dom sabe responder de verdade: o valor COMPUTADO das
// propriedades que definem a forma, e a estrutura/estado do DOM.
import { describe, it, expect, afterEach } from 'vitest'
import { bootstrap } from '../../src/client/bootstrap.js'
import { CLASSE_RECOLHIDA } from '../../src/client/overlay.js'
import type { StampedRule } from '../../src/server/stamp.js'

interface SocketFalso {
  send(dado: string): void
  onMessage(cb: (dado: string) => void): void
  onClose(cb: () => void): void
}

const REGRAS: StampedRule[] = [
  { selector: '#t', media: null, props: ['font-size'], values: { 'font-size': '20px' } },
]

let desmontar: (() => void) | null = null

afterEach(() => {
  desmontar?.()
  desmontar = null
})

/** Monta o overlay num documento com um `<h1 id="t">` carimbado, e devolve o que os testes usam. */
function montar(): { root: ShadowRoot; painel: HTMLElement; alvo: HTMLElement; enviados: unknown[] } {
  document.body.innerHTML = '<h1 data-zk-id="1" id="t">Título</h1>'
  const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string }
  w.__ZK_RULES = REGRAS
  w.__ZK_SHA = 'sha-teste'

  const enviados: unknown[] = []
  const socket: SocketFalso = {
    send: dado => enviados.push(JSON.parse(dado)),
    onMessage: () => {},
    onClose: () => {},
  }

  const { host, root, overlay } = bootstrap({ criarSocket: () => socket })
  desmontar = () => { overlay.destroy(); host.remove() }

  const painel = root.querySelector('.painel') as HTMLElement
  const alvo = document.getElementById('t') as HTMLElement
  return { root, painel, alvo, enviados }
}

/** Simula o clique do usuário num elemento da página (o overlay ouve em `document`, em captura). */
function clicarNaPagina(el: Element): void {
  document.elementFromPoint = () => el
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
}

/** Clique num controle do shadow root — `elementFromPoint` aponta pro host, como no navegador real. */
function clicarNaBarra(host: Element, el: Element): void {
  document.elementFromPoint = () => host
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
}

describe('a barra é fixa e ocupa a altura da janela', () => {
  it('position computado é fixed — a barra não rola com a página nem depende de canto', () => {
    const { painel } = montar()
    expect(getComputedStyle(painel).position).toBe('fixed')
  })

  it('ancorada nas duas bordas verticais: a altura efetiva é a altura da janela', () => {
    const { painel } = montar()
    const cs = getComputedStyle(painel)

    // happy-dom não faz layout (getBoundingClientRect é zero pra tudo), então
    // a altura vem das ÂNCORAS: um elemento `fixed` com top e bottom fixados
    // em 0 ocupa, por definição do CSS, o bloco contido inteiro — o viewport.
    // A altura medida em pixel de verdade é asserida no teste de Chrome real.
    expect(cs.top).toBe('0px')
    expect(cs.bottom).toBe('0px')

    const alturaEfetiva = window.innerHeight - parseFloat(cs.top) - parseFloat(cs.bottom)
    expect(alturaEfetiva).toBe(window.innerHeight)
  })

  it('ancorada à direita e larga o bastante pra ser confortável (não é mais um HUD de canto)', () => {
    const { painel } = montar()
    const cs = getComputedStyle(painel)
    expect(cs.right).toBe('0px')
    expect(parseFloat(cs.width)).toBeGreaterThanOrEqual(320)
  })

  it('a barra não empurra nem enfeita a página: nada de estilo inline em <body>/<html>', () => {
    // O par real deste teste (largura do body e posição de um elemento de
    // referência idênticas com e sem a barra) roda em Chrome, onde há layout
    // de verdade. Aqui garantimos a CAUSA: o overlay não escreve nada no
    // documento da página — o único nó que ele adiciona é o host do shadow
    // root, e ele é `position: relative` de área zero.
    montar()
    expect(document.body.getAttribute('style')).toBeNull()
    expect(document.documentElement.getAttribute('style')).toBeNull()
  })
})

describe('cabeçalho fixo + corpo rolável', () => {
  it('o corpo rola por conta própria e o cabeçalho fica FORA dele', () => {
    const { painel, root } = montar()
    const cabecalho = root.querySelector('.zk-cabecalho') as HTMLElement
    const corpo = root.querySelector('.zk-conteudo') as HTMLElement

    expect(getComputedStyle(corpo).overflowY).toBe('auto')
    // o cabeçalho é IRMÃO do corpo (não descendente): rolar o corpo nunca o
    // tira da vista, por construção, não por sorte de altura.
    expect(cabecalho.parentElement).toBe(painel)
    expect(corpo.contains(cabecalho)).toBe(false)
  })

  it('com todos os grupos abertos, o cabeçalho continua no topo mostrando o elemento selecionado', () => {
    const { root, alvo } = montar()
    clicarNaPagina(alvo)

    for (const g of root.querySelectorAll('details')) (g as HTMLDetailsElement).open = true

    const cabecalho = root.querySelector('.zk-cabecalho') as HTMLElement
    const corpo = root.querySelector('.zk-conteudo') as HTMLElement
    // os grupos abertos moram no CORPO (o que rola), nunca no cabeçalho
    expect(corpo.querySelectorAll('details').length).toBeGreaterThan(0)
    expect(cabecalho.querySelectorAll('details').length).toBe(0)
    expect(cabecalho.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#t')
  })
})

describe('recolher e reabrir', () => {
  it('recolhe a barra pra uma aba estreita e volta ao clicar de novo', () => {
    const { root, painel } = montar()
    const host = painel.getRootNode() as ShadowRoot
    const botao = root.getElementById('zk-recolher')!

    const larguraAberta = parseFloat(getComputedStyle(painel).width)

    clicarNaBarra(host.host, botao)
    expect(painel.classList.contains(CLASSE_RECOLHIDA)).toBe(true)
    const larguraRecolhida = parseFloat(getComputedStyle(painel).width)
    expect(larguraRecolhida).toBeLessThan(larguraAberta)
    expect(getComputedStyle(root.querySelector('.zk-conteudo') as HTMLElement).display).toBe('none')

    clicarNaBarra(host.host, root.getElementById('zk-recolher')!)
    expect(painel.classList.contains(CLASSE_RECOLHIDA)).toBe(false)
    expect(parseFloat(getComputedStyle(painel).width)).toBe(larguraAberta)
  })

  it('recolher e reabrir NÃO perde a seleção atual — o mesmo elemento continua editável', () => {
    const { root, painel, alvo, enviados } = montar()
    const host = painel.getRootNode() as ShadowRoot
    clicarNaPagina(alvo)
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#t')

    clicarNaBarra(host.host, root.getElementById('zk-recolher')!)
    clicarNaBarra(host.host, root.getElementById('zk-recolher')!)

    // o cabeçalho ainda mostra o mesmo elemento...
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#t')
    // ...e o stepper continua gravando NELE, sem precisar reselecionar.
    clicarNaBarra(host.host, root.getElementById('mais')!)
    expect(enviados.at(-1)).toMatchObject({ type: 'patch', req: { prop: 'font-size', selector: '#t', zkId: 1 } })
  })
})
