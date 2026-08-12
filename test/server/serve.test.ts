import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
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
      req: { kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0 },
    })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)
    expect(readFileSync(file, 'utf8')).toContain('font-size: 34px;')
    ws.close()
  })

  // C9 (defeito 1): o `ok` ecoa a regra que ACABOU de escrever — é o que
  // permite o cliente atualizar `__ZK_RULES`/o governante da seleção em vez
  // de ficar preso no valor do carregamento da página (ver
  // c9-acumulacao-e-texto-rico-report.md). Sem este campo, o segundo A+/A-
  // reconstrói o valor a partir do declarado ORIGINAL, e o ajuste converge
  // pra um ponto fixo em vez de acumular.
  it('o `ok` de nível 1 (set-value) ecoa a regra/valor que acabou de gravar', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0 },
    })

    // `fonte` (a `ordem` da folha em que a escrita caiu) entrou no eco na
    // correção do C2 do review final: sem ela, o cliente atualizava a
    // PRIMEIRA entrada de `__ZK_RULES` com o mesmo par seletor+media, que
    // num projeto de duas folhas não é a governante. `minimo.html` tem uma
    // folha só — a de ordem 0.
    expect(r.rule).toEqual({ selector: '.titulo', media: null, value: '34px', fonte: 0 })
    ws.close()
  })

  it('o `ok` de nível 3 (create-rule) ecoa o seletor ORIGINAL — a regra nasceu ali, não existia antes', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    // minimo.html não tem regra nenhuma pro seletor bruto `h1` (só `.titulo`,
    // a classe) — decide() cai em nível 3 (cria a regra do zero).
    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { kind: 'style', selector: 'h1', prop: 'font-weight', value: '700', media: null, targetSelector: 'h1', zkId: 0 },
    })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(3)
    expect(r.rule).toEqual({ selector: 'h1', media: null, value: '700', fonte: 0 })
    ws.close()
  })

  it('o `ok` de nível 5 ("só este") ecoa a classe MODIFICADORA, não o seletor original', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha, onlyThis: true,
      req: { kind: 'style', selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card', zkId: 3 },
    })

    expect(r.type).toBe('ok')
    expect(r.rule).toEqual({ selector: '.card--zk3', media: null, value: '0.5', fonte: 0 })
    ws.close()
  })

  it('o `ok` de um patch de TEXTO não vem com `rule` (não passa pela cascata CSS)', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { kind: 'text', zkId: 0, texto: 'Olá de novo' },
    })

    expect(r.type).toBe('ok')
    expect(r.rule).toBeUndefined()
    ws.close()
  })

  it('pede confirmação quando a regra atinge mais de um elemento', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { kind: 'style', selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card', zkId: 3 },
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
      req: { kind: 'style', selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card', zkId: 3 },
    })

    expect(r.type).toBe('ok')
    expect(readFileSync(file, 'utf8')).toContain('opacity: 0.5;')
    ws.close()
  })

  it('"só este" (onlyThis:true) grava só no elemento zkId — o OUTRO .card fica intacto', async () => {
    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    // minimo.html: h1.titulo=0, span.chip=1, span.chip=2, div.card=3 ("a"), div.card=4 ("b")
    const r = await trocar(ws, {
      type: 'patch', sha, onlyThis: true,
      req: { kind: 'style', selector: '.card', prop: 'opacity', value: '0.5', media: null, targetSelector: '.card', zkId: 3 },
    })

    expect(r.type).toBe('ok')
    expect(r.targets).toBe(1)   // só o elemento zkId, não os 2 do seletor original
    expect(r.level).toBe(5)

    const out = readFileSync(file, 'utf8')
    expect(out).toContain('class="card card--zk3"')
    expect(out).toContain('.card--zk3 { opacity: 0.5; }')
    // o SEGUNDO .card não ganhou a classe nem a opacidade
    expect(out).toContain('<div class="card">b</div>')
    // a regra .card ORIGINAL continua intacta — "só este" nunca reescreve ela
    expect(out).toContain('.card { border: 1px solid #ccc; }')
    ws.close()
  })

  it('devolve conflito quando o sha está velho', async () => {
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: 'shavelho'.repeat(8),
      req: { kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0 },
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
        kind: 'style', selector: '.titulo', prop: 'font-size', value: '24px',
        media: '(max-width: 600px)', targetSelector: '.titulo', zkId: 0,
      },
    })

    expect(r.type).toBe('ok')
    const out = readFileSync(file, 'utf8')
    expect(out).toContain('font-size: clamp(2rem, 5vw, 4rem);')   // desktop intacto
    expect(out.slice(out.indexOf('@media (max-width: 600px)'))).toContain('24px')
    ws.close()
  })

  it('salva a edição mesmo quando o commit do git falha, e avisa em vez de reportar erro', async () => {
    // isRepo(dir) agora usa `git rev-parse --is-inside-work-tree` (I5), não
    // mais só existsSync('.git') — uma pasta ".git" falsa não passa mais na
    // checagem. Precisamos de um repo REAL pra passar isRepo, e então travar
    // o índice (.git/index.lock) pra fazer o "git add" do commitEdit falhar
    // de verdade DEPOIS. writeAtomic já rodou antes disso, então a edição
    // precisa estar no disco mesmo com o commit falhando.
    execFileSync('git', ['init'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.com', 'add', '-A'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.com', 'commit', '-m', 'init'], { cwd: dir })
    writeFileSync(join(dir, '.git', 'index.lock'), '')
    await server.close()
    server = await serve({ file, overlayScript: '/* noop */', useGit: true })

    const ws = await conectar()
    const sha = JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()).sha

    const r = await trocar(ws, {
      type: 'patch', sha,
      req: { kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0 },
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
