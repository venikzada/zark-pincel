import { montarOverlay, type AlcaOverlay } from './overlay.js'

/**
 * Vista mínima do WebSocket que o bootstrap precisa. Existe para permitir
 * injetar um socket falso em teste (objeto com `send` espionado e um jeito de
 * entregar mensagens de "servidor") sem tocar na classe global `WebSocket` —
 * o teste nunca mocka `globalThis.WebSocket`, só passa um objeto que satisfaz
 * esta interface.
 */
export interface WebSocketLike {
  send(dado: string): void
  onMessage(ouvinte: (dado: string) => void): void
}

function criarSocketPadrao(): WebSocketLike {
  const ws = new WebSocket(`ws://${location.host}`)
  return {
    send: dado => ws.send(dado),
    onMessage: ouvinte => ws.addEventListener('message', ev => ouvinte(String(ev.data))),
  }
}

export interface BootstrapDeps {
  criarSocket?: () => WebSocketLike
}

export interface Bootstrap {
  host: HTMLElement
  root: ShadowRoot
  overlay: AlcaOverlay
}

/**
 * Ponto real de entrada do overlay no navegador: cria o host + shadow DOM,
 * abre o WebSocket, monta a UI dentro do shadow root e liga as respostas do
 * servidor de volta no overlay. overlay.ts, sozinho, só define as funções —
 * é aqui que elas realmente rodam.
 */
export function bootstrap(deps: BootstrapDeps = {}): Bootstrap {
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })

  const socket = deps.criarSocket ? deps.criarSocket() : criarSocketPadrao()
  const enviar = (m: unknown): void => socket.send(JSON.stringify(m))

  const overlay = montarOverlay(root, enviar)

  socket.onMessage(dado => {
    let parsed: unknown
    try {
      parsed = JSON.parse(dado)
    } catch {
      return   // mensagem que não é JSON válido: ignora, não derruba o overlay
    }
    overlay.receberResposta(parsed)
  })

  return { host, root, overlay }
}

// Autoexecuta só quando existe um WebSocket real disponível — isto é, no
// navegador de verdade, que é onde o script bundlado roda de fato (injetado
// por stamp.ts). Em ambiente de teste (happy-dom) esse global não existe, e
// é exatamente por isso que o import deste módulo não se automonta sozinho:
// os testes chamam bootstrap(...) explicitamente com um socket injetado.
if (typeof WebSocket !== 'undefined') {
  bootstrap()
}
