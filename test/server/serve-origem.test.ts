/**
 * A porta do editor deixou de aceitar pedido de qualquer nome.
 *
 * O achado do review: a allowlist da rota estática entrega conteúdo ATIVO
 * (`html`, `htm`, `svg`, `js`, `mjs`, `json`) na origem do editor. Navegar ou
 * embutir num `<iframe>` qualquer um deles executa script em
 * `http://127.0.0.1:PORTA` — a origem do editor. De lá dava para ler
 * `/__zk/state` (o sha vivo) e abrir o WebSocket, que não validava `Origin`
 * nem `Host`; com o sha na mão, mensagens `patch` REAIS reescrevem os
 * arquivos do usuário. O mesmo caminho serve ao DNS rebinding, que o
 * comentário da allowlist já citava como aberto.
 *
 * A correção tem duas pernas, e este arquivo prova as duas:
 *   1. `Host` (HTTP) e `Origin` (WebSocket) precisam nomear esta máquina;
 *   2. `json` saiu da allowlist — é vazamento puro, sem nada a renderizar.
 *
 * `html`/`htm` FICAM: tirá-los faria o `showcase.html` do projeto do usuário
 * ser BAIXADO em vez de navegado, uma regressão pior.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

let dir: string, file: string, server: PincelServer

const SEGREDO_JSON = '{"private_key":"-----BEGIN PRIVATE KEY-----nao-pode-vazar"}\n'
const SHOWCASE = '<!doctype html>\n<html><body><h1>vitrine</h1></body></html>\n'

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-origem-'))
  file = join(dir, 'index.html')
  writeFileSync(join(dir, 'service-account.json'), SEGREDO_JSON, 'utf8')
  writeFileSync(join(dir, 'showcase.html'), SHOWCASE, 'utf8')
  writeFileSync(file, '<html><head><style>.a { color: red }</style></head><body><p class="a">oi</p></body></html>\n', 'utf8')
  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

/**
 * Pedido HTTP CRU: `fetch` não deixa escolher o `Host`, e é justamente o
 * `Host` que separa o dono (que digitou `localhost`) do atacante (cujo domínio
 * resolveu para 127.0.0.1).
 */
const pedirComHost = (host: string, caminho = '/'): Promise<string> =>
  new Promise((res, rej) => {
    const socket = connect(server.port, '127.0.0.1', () => {
      socket.write(`GET ${caminho} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
    })
    const pedacos: Buffer[] = []
    socket.on('data', d => { pedacos.push(d) })
    socket.on('end', () => res(Buffer.concat(pedacos).toString('utf8')))
    socket.on('error', rej)
  })

/** Tenta abrir o WebSocket com este `Origin`; resolve com 'aberto' ou 'recusado'. */
const conectarComOrigem = (origin?: string): Promise<'aberto' | 'recusado'> =>
  new Promise(res => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${server.port}`,
      origin === undefined ? {} : { origin },
    )
    ws.on('open', () => { ws.close(); res('aberto') })
    ws.on('error', () => res('recusado'))
    ws.on('unexpected-response', () => res('recusado'))
  })

describe('serve — `Host` do HTTP', () => {
  it('Host de outro nome (DNS rebinding) é RECUSADO — nem o HTML carimbado sai', async () => {
    const resposta = await pedirComHost('evil.example')

    expect(resposta).toContain('403')
    expect(resposta).not.toContain('__ZK_RULES')
    expect(resposta).not.toContain('data-zk-id')
  })

  it('e `/__zk/state` — a porta que entrega o sha vivo — também recusa', async () => {
    const resposta = await pedirComHost('evil.example', '/__zk/state')

    expect(resposta).toContain('403')
    expect(resposta).not.toContain('"sha"')
  })

  it('127.0.0.1, localhost e [::1] continuam sendo atendidos, com ou sem porta', async () => {
    for (const host of ['127.0.0.1', `127.0.0.1:${server.port}`, `localhost:${server.port}`, `[::1]:${server.port}`]) {
      const resposta = await pedirComHost(host)
      expect(resposta, host).toContain('200')
      expect(resposta, host).toContain('__ZK_RULES')
    }
  })
})

describe('serve — `Origin` do WebSocket', () => {
  it('Origin de outro host é RECUSADO no handshake', async () => {
    expect(await conectarComOrigem('http://evil.example')).toBe('recusado')
  })

  it('Origin local de OUTRA porta (outro servidor de desenvolvimento) também é recusado', async () => {
    expect(await conectarComOrigem(`http://localhost:${server.port + 1}`)).toBe('recusado')
  })

  it('a origem que este servidor serviu é aceita — em 127.0.0.1 e em localhost', async () => {
    expect(await conectarComOrigem(`http://127.0.0.1:${server.port}`)).toBe('aberto')
    expect(await conectarComOrigem(`http://localhost:${server.port}`)).toBe('aberto')
  })

  it('cliente sem Origin (não é navegador) continua conectando — é como a própria suíte conversa com o servidor', async () => {
    expect(await conectarComOrigem()).toBe('aberto')
  })
})

describe('serve — allowlist: json fora, html dentro', () => {
  it('`.json` da pasta NÃO é servido — cai no HTML carimbado, e a credencial não vaza', async () => {
    const r = await fetch(`http://127.0.0.1:${server.port}/service-account.json`)
    const texto = await r.text()

    expect(r.headers.get('content-type')).toContain('text/html')
    expect(texto).not.toContain('PRIVATE KEY')
    expect(texto).not.toContain('private_key')
    expect(texto).toContain('__ZK_RULES')
  })

  it('regressão: um segundo `.html` do projeto continua NAVEGANDO (não baixando)', async () => {
    const r = await fetch(`http://127.0.0.1:${server.port}/showcase.html`)

    expect(r.headers.get('content-type')).toContain('text/html')
    expect(await r.text()).toBe(SHOWCASE)
  })
})
