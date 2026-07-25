import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-serve-'))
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

describe('serve', () => {
  it('serve o html carimbado, mas o arquivo no disco continua limpo', async () => {
    const body = await (await fetch(`http://localhost:${server.port}/`)).text()
    expect(body).toContain('data-zk-id="')
    expect(body).toContain('window.__ZK_RULES')
    expect(readFileSync(file, 'utf8')).not.toContain('data-zk-id')
  })

  it('aplica um patch e grava no arquivo', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' },
    })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)
    expect(readFileSync(file, 'utf8')).toContain('font-size: 34px;')
    ws.close()
  })

  it('pede confirmação quando a regra atinge mais de um elemento', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card' },
    })

    expect(r.type).toBe('confirm')
    expect(r.targets).toBe(2)
    expect(readFileSync(file, 'utf8')).not.toContain('opacity')   // não gravou ainda
    ws.close()
  })

  it('grava quando o cliente confirma', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha, confirmMultiple: true,
      req: { selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card' },
    })

    expect(r.type).toBe('ok')
    expect(readFileSync(file, 'utf8')).toContain('opacity: 0.5;')
    ws.close()
  })

  it('devolve conflito quando o sha está velho', async () => {
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: 'shavelho'.repeat(8),
      req: { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' },
    })
    expect(r.type).toBe('conflict')
    ws.close()
  })

  it('grava dentro do @media quando o cliente informa o breakpoint', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: {
        selector: '.titulo', prop: 'font-size', value: '24px',
        media: '(max-width: 600px)', targetSelector: '.titulo',
      },
    })

    expect(r.type).toBe('ok')
    const out = readFileSync(file, 'utf8')
    expect(out).toContain('font-size: clamp(2rem, 5vw, 4rem);')   // desktop intacto
    expect(out.slice(out.indexOf('@media (max-width: 600px)'))).toContain('24px')
    ws.close()
  })

  it('salva a edição mesmo quando o commit do git falha, e avisa em vez de reportar erro', async () => {
    // isRepo(dir) só confere se existe uma pasta ".git" — cria uma FALSA
    // (vazia, sem HEAD/refs) pra passar nesse teste e ainda assim fazer o
    // primeiro "git add" real do commitEdit falhar com "not a git
    // repository". writeAtomic já rodou antes disso, então a edição
    // precisa estar no disco mesmo com o commit falhando.
    mkdirSync(join(dir, '.git'))
    await server.close()
    server = await serve({ file, overlayScript: '/* noop */', useGit: true })

    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' },
    })

    expect(r.type).toBe('ok')
    expect(typeof r.avisoGit).toBe('string')
    expect(readFileSync(file, 'utf8')).toContain('font-size: 34px;')
    ws.close()
  })

  it('recusa payload com forma inválida sem derrubar o servidor', async () => {
    const antes = readFileSync(file, 'utf8')
    const ws = await conectar()

    const r = await trocar(ws, { type: 'patch', sha: 'x' })   // sem req

    expect(r.type).toBe('error')
    expect(typeof r.message).toBe('string')
    expect(readFileSync(file, 'utf8')).toBe(antes)   // arquivo no disco não mudou
    ws.close()
  })
})
