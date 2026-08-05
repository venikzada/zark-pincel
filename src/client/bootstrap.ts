import { montarOverlay, type OverlayHandle } from './overlay.js'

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
  /** Chamado quando a conexão cai ou nunca chega a abrir (erro ou close). */
  onClose(ouvinte: () => void): void
}

// readyState do WebSocket — repetido aqui (em vez de `WebSocket.OPEN` etc.)
// só para que `criarSocketComFila` não dependa da classe global, e assim um
// objeto falso de teste consiga implementar `SocketBruto` sem precisar
// existir num navegador de verdade.
const WS_ABERTO = 1
const WS_FECHANDO = 2
const WS_FECHADO = 3

/**
 * Recorte mínimo do WebSocket bruto que `criarSocketComFila` precisa
 * enxergar. Um `WebSocket` real satisfaz isto naturalmente; existe como
 * interface própria (em vez de usar a classe `WebSocket` direto) só para o
 * teste conseguir injetar um objeto falso com controle total sobre
 * `readyState` — sem isso, a fila só seria testável abrindo uma conexão de
 * rede de verdade.
 */
export interface SocketBruto {
  readonly readyState: number
  send(dado: string): void
  addEventListener(tipo: 'open', ouvinte: () => void): void
  addEventListener(tipo: 'message', ouvinte: (ev: MessageEvent) => void): void
  addEventListener(tipo: 'close' | 'error', ouvinte: () => void): void
}

/**
 * Envolve um socket bruto com uma fila de envio. `bootstrap()` cria o
 * WebSocket e monta a UI no mesmo tique — o socket ainda está CONNECTING
 * nesse instante, e um `send` direto nesse estado lança `InvalidStateError`.
 * Sem a fila, esse erro cai no `catch` de `enviar` e aciona
 * `avisarConexaoPerdida()` com a conexão perfeitamente saudável: a barra
 * mente "conexão perdida" e a mensagem do usuário some sem nunca chegar ao
 * servidor. Isso ficou fácil de acionar depois que `Ctrl+Z` passou a
 * recarregar a página — desfazer vários passos seguidos passa várias vezes
 * por essa janela de CONNECTING.
 *
 * Enquanto `readyState` não é OPEN, `send` enfileira em vez de mandar direto;
 * a fila drena, em ordem, assim que o socket abre. Se o socket já está
 * FECHANDO/FECHADO, a mensagem NÃO entra na fila — vai direto pro `ws.send`
 * bruto, que lança, e esse erro é o que faz `enviar` (em bootstrap.ts)
 * acionar o aviso de conexão perdida de verdade. Enfileirar também esse caso
 * trocaria um erro falso por um silêncio falso: a mensagem ficaria presa
 * numa fila que nunca vai drenar, e o usuário não veria nem o aviso nem a
 * confirmação. Pelo mesmo motivo, se o socket fechar (ou nunca abrir) com
 * algo ainda na fila, esse algo é descartado em silêncio aqui — mas não fica
 * silencioso pro usuário, porque `onClose` (registrado por `bootstrap()`)
 * dispara `avisarConexaoPerdida()` de qualquer forma.
 */
export function criarSocketComFila(ws: SocketBruto): WebSocketLike {
  const fila: string[] = []
  ws.addEventListener('open', () => {
    for (const dado of fila.splice(0)) ws.send(dado)
  })
  return {
    send: dado => {
      if (ws.readyState === WS_FECHANDO || ws.readyState === WS_FECHADO || ws.readyState === WS_ABERTO) {
        ws.send(dado)
      } else {
        fila.push(dado)
      }
    },
    onMessage: ouvinte => ws.addEventListener('message', ev => ouvinte(String(ev.data))),
    onClose: ouvinte => {
      // Os dois: `close` é o caso normal (conexão caiu depois de aberta);
      // `error` cobre a conexão que nunca chega a abrir — sem os dois, um
      // dos dois cenários fica silencioso.
      ws.addEventListener('close', ouvinte)
      ws.addEventListener('error', ouvinte)
    },
  }
}

function criarSocketPadrao(): WebSocketLike {
  return criarSocketComFila(new WebSocket(`ws://${location.host}`))
}

export interface BootstrapDeps {
  criarSocket?: () => WebSocketLike
}

export interface Bootstrap {
  host: HTMLElement
  root: ShadowRoot
  overlay: OverlayHandle
}

const MENSAGEM_CONEXAO_PERDIDA = 'conexão perdida com o servidor — recarregue a página para continuar editando.'

/**
 * Ponto real de entrada do overlay no navegador: cria o host + shadow DOM,
 * abre o WebSocket, monta a UI dentro do shadow root e liga as respostas do
 * servidor de volta no overlay. overlay.ts, sozinho, só define as funções —
 * é aqui que elas realmente rodam.
 */
export function bootstrap(deps: BootstrapDeps = {}): Bootstrap {
  const host = document.createElement('div')
  // O host precisa formar seu PRÓPRIO contexto de empilhamento, acima de
  // qualquer coisa da página. Confiar só no z-index de cada filho do shadow
  // root (.contorno/.painel) não basta: se a página tiver um ancestral com
  // position+z-index (comum em hero sections com camadas), a comparação de
  // pintura pode acontecer nesse nível, e nossos filhos nunca escapam dele.
  // `isolation: isolate` cria o contexto mesmo sem position, mas só afeta a
  // ORDEM DOS FILHOS entre si — para o HOST ganhar da página, ele também
  // precisa de `position` (isolation sozinho não ativa z-index) e do mesmo
  // z-index máximo usado no `.contorno`/`.painel`. `relative` em vez de
  // `fixed` porque o host não tem conteúdo em fluxo normal (contorno/painel
  // são fixed, não contribuem pro box do host) — ele fica com área zero e
  // não desloca nada nem intercepta cliques por conta própria.
  host.style.position = 'relative'
  host.style.zIndex = '2147483647'
  host.style.isolation = 'isolate'
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })

  const socket = deps.criarSocket ? deps.criarSocket() : criarSocketPadrao()

  // Sem isto, uma conexão caída é o pior cenário possível: o overlay parece
  // vivo, o usuário clica A+/A- ajustando o site, e nada é gravado — ele só
  // descobre abrindo o arquivo depois. `avisarConexaoPerdida` sintetiza uma
  // mensagem no formato que `handleResponse` já entende (mesmo tratamento
  // visual de `error`), então tanto o `send` que estoura quanto o socket que
  // fecha no meio da sessão acabam no mesmo aviso na tela.
  const avisarConexaoPerdida = (): void => {
    overlay.handleResponse({ type: 'error', message: MENSAGEM_CONEXAO_PERDIDA })
  }

  const enviar = (m: unknown): void => {
    try {
      socket.send(JSON.stringify(m))
    } catch {
      avisarConexaoPerdida()
    }
  }

  const overlay = montarOverlay(root, enviar)

  socket.onMessage(dado => {
    let parsed: unknown
    try {
      parsed = JSON.parse(dado)
    } catch {
      return   // mensagem que não é JSON válido: ignora, não derruba o overlay
    }
    overlay.handleResponse(parsed)
  })
  socket.onClose(avisarConexaoPerdida)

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
