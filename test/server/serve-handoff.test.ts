import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'
import type { ContextoElemento } from '../../src/client/handoff.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-serve-handoff-'))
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

function ctxDe(overrides: Partial<ContextoElemento> = {}): ContextoElemento {
  return {
    seletor: '.titulo',
    xpath: '/html[1]/body[1]/h1[1]',
    zkId: 0,
    html: '<h1 class="titulo">Olá</h1>',
    htmlVizinhos: '(nenhum irmão)',
    regras: [{ selector: '.titulo', media: null, props: ['font-size', 'color'] }],
    cssFacts: { tag: 'h1' },
    breakpointAtivo: null,
    textoVisivel: 'Olá',
    ...overrides,
  }
}

describe('serve — handoff pra IA', () => {
  it('grava o pedido, devolve handoff-ok com a linha real do arquivo (zkId 0 = linha 23 em minimo.html)', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'handoff', ctx: ctxDe(), pedido: 'põe um selo de novo no canto' })
    ws.close()

    expect(r.type).toBe('handoff-ok')
    expect(typeof r.arquivo).toBe('string')
    expect(r.linha).toBe(`põe um selo de novo no canto [](${r.arquivo as string})`)

    const caminho = join(dir, r.arquivo as string)
    expect(existsSync(caminho)).toBe(true)
    const gravado = JSON.parse(readFileSync(caminho, 'utf8'))
    expect(gravado.linhaNoArquivo).toBe(23)
    expect(gravado.xpath).toBe('/html[1]/body[1]/h1[1]')

    expect(readFileSync(join(dir, '.zark-pincel', 'pendentes.md'), 'utf8')).toContain('põe um selo de novo no canto')
  })

  it('plural: dois pedidos em zkIds diferentes (0 e 4) resolvem linhas DIFERENTES e corretas', async () => {
    const ws = await conectar()
    const r1 = await trocar(ws, { type: 'handoff', ctx: ctxDe({ zkId: 0, seletor: '.titulo' }), pedido: 'pedido no h1' })
    const r2 = await trocar(ws, { type: 'handoff', ctx: ctxDe({ zkId: 4, seletor: '.card', html: '<div class="card">b</div>' }), pedido: 'pedido no card' })
    ws.close()

    const g1 = JSON.parse(readFileSync(join(dir, r1.arquivo as string), 'utf8'))
    const g2 = JSON.parse(readFileSync(join(dir, r2.arquivo as string), 'utf8'))
    expect(g1.linhaNoArquivo).toBe(23)
    expect(g2.linhaNoArquivo).toBe(27)
    expect(r1.arquivo).not.toBe(r2.arquivo)
  })

  it('recusa payload de handoff com forma inválida, sem derrubar o servidor nem tocar o disco', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'handoff', ctx: { seletor: '.titulo' }, pedido: 'x' })   // ctx incompleto
    ws.close()

    expect(r.type).toBe('error')
    expect(existsSync(join(dir, '.zark-pincel'))).toBe(false)
  })

  it('não afrouxa a validação de patch existente: payload de patch malformado continua recusado', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'patch', sha: 'x' })   // sem req — mesmo caso já coberto em serve.test.ts
    ws.close()
    expect(r.type).toBe('error')
  })
})
