/**
 * Gravar o valor que JÁ ESTAVA LÁ não é uma edição.
 *
 * O guarda antigo (`alterados.size === 0`) pegava só "não tocou arquivo
 * nenhum". Uma escrita que produz conteúdo IDÊNTICO ao original passava
 * direto: respondia `ok` e empilhava um passo de desfazer com
 * `antes === depois` — um Ctrl+Z que responde `undo-ok` sem desfazer nada. É
 * a mesma forma de defeito que já saiu do `undo.ts`, e ela não pode voltar
 * pela porta do `serve.ts`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-sem-mudanca-'))
  file = join(dir, 'index.html')
  copyFileSync(fixture('minimo.html'), file)
  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const conectar = () =>
  new Promise<WebSocket>(res => {
    const ws = new WebSocket(`ws://localhost:${server.port}`)
    ws.on('open', () => res(ws))
  })

const trocar = (ws: WebSocket, msg: unknown) =>
  new Promise<Record<string, unknown>>(res => {
    ws.once('message', d => res(JSON.parse(String(d))))
    ws.send(JSON.stringify(msg))
  })

const shaAtual = async () =>
  (JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()) as { sha: string }).sha

/** O valor que o fixture JÁ tem em `.titulo` — regravá-lo não muda byte nenhum. */
const VALOR_QUE_JA_ESTA_LA = 'clamp(2rem, 5vw, 4rem)'

const patchDeFontSize = (sha: string, value: string) => ({
  type: 'patch', sha,
  req: { kind: 'style', selector: '.titulo', prop: 'font-size', value, media: null, targetSelector: '.titulo', zkId: 0 },
})

describe('serve — gravação que produziria conteúdo idêntico', () => {
  it('regravar o MESMO valor não responde `ok` e não toca o arquivo', async () => {
    const antes = readFileSync(file, 'utf8')
    // pré-condição: o valor do pedido é mesmo o que está no arquivo
    expect(antes).toContain(`font-size: ${VALOR_QUE_JA_ESTA_LA};`)

    const ws = await conectar()
    const r = await trocar(ws, patchDeFontSize(await shaAtual(), VALOR_QUE_JA_ESTA_LA))
    ws.close()

    expect(r.type).toBe('error')
    expect(String(r.message)).toContain('não produziu mudança em nenhum arquivo')
    expect(readFileSync(file, 'utf8')).toBe(antes)
  })

  it('e NÃO empilha passo de desfazer: o Ctrl+Z seguinte diz que não há nada para desfazer', async () => {
    const ws = await conectar()
    const semMudanca = await trocar(ws, patchDeFontSize(await shaAtual(), VALOR_QUE_JA_ESTA_LA))
    expect(semMudanca.type).toBe('error')

    const desfazer = await trocar(ws, { type: 'undo' })
    ws.close()

    // o defeito era exatamente isto responder `undo-ok` sem desfazer nada
    expect(desfazer.type).toBe('undo-vazio')
    expect(desfazer.motivo).toBe('nada para desfazer')
  })

  it('regressão: uma edição de verdade continua respondendo `ok` e continua desfazível', async () => {
    const antes = readFileSync(file, 'utf8')
    const ws = await conectar()

    const ok = await trocar(ws, patchDeFontSize(await shaAtual(), '34px'))
    expect(ok.type).toBe('ok')
    expect(ok.podeDesfazer).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('font-size: 34px;')

    const desfazer = await trocar(ws, { type: 'undo' })
    ws.close()

    expect(desfazer.type).toBe('undo-ok')
    // desfazer de verdade: o arquivo volta byte a byte ao que era
    expect(readFileSync(file, 'utf8')).toBe(antes)
  })
})
