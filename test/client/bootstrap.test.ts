// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { bootstrap, criarSocketComFila, type Bootstrap, type SocketBruto, type WebSocketLike } from '../../src/client/bootstrap.js'
import type { StampedRule } from '../../src/server/stamp.js'

/**
 * Socket falso: objeto real com `send` espionado, NÃO um mock da classe
 * global WebSocket. `receberDoServidor` simula uma mensagem chegando pela
 * rede, entregando ao callback que bootstrap.ts registrou via onMessage.
 * `fecharConexao` simula o socket caindo (close ou error) sem precisar de um
 * WebSocket real.
 */
function criarSocketFalso(): {
  socket: WebSocketLike
  receberDoServidor: (msg: unknown) => void
  fecharConexao: () => void
} {
  let ouvinte: ((dado: string) => void) | null = null
  let ouvinteDeClose: (() => void) | null = null
  const socket: WebSocketLike = {
    send: vi.fn(),
    onMessage: cb => { ouvinte = cb },
    onClose: cb => { ouvinteDeClose = cb },
  }
  return {
    socket,
    receberDoServidor: msg => ouvinte?.(JSON.stringify(msg)),
    fecharConexao: () => ouvinteDeClose?.(),
  }
}

/**
 * Socket bruto falso: implementa `SocketBruto` (o recorte de WebSocket que
 * `criarSocketComFila` consome) com `readyState` controlável à mão, sem
 * abrir conexão de rede nenhuma. Começa em CONNECTING (0), como um
 * `WebSocket` real recém-criado.
 */
function criarSocketBrutoFalso(): {
  bruto: SocketBruto
  abrir: () => void
  fechar: () => void
} {
  let readyState = 0 // CONNECTING
  const ouvintesDeOpen: Array<() => void> = []
  const ouvintesDeClose: Array<() => void> = []
  const bruto: SocketBruto = {
    get readyState() {
      return readyState
    },
    send: vi.fn(),
    addEventListener: ((tipo: 'open' | 'message' | 'close' | 'error', ouvinte: (() => void) | ((ev: MessageEvent) => void)): void => {
      if (tipo === 'open') ouvintesDeOpen.push(ouvinte as () => void)
      if (tipo === 'close' || tipo === 'error') ouvintesDeClose.push(ouvinte as () => void)
      // 'message' não é exercitado por estes testes — a fila de envio não
      // depende dele.
    }) as SocketBruto['addEventListener'],
  }
  return {
    bruto,
    abrir: () => {
      readyState = WS_ABERTO_TESTE
      for (const ouvinte of ouvintesDeOpen) ouvinte()
    },
    fechar: () => {
      readyState = WS_FECHADO_TESTE
      for (const ouvinte of ouvintesDeClose) ouvinte()
    },
  }
}
const WS_ABERTO_TESTE = 1
const WS_FECHADO_TESTE = 3

const definirGlobaisZk = (rules: StampedRule[], sha: string): void => {
  const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string }
  w.__ZK_RULES = rules
  w.__ZK_SHA = sha
}

/** Forma do envelope de patch que overlay.ts monta antes de mandar pro socket. */
interface PatchEnviado {
  type: 'patch'
  sha: string
  confirmMultiple?: boolean
  onlyThis?: boolean
  req: { selector: string; prop: string; value: string; media: string | null; targetSelector: string; zkId: number }
}

/**
 * Lê e faz parse da N-ésima mensagem que o overlay mandou pro socket falso.
 * `mock.calls[indice]` pode ser `undefined` sob `noUncheckedIndexedAccess` —
 * checagem real (não `!`) porque um índice fora do range é um erro de teste
 * genuíno, não um caso que devêssemos silenciar.
 */
function mensagemEnviada(socket: WebSocketLike, indice: number): PatchEnviado {
  const chamada = (socket.send as ReturnType<typeof vi.fn>).mock.calls[indice]
  if (!chamada) throw new Error(`o socket falso não recebeu uma chamada de índice ${indice}`)
  const [corpo] = chamada
  if (typeof corpo !== 'string') throw new Error('corpo enviado pro socket não é string')
  // Cast nomeado: essa é a forma exata que overlay.ts monta antes de chamar
  // `enviar` (não é dado de rede não confiável — aquele já é validado do
  // lado do servidor, em serve.ts/ehPatch); aqui é só teste lendo de volta o
  // que o próprio código sob teste produziu.
  return JSON.parse(corpo) as PatchEnviado
}

/** Dispara um clique real (bubbles+composed) no elemento indicado. */
const clicarEm = (el: Element, coords: { clientX: number; clientY: number } = { clientX: 0, clientY: 0 }): void => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, ...coords }))
}

/** Dispara um duplo-clique real no elemento indicado. */
const darDuploCliqueEm = (el: Element, coords: { clientX: number; clientY: number } = { clientX: 0, clientY: 0 }): void => {
  el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, ...coords }))
}

/**
 * Dispara um `keydown` no `document` (onde o overlay escuta), com `target`
 * verdadeiro apontando pro elemento informado — `estaDigitando` decide pelo
 * `e.target`, não pelo nó em que o listener está registrado, então o teste
 * precisa despachar A PARTIR do elemento (bubbles:true) para o `target` real
 * ser esse elemento, e não `document`.
 */
const teclar = (
  key: string,
  opts: { shiftKey?: boolean; altKey?: boolean; alvo?: EventTarget } = {},
): KeyboardEvent => {
  const ev = new KeyboardEvent('keydown', {
    key, shiftKey: !!opts.shiftKey, altKey: !!opts.altKey, bubbles: true, cancelable: true,
  })
  ;(opts.alvo ?? document.body).dispatchEvent(ev)
  return ev
}

// Cada teste monta sua própria instância em `document`; sem desmontar entre
// testes, os listeners de 'click'/'mousemove' de instâncias anteriores
// continuam ativos e um deles chamando e.stopPropagation() (no ramo "clique
// na página") aborta a propagação ANTES do teste atual alcançar o botão real
// — é o mesmo `document` global reutilizado por toda a suíte.
const montadas: Bootstrap[] = []
const montar = (deps: Parameters<typeof bootstrap>[0]): Bootstrap => {
  const b = bootstrap(deps)
  montadas.push(b)
  return b
}

beforeEach(() => {
  document.body.innerHTML = ''
  definirGlobaisZk([], 'sha-inicial')
})

afterEach(() => {
  for (const b of montadas.splice(0)) {
    b.overlay.destroy()
    b.host.remove()
  }
})

describe('montagem', () => {
  it('cria um host no body com shadow root, e o painel existe dentro dele', () => {
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    expect(document.body.contains(host)).toBe(true)
    expect(host.shadowRoot).toBe(root)
    expect(root.querySelector('.painel')).not.toBeNull()
  })
})

describe('defeito (1) — painel não fica atrás da página (z-index / contexto de empilhamento)', () => {
  // Prova isolada do bug reportado por CDP: clicar nas coordenadas do botão
  // #mais atingia `.container` da PÁGINA, porque `.painel` tinha z-index:auto
  // e por isso participava do empilhamento normal — a página podia pintar
  // por cima dele. Falsificação: remover o z-index do `.painel` (overlay.ts)
  // ou o position/isolation do host (bootstrap.ts) faz este teste falhar.
  it('o painel tem z-index computado maior que zero', () => {
    const { socket } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    const painel = root.querySelector('.painel')
    expect(painel).not.toBeNull()
    const z = getComputedStyle(painel as Element).zIndex
    expect(z).not.toBe('auto')
    expect(Number(z)).toBeGreaterThan(0)
  })

  it('o host forma seu próprio contexto de empilhamento acima da página (isolation + position + z-index)', () => {
    const { socket } = criarSocketFalso()
    const { host } = montar({ criarSocket: () => socket })

    const cs = getComputedStyle(host)
    expect(cs.isolation).toBe('isolate')
    expect(cs.position).not.toBe('static')
    expect(cs.zIndex).not.toBe('auto')
    expect(Number(cs.zIndex)).toBeGreaterThan(0)
  })
})

describe('seleção e round-trip de clique', () => {
  it('clicar num elemento carimbado seleciona, e o botão A+ envia um patch de font-size bem formado', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const alvo = document.getElementById('t')!
    const { socket, } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    // 1. clique no elemento da página seleciona
    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    const botaoMais = root.getElementById('mais')
    expect(botaoMais).not.toBeNull()

    // 2. clique no botão A+ do painel — em navegador real, elementFromPoint
    // nesse ponto retargeta pro HOST (é isso que o defeito (a) corrige)
    document.elementFromPoint = () => host
    clicarEm(botaoMais!)

    expect(socket.send).toHaveBeenCalledTimes(1)
    const enviado = mensagemEnviada(socket, 0)
    expect(enviado).toMatchObject({
      type: 'patch',
      sha: 'sha-inicial',
      req: { prop: 'font-size', targetSelector: '#t', selector: '#t', media: null },
    })
    expect(enviado.req.value).toMatch(/^\d+px$/)
  })
})

describe('C4 — o passo escala a NOTAÇÃO do autor, não o computado (clamp deixa de ser achatado)', () => {
  it('font-size clamp(): A+ escala os TRÊS argumentos preservando unidade, não vira px fixo', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'   // computado controlado: A+ (+2) dá fator (100+2)/100 = 1.02

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    expect(socket.send).toHaveBeenCalledTimes(1)
    const enviado = mensagemEnviada(socket, 0)
    expect(enviado.req.value).toBe('clamp(2.652rem, 7.14vw, 5.508rem)')
  })

  it('A- reduz pela mesma lógica (fator < 1), continua clamp válido', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('menos')!)

    const enviado = mensagemEnviada(socket, 0)
    expect(enviado.req.value).toBe('clamp(2.548rem, 6.86vw, 5.292rem)')
  })

  it('valor simples em rem continua em rem (não vira px)', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="titulo-simples">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.titulo-simples')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.titulo-simples', media: null, props: ['font-size'], values: { 'font-size': '2rem' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    const enviado = mensagemEnviada(socket, 0)
    expect(enviado.req.value).toBe('2.04rem')
  })

  it('valor simples em px continua em px (comportamento de sempre, preservado)', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="titulo-px">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.titulo-px')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.titulo-px', media: null, props: ['font-size'], values: { 'font-size': '24px' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    const enviado = mensagemEnviada(socket, 0)
    expect(enviado.req.value).toBe('24.48px')
  })

  it('var(--x): o painel avisa que não é ajustável e NENHUM botão de passo é renderizado (nenhum patch pode sair)', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="titulo-var">Título</h1>`
    const alvo = document.querySelector('.titulo-var')!

    definirGlobaisZk(
      [{ selector: '.titulo-var', media: null, props: ['font-size'], values: { 'font-size': 'var(--lava-size)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    expect(root.getElementById('mais')).toBeNull()
    expect(root.getElementById('menos')).toBeNull()
    expect(root.querySelector('.painel')?.textContent).toContain('ajuste pelo código ou peça pra IA')
    expect(socket.send).not.toHaveBeenCalled()
  })

  it('calc(1rem + 2px): mesmo aviso, mesma ausência de botões', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="titulo-calc">Título</h1>`
    const alvo = document.querySelector('.titulo-calc')!

    definirGlobaisZk(
      [{ selector: '.titulo-calc', media: null, props: ['font-size'], values: { 'font-size': 'calc(1rem + 2px)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    expect(root.getElementById('mais')).toBeNull()
    expect(socket.send).not.toHaveBeenCalled()
  })
})

describe('defeito (a) — clique no painel não é tratado como clique na página', () => {
  // Esta é a prova isolada do defeito: se a guarda voltar a ser
  // `root.contains(sob)`, o clique no botão nunca chega ao próprio listener
  // do botão (o listener de `document` em fase de captura chama
  // e.stopPropagation() antes) e `send` nunca é chamado.
  it('o clique no botão A+ chega ao listener do botão (send é chamado)', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    expect(socket.send).toHaveBeenCalledTimes(1)
  })
})

describe('defeito (b) — sha é atualizado a cada ok', () => {
  it('o próximo patch enviado carrega o sha novo devolvido pelo `ok`, não o inicial', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const alvo = document.getElementById('t')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    expect(socket.send).toHaveBeenCalledTimes(1)
    const primeiro = mensagemEnviada(socket, 0)
    expect(primeiro.sha).toBe('sha-inicial')

    // servidor confirma e devolve sha novo
    receberDoServidor({ type: 'ok', sha: 'sha-novo', level: 1, targets: 1 })

    // segunda edição — precisa carregar o sha NOVO
    clicarEm(root.getElementById('mais')!)
    expect(socket.send).toHaveBeenCalledTimes(2)
    const segundo = mensagemEnviada(socket, 1)
    expect(segundo.sha).toBe('sha-novo')
  })
})

describe('C9, defeito 1 — o ajuste ACUMULA em vez de congelar', () => {
  // A PROVA do defeito: em Chrome real, apertar ArrowUp seis vezes seguidas
  // no `.hero h1` produzia 88.4px na primeira, depois VOLTAVA pra 88.352px
  // e congelava ali — porque `govAtual`/`__ZK_RULES` nunca eram atualizados
  // depois de um `ok`, e o próximo passo recalculava sempre a partir do
  // valor declarado do CARREGAMENTO da página, não do que tinha acabado de
  // ser escrito. Reverter o bloco `if (msg.rule)` em overlay.ts faz este
  // teste falhar mostrando valores repetidos/decrescentes (falsificado
  // manualmente — ver o relatório).
  it('cinco cliques seguidos em A+ produzem cinco valores CRESCENTES e DISTINTOS', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': '24px' } }],
      'sha-inicial',
    )
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    const valoresEnviados: string[] = []
    for (let i = 0; i < 5; i++) {
      document.elementFromPoint = () => host
      clicarEm(root.getElementById('mais')!)
      const enviado = mensagemEnviada(socket, i)
      valoresEnviados.push(enviado.req.value)

      // simula o servidor gravando com sucesso e ecoando a regra escrita —
      // exatamente o que serve.ts real faz depois de escrever no disco
      receberDoServidor({
        type: 'ok', sha: `sha-${i}`, level: 1, targets: 1,
        rule: { selector: '.hero-title', media: null, value: enviado.req.value },
      })
    }

    expect(new Set(valoresEnviados).size).toBe(5)   // cinco DISTINTOS
    const numeros = valoresEnviados.map(v => parseFloat(v))
    for (let i = 1; i < numeros.length; i++) {
      expect(numeros[i], `passo ${i} não é maior que o anterior: ${valoresEnviados.join(', ')}`)
        .toBeGreaterThan(numeros[i - 1]!)
    }
    // declarado em px puro, computado sempre em sincronia (o feedback visual
    // aplica o valor escrito a cada 'ok') — a acumulação é exata: +2px por
    // passo, o PASSO_BASE definido em keyboard.ts.
    expect(valoresEnviados).toEqual(['24.48px', '26.48px', '28.48px', '30.48px', '32.48px'])
  })

  it('acumulação também pelo TECLADO (ArrowUp), não só pelo botão A+', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': '24px' } }],
      'sha-inicial',
    )
    const { socket, receberDoServidor } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    const valores: string[] = []
    for (let i = 0; i < 3; i++) {
      teclar('ArrowUp')
      const enviado = mensagemEnviada(socket, i)
      valores.push(enviado.req.value)
      receberDoServidor({
        type: 'ok', sha: `sha-${i}`, level: 1, targets: 1,
        rule: { selector: '.hero-title', media: null, value: enviado.req.value },
      })
    }

    expect(valores).toEqual(['24.48px', '26.48px', '28.48px'])
  })

  it('"só este" (nível 5): depois de criar a classe modificadora, o passo seguinte ajusta ELA — não a regra base —, e o OUTRO elemento continua intacto', () => {
    document.body.innerHTML = `
      <div data-zk-id="1" class="card">a</div>
      <div data-zk-id="2" class="card">b</div>`
    const [c1, c2] = document.querySelectorAll<HTMLElement>('.card')
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => c1!
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    receberDoServidor({ type: 'confirm', targets: 2, selector: '.card', level: 2 })
    clicarEm(root.getElementById('so-este')!)

    expect(socket.send).toHaveBeenCalledTimes(2)
    const soEsteEnviado = mensagemEnviada(socket, 1)
    expect(soEsteEnviado.onlyThis).toBe(true)

    // servidor grava "só este": nasce a classe modificadora `.card--zk1`
    receberDoServidor({
      type: 'ok', sha: 'sha-novo', level: 5, targets: 1,
      rule: { selector: '.card--zk1', media: null, value: soEsteEnviado.req.value },
    })

    // o passo SEGUINTE precisa mirar a classe MODIFICADORA — nunca mais
    // voltar a mexer em '.card' (que ainda atinge os dois elementos)
    clicarEm(root.getElementById('mais')!)
    expect(socket.send).toHaveBeenCalledTimes(3)
    const terceiroEnviado = mensagemEnviada(socket, 2)
    expect(terceiroEnviado.req.selector).toBe('.card--zk1')
    expect(terceiroEnviado.req.targetSelector).toBe('.card--zk1')
    expect(terceiroEnviado.onlyThis).toBeUndefined()   // não é mais um "só este": já resolve direto na modificadora

    // o OUTRO .card nunca recebeu feedback visual nenhum em nenhum dos passos
    expect(c2!.style.fontSize).toBe('')
  })
})

describe('defeito (c) — confirm mostra diálogo e não grava sozinho', () => {
  it('exibe a contagem de elementos atingidos e não reenvia nada até o usuário decidir', () => {
    document.body.innerHTML = `<div data-zk-id="1" class="card">a</div>`
    const alvo = document.querySelector('.card')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    expect(socket.send).toHaveBeenCalledTimes(1)

    // servidor pede confirmação — regra .card atinge 8 elementos no acervo real
    receberDoServidor({ type: 'confirm', targets: 8, selector: '.card', level: 2 })

    expect(root.querySelector('.painel')?.textContent).toContain('8')
    expect(root.querySelector('.painel')?.textContent).toContain('elementos')
    // nada foi reenviado só por receber o confirm — sem default silencioso
    expect(socket.send).toHaveBeenCalledTimes(1)

    const botaoMudarTodos = root.getElementById('mudar-todos')
    expect(botaoMudarTodos).not.toBeNull()

    clicarEm(botaoMudarTodos!)

    expect(socket.send).toHaveBeenCalledTimes(2)
    const primeiro = mensagemEnviada(socket, 0)
    const reenviado = mensagemEnviada(socket, 1)
    // é o MESMO patch, só com confirmMultiple:true a mais
    expect(reenviado.req).toEqual(primeiro.req)
    expect(reenviado.confirmMultiple).toBe(true)
  })

  it('cancelar descarta o confirm e não reenvia nada', () => {
    document.body.innerHTML = `<div data-zk-id="1" class="card">a</div>`
    const alvo = document.querySelector('.card')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    expect(socket.send).toHaveBeenCalledTimes(1)

    receberDoServidor({ type: 'confirm', targets: 8, selector: '.card', level: 2 })
    clicarEm(root.getElementById('cancelar')!)

    expect(socket.send).toHaveBeenCalledTimes(1)   // nenhum reenvio
    // volta a mostrar a seleção normal (com os botões A-/A+)
    expect(root.getElementById('mais')).not.toBeNull()
  })

  it('"só este" reenvia o MESMO patch com onlyThis:true (terceiro caminho, distinto de mudar todos)', () => {
    document.body.innerHTML = `<div data-zk-id="1" class="card">a</div>`
    const alvo = document.querySelector('.card')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    receberDoServidor({ type: 'confirm', targets: 8, selector: '.card', level: 2 })
    const botaoSoEste = root.getElementById('so-este')
    expect(botaoSoEste).not.toBeNull()

    clicarEm(botaoSoEste!)

    expect(socket.send).toHaveBeenCalledTimes(2)
    const primeiro = mensagemEnviada(socket, 0)
    const reenviado = mensagemEnviada(socket, 1)
    expect(reenviado.req).toEqual(primeiro.req)
    expect(reenviado.onlyThis).toBe(true)
    expect(reenviado.confirmMultiple).toBeUndefined()
  })

  // Cada tecla num teste PRÓPRIO (não os três num só) — `montar()` liga
  // listeners em `document` que só somem no `afterEach` global; três
  // instâncias vivas ao mesmo tempo dentro do MESMO teste reagiriam ao
  // clique/tecla umas das outras (múltiplos listeners no mesmo document,
  // mesma fase — stopPropagation não impede os outros de rodar).
  it('teclado: "1" com o diálogo pendente manda mudar todos', () => {
    document.body.innerHTML = `<div data-zk-id="1" class="card">a</div>`
    const alvo = document.querySelector('.card')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    receberDoServidor({ type: 'confirm', targets: 8, selector: '.card', level: 2 })

    teclar('1')

    expect(socket.send).toHaveBeenCalledTimes(2)
    expect(mensagemEnviada(socket, 1).confirmMultiple).toBe(true)
  })

  it('teclado: "2" com o diálogo pendente manda só este', () => {
    document.body.innerHTML = `<div data-zk-id="1" class="card">a</div>`
    const alvo = document.querySelector('.card')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    receberDoServidor({ type: 'confirm', targets: 8, selector: '.card', level: 2 })

    teclar('2')

    expect(socket.send).toHaveBeenCalledTimes(2)
    expect(mensagemEnviada(socket, 1).onlyThis).toBe(true)
  })

  it('teclado: Esc com o diálogo pendente cancela, sem reenviar nada', () => {
    document.body.innerHTML = `<div data-zk-id="1" class="card">a</div>`
    const alvo = document.querySelector('.card')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    receberDoServidor({ type: 'confirm', targets: 8, selector: '.card', level: 2 })

    teclar('Escape')

    expect(socket.send).toHaveBeenCalledTimes(1)   // nenhum reenvio
    expect(root.getElementById('mais')).not.toBeNull()   // voltou à seleção normal
  })
})

describe('defeito (a) — destaques dos elementos afetados pelo diálogo de N elementos', () => {
  /** Posiciona um elemento dentro da viewport, num retângulo previsível pro teste. */
  const posicionar = (el: HTMLElement, top: number): void => {
    el.getBoundingClientRect = () => ({
      left: 0, top, right: 200, bottom: top + 40, width: 200, height: 40,
    }) as DOMRect
  }

  it('confirm com 4 alvos marca os 4 no Shadow DOM — o selecionado diferente dos outros 3; cancelar remove tudo; NENHUM atributo muda no DOM da página', () => {
    document.body.innerHTML = `
      <h2 data-zk-id="1" class="section-title">Um</h2>
      <h2 data-zk-id="2" class="section-title">Dois</h2>
      <h2 data-zk-id="3" class="section-title">Três</h2>
      <h2 data-zk-id="4" class="section-title">Quatro</h2>`
    const [e1, e2, e3, e4] = document.querySelectorAll<HTMLElement>('.section-title')
    ;[e1!, e2!, e3!, e4!].forEach((el, i) => posicionar(el, i * 60))

    const outerHtmlAntes = e2!.outerHTML   // um dos OUTROS (não o selecionado)

    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => e1!
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    receberDoServidor({ type: 'confirm', targets: 4, selector: '.section-title', level: 2 })

    const destaques = [...root.querySelectorAll('.destaque')]
    expect(destaques).toHaveLength(4)
    expect(root.querySelectorAll('.destaque-selecionado')).toHaveLength(1)   // e1
    expect(root.querySelectorAll('.destaque-outros')).toHaveLength(3)        // e2, e3, e4

    // pointer-events:none — os destaques nunca podem interceptar clique
    for (const d of destaques) {
      expect(getComputedStyle(d as Element).pointerEvents).toBe('none')
    }

    // nenhum atributo/classe foi tocado no elemento da página — a marcação
    // vive INTEIRAMENTE no Shadow DOM, nunca setAttribute/classList no autor
    expect(e2!.outerHTML).toBe(outerHtmlAntes)
    expect(e1!.outerHTML).not.toContain('destaque')

    clicarEm(root.getElementById('cancelar')!)
    expect(root.querySelectorAll('.destaque')).toHaveLength(0)
    expect(e2!.outerHTML).toBe(outerHtmlAntes)
  })

  it('trocar de seleção (clicar noutro elemento) também limpa os destaques pendentes', () => {
    document.body.innerHTML = `
      <h2 data-zk-id="1" class="section-title">Um</h2>
      <h2 data-zk-id="2" class="section-title">Dois</h2>
      <div data-zk-id="3" id="outro">Outro</div>`
    const [e1, e2] = document.querySelectorAll<HTMLElement>('.section-title')
    ;[e1!, e2!].forEach((el, i) => posicionar(el, i * 60))
    const outro = document.getElementById('outro')!

    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => e1!
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)
    receberDoServidor({ type: 'confirm', targets: 2, selector: '.section-title', level: 2 })
    expect(root.querySelectorAll('.destaque')).toHaveLength(2)

    document.elementFromPoint = () => outro
    clicarEm(document.body)

    expect(root.querySelectorAll('.destaque')).toHaveLength(0)
  })
})

describe('defeito (d) — feedback visual, erro e avisoGit aparecem na tela', () => {
  it('ao receber ok, aplica o valor no elemento (removível, via style inline) e mostra confirmação', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const alvo = document.getElementById('t')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    receberDoServidor({ type: 'ok', sha: 'sha-novo', level: 1, targets: 1 })

    expect(alvo.style.fontSize).not.toBe('')
    expect(root.querySelector('.painel')?.textContent).toContain('salvo')

    // é removível: não é atributo/classe do autor, é só style inline. Ao
    // remover a única propriedade inline, happy-dom (como browsers reais
    // costumam fazer também) pode até apagar o atributo `style` inteiro —
    // por isso o `?? ''`: null (atributo sumiu) é tão "removido" quanto uma
    // string vazia, e ambos satisfazem "não sobrou font-size".
    alvo.style.removeProperty('font-size')
    expect(alvo.getAttribute('style') ?? '').not.toContain('font-size')
  })

  it('ao receber ok com múltiplos alvos, aplica o valor em TODOS os elementos atingidos (e se tiver mais de um?)', () => {
    document.body.innerHTML = `
      <div data-zk-id="1" class="card">a</div>
      <div data-zk-id="2" class="card">b</div>`
    // querySelectorAll<HTMLElement> — não um cast, é o parâmetro genérico
    // padrão da própria API DOM — para poder ler `.style` nos elementos.
    const [c1, c2] = document.querySelectorAll<HTMLElement>('.card')
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => c1!
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    receberDoServidor({ type: 'confirm', targets: 2, selector: '.card', level: 2 })
    clicarEm(root.getElementById('mudar-todos')!)
    receberDoServidor({ type: 'ok', sha: 'sha-novo', level: 2, targets: 2 })

    expect(c1!.style.fontSize).not.toBe('')
    expect(c2!.style.fontSize).not.toBe('')
    expect(c1!.style.fontSize).toBe(c2!.style.fontSize)
  })

  it('ao receber avisoGit, mostra o aviso no painel', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const alvo = document.getElementById('t')!
    const { socket, receberDoServidor } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host
    clicarEm(root.getElementById('mais')!)

    receberDoServidor({
      type: 'ok', sha: 'sha-novo', level: 1, targets: 1,
      avisoGit: 'edição salva, mas o commit do git falhou: not a git repository',
    })

    expect(root.querySelector('.painel')?.textContent).toContain('commit do git falhou')
  })

  it('ao receber error, mostra a mensagem no painel', () => {
    const { socket, receberDoServidor } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    receberDoServidor({ type: 'error', message: '!important é proibido pela política de gravação' })

    expect(root.querySelector('.painel')?.textContent).toContain('proibido pela política de gravação')
  })

  it('ao receber conflict, avisa que o arquivo mudou e a página precisa recarregar', () => {
    const { socket, receberDoServidor } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    receberDoServidor({ type: 'conflict' })

    const texto = root.querySelector('.painel')?.textContent ?? ''
    expect(texto.toLowerCase()).toContain('recarregue')
  })
})

describe('achado 1 — conexão perdida não fica silenciosa', () => {
  it('quando o socket fecha (ou nunca abre), o painel mostra o aviso de conexão perdida', () => {
    const { socket, fecharConexao } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    fecharConexao()

    const texto = root.querySelector('.painel')?.textContent ?? ''
    expect(texto.toLowerCase()).toContain('conexão perdida')
  })

  it('tentar enviar com o socket fechado não estoura pra fora, e mostra o mesmo aviso', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    // socket "fechado": send lança, como um WebSocket real lançaria ao
    // tentar mandar depois do readyState virar CLOSED.
    ;(socket.send as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('WebSocket is already in CLOSING or CLOSED state')
    })
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    document.elementFromPoint = () => host

    expect(() => clicarEm(root.getElementById('mais')!)).not.toThrow()

    const texto = root.querySelector('.painel')?.textContent ?? ''
    expect(texto.toLowerCase()).toContain('conexão perdida')
  })
})

describe('teclado — ArrowUp/ArrowDown ajustam o valor selecionado', () => {
  it('ArrowUp com elemento selecionado envia o MESMO patch que o botão A+ enviaria', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)

    const ev = teclar('ArrowUp')
    expect(socket.send).toHaveBeenCalledTimes(1)
    const enviado = mensagemEnviada(socket, 0)
    expect(enviado.req.value).toBe('clamp(2.652rem, 7.14vw, 5.508rem)')
    // agiu: capturou o evento — não pode deixar a página rolar por engano
    expect(ev.defaultPrevented).toBe(true)
  })

  it('ArrowDown reduz (fator < 1) pela mesma lógica', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    teclar('ArrowDown')

    expect(socket.send).toHaveBeenCalledTimes(1)
    expect(mensagemEnviada(socket, 0).req.value).toBe('clamp(2.548rem, 6.86vw, 5.292rem)')
  })

  it('Shift + seta dá passo GRANDE — 10x o passo normal', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    teclar('ArrowUp', { shiftKey: true })

    expect(mensagemEnviada(socket, 0).req.value).toBe('clamp(3.12rem, 8.4vw, 6.48rem)')
  })

  it('Shift + ArrowDown também multiplica o passo, na direção contrária', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    teclar('ArrowDown', { shiftKey: true })

    expect(mensagemEnviada(socket, 0).req.value).toBe('clamp(2.08rem, 5.6vw, 4.32rem)')
  })

  it('Alt + seta dá passo FINO — 1/10 do passo normal', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    teclar('ArrowUp', { altKey: true })

    expect(mensagemEnviada(socket, 0).req.value).toBe('clamp(2.605rem, 7.014vw, 5.411rem)')
  })

  it('seta SEM seleção não envia nada e não chama preventDefault (a página tem que rolar normalmente)', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="t">Título</h1>`
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    // nenhum clique aconteceu — não há seleção
    const ev = teclar('ArrowUp')

    expect(socket.send).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(false)
  })

  it('seta enquanto o elemento selecionado está em edição de texto (contenteditable ativo) não envia nada', () => {
    document.body.innerHTML = `<p data-zk-id="1" id="t">um texto qualquer</p>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    // seleciona normalmente...
    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    // ...depois entra em edição de texto (duplo-clique liga contenteditable no MESMO elemento)
    darDuploCliqueEm(document.body)

    expect(alvo.getAttribute('contenteditable')).toBe('true')

    // a tecla chega com o alvo REAL sendo o próprio elemento em edição —
    // exatamente o cenário que `estaDigitando` existe para reconhecer
    const ev = teclar('ArrowUp', { alvo })

    expect(socket.send).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(false)

    alvo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

  it('Escape limpa a seleção — depois dele, a mesma seta não envia mais nada', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" class="hero-title">Título</h1>`
    const alvo = document.querySelector<HTMLElement>('.hero-title')!
    alvo.style.fontSize = '100px'

    definirGlobaisZk(
      [{ selector: '.hero-title', media: null, props: ['font-size'], values: { 'font-size': 'clamp(2.6rem, 7vw, 5.4rem)' } }],
      'sha-inicial',
    )
    const { socket } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    clicarEm(document.body)
    expect(root.querySelector('.painel')?.textContent).toContain('.hero-title')

    const evEsc = teclar('Escape')
    expect(evEsc.defaultPrevented).toBe(true)
    expect(root.querySelector('.painel')?.textContent).toContain('clique num elemento')

    const evSeta = teclar('ArrowUp')
    expect(socket.send).not.toHaveBeenCalled()
    expect(evSeta.defaultPrevented).toBe(false)
  })

  it('Escape sem seleção nenhuma não faz nada (não estoura, não previne)', () => {
    document.body.innerHTML = ``
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    const ev = teclar('Escape')
    expect(ev.defaultPrevented).toBe(false)
    expect(socket.send).not.toHaveBeenCalled()
  })
})

describe('duplo-clique — edição de texto no lugar', () => {
  it('duplo-clique num <p> carimbado entra em edição, e Enter grava um patch de texto', () => {
    document.body.innerHTML = `<p data-zk-id="1" id="t">texto original</p>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    darDuploCliqueEm(document.body)

    expect(alvo.getAttribute('contenteditable')).toBe('true')

    alvo.textContent = 'texto editado'
    alvo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(alvo.hasAttribute('contenteditable')).toBe(false)
    expect(socket.send).toHaveBeenCalledTimes(1)
    const enviado = mensagemEnviada(socket, 0) as unknown as { req: { kind: string; zkId: number; texto: string } }
    expect(enviado.req).toEqual({ kind: 'text', zkId: 1, texto: 'texto editado' })
  })

  // C9 (defeito 2): <b> é formatação INLINE permitida agora (é assim que o
  // itálico/negrito dos títulos da landing é feito) — a recusa continua
  // existindo, só que pra estrutura de BLOCO (<div>), não pra <b>/<em>/...
  it('duplo-clique num elemento com filho de BLOCO mostra o motivo no painel e NÃO entra em edição', () => {
    document.body.innerHTML = `<p data-zk-id="1" id="t">oi <div data-zk-id="2">bloco</div></p>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    darDuploCliqueEm(document.body)

    expect(alvo.hasAttribute('contenteditable')).toBe(false)
    expect(socket.send).not.toHaveBeenCalled()
    const texto = root.querySelector('.painel')?.textContent ?? ''
    expect(texto).toMatch(/estrutura|filhos/i)
  })

  it('duplo-clique num elemento com <em> (o caso real dos títulos) entra em edição normalmente', () => {
    document.body.innerHTML = `<h2 data-zk-id="1" id="t">Prompt genérico gera <em data-zk-id="2">foto genérica</em>.</h2>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    darDuploCliqueEm(document.body)

    expect(alvo.getAttribute('contenteditable')).toBe('true')
    expect(socket.send).not.toHaveBeenCalled()   // ainda não confirmou nada

    alvo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

  it('duplo-clique não dispara a seleção normal (botões A+/A- não aparecem — o painel mostra o modo de edição)', () => {
    document.body.innerHTML = `<p data-zk-id="1" id="t">texto</p>`
    const alvo = document.getElementById('t')!
    const { socket } = criarSocketFalso()
    const { root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => alvo
    darDuploCliqueEm(document.body)

    expect(root.getElementById('mais')).toBeNull()
    expect(root.getElementById('menos')).toBeNull()

    alvo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

  // e se tiver mais de um <p> na página? — o duplo-clique no do MEIO edita só ele
  it('três <p> irmãos: duplo-clique no do meio edita só ele', () => {
    document.body.innerHTML = `
      <p data-zk-id="1" id="p1">primeiro</p>
      <p data-zk-id="2" id="p2">meio</p>
      <p data-zk-id="3" id="p3">último</p>`
    const meio = document.getElementById('p2')!
    const { socket } = criarSocketFalso()
    montar({ criarSocket: () => socket })

    document.elementFromPoint = () => meio
    darDuploCliqueEm(document.body)

    expect(meio.getAttribute('contenteditable')).toBe('true')
    expect(document.getElementById('p1')!.hasAttribute('contenteditable')).toBe(false)
    expect(document.getElementById('p3')!.hasAttribute('contenteditable')).toBe(false)

    meio.textContent = 'MEIO NOVO'
    meio.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(socket.send).toHaveBeenCalledTimes(1)
    const enviado = mensagemEnviada(socket, 0) as unknown as { req: { kind: string; zkId: number; texto: string } }
    expect(enviado.req).toEqual({ kind: 'text', zkId: 2, texto: 'MEIO NOVO' })
  })
})

describe('breadcrumb pai/filho (M2) — navegação a partir do painel', () => {
  it('clicar no <em> de dentro do título e depois em "pai" seleciona o título — mesma seleção que clicar nele diretamente produziria', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="tit" class="titulo">Olá <em data-zk-id="2" id="em" class="destaque">mundo</em></h1>`
    const em = document.getElementById('em')!
    const tit = document.getElementById('tit')!
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    // 1. seleciona o <em> diretamente (tem classe própria — elementoSignificativo
    // não sobe automaticamente pra h1 aqui, é uma seleção real e intencional).
    document.elementFromPoint = () => em
    clicarEm(document.body)
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#em')

    // 2. clica em "pai" — sem tocar a página, só o painel.
    const botaoPai = root.getElementById('zk-nav-pai') as HTMLButtonElement
    expect(botaoPai.disabled, 'há um ancestral carimbado (h1) — o botão precisa estar habilitado').toBe(false)
    document.elementFromPoint = () => host
    clicarEm(botaoPai)

    // 3. a seleção virou o título — mesmo breadcrumb que clicar nele diretamente produziria.
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#tit')

    // 4. o contorno da página também moveu — reflete a NOVA seleção, não a antiga.
    const contorno = root.querySelector('.contorno') as HTMLElement
    const retTit = tit.getBoundingClientRect()
    expect(contorno.style.display).toBe('block')
    expect(contorno.style.top).toBe(`${retTit.top}px`)
  })

  it('do título, "filho" desce pro <em> — e a partir do <em> (sem filhos carimbados) o botão "filho" fica desabilitado', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="tit" class="titulo">Olá <em data-zk-id="2" id="em" class="destaque">mundo</em></h1>`
    const tit = document.getElementById('tit')!
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => tit
    clicarEm(document.body)
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#tit')

    const botaoFilho = root.getElementById('zk-nav-filho') as HTMLButtonElement
    expect(botaoFilho.disabled).toBe(false)
    document.elementFromPoint = () => host
    clicarEm(botaoFilho)

    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#em')

    // agora no <em>, folha da árvore carimbada — não há pra onde descer.
    const botaoFilhoDoEm = root.getElementById('zk-nav-filho') as HTMLButtonElement
    expect(botaoFilhoDoEm.disabled).toBe(true)
  })

  it('clicar num botão de navegação DESABILITADO não faz nada — sem seleção nova, sem patch, sem erro', () => {
    document.body.innerHTML = `<h1 data-zk-id="1" id="tit" class="titulo">sem filhos carimbados</h1>`
    const tit = document.getElementById('tit')!
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => tit
    clicarEm(document.body)

    const botaoPai = root.getElementById('zk-nav-pai') as HTMLButtonElement
    const botaoFilho = root.getElementById('zk-nav-filho') as HTMLButtonElement
    expect(botaoPai.disabled, 'h1 está direto sob body, sem ancestral carimbado').toBe(true)
    expect(botaoFilho.disabled, 'h1 não tem nenhum descendente carimbado').toBe(true)

    document.elementFromPoint = () => host
    clicarEm(botaoPai)
    clicarEm(botaoFilho)

    // a seleção continua a mesma (título) — nenhuma navegação aconteceu.
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#tit')
    expect(socket.send).not.toHaveBeenCalled()
  })

  it('CASO PLURAL: h1 com múltiplos filhos carimbados — "filho" desce sempre pro mesmo (primeiro em ordem de documento), de forma determinística', () => {
    document.body.innerHTML = `
      <section data-zk-id="1" id="sec" class="secao">
        <em data-zk-id="10" id="e1" class="c1">a</em>
        <em data-zk-id="11" id="e2" class="c2">b</em>
        <em data-zk-id="12" id="e3" class="c3">c</em>
      </section>`
    const sec = document.getElementById('sec')!
    const { socket } = criarSocketFalso()
    const { host, root } = montar({ criarSocket: () => socket })

    document.elementFromPoint = () => sec
    clicarEm(document.body)

    document.elementFromPoint = () => host
    clicarEm(root.getElementById('zk-nav-filho')!)
    expect(root.querySelector('.zk-breadcrumb-sel')?.textContent).toBe('#e1')
  })
})

describe('correção da corrida — enviar antes do socket abrir não estoura em "conexão perdida" falsa', () => {
  it('mensagens mandadas ANTES do socket abrir chegam ao bruto, em ordem, depois que ele abre', () => {
    const { bruto, abrir } = criarSocketBrutoFalso()
    const socket = criarSocketComFila(bruto)

    // Socket ainda em CONNECTING: mandar aqui não pode estourar nem chegar
    // direto no `send` bruto — tem que ficar na fila.
    socket.send('primeira')
    socket.send('segunda')
    expect(bruto.send).not.toHaveBeenCalled()

    abrir()

    expect(bruto.send).toHaveBeenNthCalledWith(1, 'primeira')
    expect(bruto.send).toHaveBeenNthCalledWith(2, 'segunda')
    expect(bruto.send).toHaveBeenCalledTimes(2)
  })

  it('mensagem mandada com o socket JÁ aberto vai direto pro bruto, sem passar pela fila', () => {
    const { bruto, abrir } = criarSocketBrutoFalso()
    const socket = criarSocketComFila(bruto)
    abrir()

    socket.send('direto')

    expect(bruto.send).toHaveBeenCalledTimes(1)
    expect(bruto.send).toHaveBeenCalledWith('direto')
  })

  it('socket que fecha sem nunca abrir: o aviso de conexão perdida aparece, e a mensagem enfileirada não é entregue', () => {
    const { bruto, fechar } = criarSocketBrutoFalso()
    const socket = criarSocketComFila(bruto)
    const { root } = montar({ criarSocket: () => socket })

    socket.send('nunca deveria sair') // fica na fila — socket ainda CONNECTING

    fechar() // fecha sem nunca ter aberto

    const texto = root.querySelector('.painel')?.textContent ?? ''
    expect(texto.toLowerCase()).toContain('conexão perdida')
    // a mensagem enfileirada foi descartada, não entregue tardiamente.
    expect(bruto.send).not.toHaveBeenCalled()
  })
})
