/**
 * Cliente mínimo do Chrome DevTools Protocol sobre `ws` — só o suficiente
 * pro teste de aceitação: `Runtime.evaluate` (inspecionar a página) e
 * `Input.dispatchMouseEvent` (clique de verdade, com coordenadas, não
 * `.click()` sintético). Nada disto é reusado pelo produto.
 */
import WebSocket from 'ws'
import { waitFor } from './wait-for.js'

interface MensagemCdp {
  id?: number
  result?: unknown
  error?: { message: string }
  method?: string
  params?: unknown
}

/** Guarda de tipo real na fronteira: dado cru chegando do socket do Chrome. */
function ehMensagemCdp(v: unknown): v is MensagemCdp {
  return typeof v === 'object' && v !== null
}

export interface CdpConnection {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  close(): void
}

/** Conecta a um `webSocketDebuggerUrl` de uma aba específica (não o browser inteiro). */
export async function connectCdp(webSocketDebuggerUrl: string): Promise<CdpConnection> {
  const ws = new WebSocket(webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })

  let proximoId = 1
  const pendentes = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  ws.on('message', dado => {
    const parsed: unknown = JSON.parse(String(dado))
    if (!ehMensagemCdp(parsed) || typeof parsed.id !== 'number') return   // evento, não resposta — ignora aqui

    const pendente = pendentes.get(parsed.id)
    if (!pendente) return
    pendentes.delete(parsed.id)

    if (parsed.error) pendente.reject(new Error(parsed.error.message))
    else pendente.resolve(parsed.result)
  })

  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = proximoId++
        pendentes.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      }),
    close: () => ws.close(),
  }
}

/** Lista os alvos (abas) do Chrome via HTTP — `/json` é o endpoint clássico, sem restrição de método. */
async function listarAlvos(portaChrome: number): Promise<Array<{ url: string; webSocketDebuggerUrl: string }>> {
  const resp = await fetch(`http://127.0.0.1:${portaChrome}/json`)
  return (await resp.json()) as Array<{ url: string; webSocketDebuggerUrl: string }>
}

/**
 * Espera a aba que navega pra `urlEsperada` aparecer na lista de alvos do
 * Chrome (ela pode não existir ainda no instante em que o processo acabou de
 * subir) e devolve sua conexão CDP já aberta.
 */
export async function connectToTab(portaChrome: number, urlEsperada: string): Promise<CdpConnection> {
  const alvo = await waitFor(
    async () => (await listarAlvos(portaChrome)).find(a => a.url.startsWith(urlEsperada)) ?? null,
    { message: `nenhuma aba do Chrome navegou para ${urlEsperada} a tempo` },
  )
  return connectCdp(alvo.webSocketDebuggerUrl)
}

/** `Runtime.evaluate` com `returnByValue` — devolve o valor já como JSON, não uma referência remota. */
export async function evaluate<T>(cdp: CdpConnection, expression: string): Promise<T> {
  const resultado = (await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as { result?: { value?: T; type?: string }; exceptionDetails?: { text: string } }

  if (resultado.exceptionDetails) {
    throw new Error(`Runtime.evaluate lançou: ${resultado.exceptionDetails.text}\nexpressão: ${expression}`)
  }
  return resultado.result?.value as T
}

/** Clique de verdade nas coordenadas dadas: mouseMoved -> mousePressed -> mouseReleased, via CDP Input. */
export async function clickAt(cdp: CdpConnection, x: number, y: number): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}

/**
 * Duplo-clique de verdade: o Chrome só sintetiza o evento `dblclick` quando o
 * SEGUNDO par de mousePressed/mouseReleased chega com `clickCount: 2` — não
 * são dois `clickAt` soltos (que ficariam clickCount:1 duas vezes).
 */
export async function dblClickAt(cdp: CdpConnection, x: number, y: number): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2 })
}

// windowsVirtualKeyCode de cada tecla que os testes de aceitação precisam
// disparar via CDP — sem isso, o Chrome recebe a tecla mas não gera o
// `KeyboardEvent.key` esperado pelo listener real do overlay.
const CODIGOS_DE_TECLA: Record<string, number> = {
  ArrowUp: 38, ArrowDown: 40, Enter: 13, Escape: 27, z: 90, y: 89,
}

/**
 * Bits de modificador na codificação do CDP Input: Alt=1, Ctrl=2, Meta=4,
 * Shift=8. São somados, não excludentes.
 */
const MOD_CTRL = 2
const MOD_SHIFT = 8

/** Pressiona (down+up) uma tecla de verdade via CDP Input, com modificadores opcionais. */
export async function pressKey(
  cdp: CdpConnection,
  key: keyof typeof CODIGOS_DE_TECLA,
  opts: { shift?: boolean; ctrl?: boolean } = {},
): Promise<void> {
  const windowsVirtualKeyCode = CODIGOS_DE_TECLA[key]
  const modifiers = (opts.shift ? MOD_SHIFT : 0) + (opts.ctrl ? MOD_CTRL : 0)
  // Com Shift, o navegador entrega a letra MAIÚSCULA em `KeyboardEvent.key` —
  // reproduzir isso importa: é exatamente o caso que `acaoDeDesfazer` trata
  // ao comparar em minúsculas.
  const keyEnviada = opts.shift && key.length === 1 ? key.toUpperCase() : key
  const code = key.length === 1 ? `Key${key.toUpperCase()}` : key
  const base = { key: keyEnviada, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode, modifiers }
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

/** Insere texto no elemento focado (contenteditable ou input) — mesmo caminho que colar/digitar de verdade usaria. */
export async function insertText(cdp: CdpConnection, texto: string): Promise<void> {
  await cdp.send('Input.insertText', { text: texto })
}
