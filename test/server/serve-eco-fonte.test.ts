/**
 * CRÍTICO 2 do review final, do lado do SERVIDOR: o eco da gravação
 * (`ok.rule`) ia para o cliente com `{selector, media, value}` e SEM a folha.
 * O cliente então casava a entrada de `__ZK_RULES` por seletor+media — a
 * PRIMEIRA — enquanto o servidor gravava na de `ordem` MAIOR, a governante.
 *
 * O campo que resolve isso já existia e nunca tinha sido ligado:
 * `StampedRule.fonte`, criado na Task 3 exatamente para este bug.
 *
 * Aqui a prova é ponta a ponta: duas folhas declarando o MESMO seletor, uma
 * edição de verdade pelo WebSocket, e o disco conferido de volta.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

let dir: string, file: string, tokens: string, components: string, server: PincelServer

const TOKENS = '.card {\n  font-size: 8px;\n}\n'
const COMPONENTS = '.card {\n  font-size: 12px;\n}\n'

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-eco-fonte-'))
  tokens = join(dir, 'tokens.css')
  components = join(dir, 'components.css')
  file = join(dir, 'index.html')
  writeFileSync(tokens, TOKENS, 'utf8')
  writeFileSync(components, COMPONENTS, 'utf8')
  writeFileSync(file, `<html><head>
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="components.css">
</head><body><div class="card">Oi</div></body></html>
`, 'utf8')
  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const conectar = (): Promise<WebSocket> =>
  new Promise(res => {
    const ws = new WebSocket(`ws://localhost:${server.port}`)
    ws.on('open', () => res(ws))
  })

const trocar = (ws: WebSocket, msg: unknown): Promise<Record<string, unknown>> =>
  new Promise(res => {
    ws.once('message', d => res(JSON.parse(String(d)) as Record<string, unknown>))
    ws.send(JSON.stringify(msg))
  })

const shaAtual = async (): Promise<string> =>
  (JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()) as { sha: string }).sha

const editar = async (req: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
  const ws = await conectar()
  const r = await trocar(ws, { type: 'patch', sha: await shaAtual(), req: { kind: 'style', media: null, ...req }, ...extra })
  ws.close()
  return r
}

describe('o eco da gravação leva a FOLHA em que ela caiu', () => {
  it('nível 1 sobre seletor declarado nas DUAS folhas: eco com fonte 1 (a governante) e disco batendo', async () => {
    const r = await editar({ selector: '.card', prop: 'font-size', value: '16px', targetSelector: '.card', zkId: 0 })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)
    // a folha da escrita, não a primeira que casa por seletor+media
    expect(r.rule).toEqual({ selector: '.card', media: null, value: '16px', fonte: 1 })

    // e é isso mesmo que está no disco
    expect(readFileSync(components, 'utf8')).toContain('font-size: 16px')
    expect(readFileSync(tokens, 'utf8')).toBe(TOKENS)
  })

  it('o carimbo servido traz as DUAS entradas, cada uma com a sua fonte — é por isso que o eco precisa dizer qual', async () => {
    const html = await (await fetch(`http://localhost:${server.port}/`)).text()

    expect(html).toContain('"selector":".card"')
    expect(html).toContain('"fonte":0')
    expect(html).toContain('"fonte":1')
  })

  it('duas edições seguidas: a segunda continua caindo na governante, e o eco continua apontando pra ela', async () => {
    expect((await editar({ selector: '.card', prop: 'font-size', value: '16px', targetSelector: '.card', zkId: 0 })).type).toBe('ok')
    const segunda = await editar({ selector: '.card', prop: 'font-size', value: '20px', targetSelector: '.card', zkId: 0 })

    expect(segunda.rule).toEqual({ selector: '.card', media: null, value: '20px', fonte: 1 })
    expect(readFileSync(components, 'utf8')).toContain('font-size: 20px')
    expect(readFileSync(tokens, 'utf8')).toBe(TOKENS)
  })

  it('nível 3 (regra nova): o eco aponta a folha em que a regra NASCEU', async () => {
    const r = await editar({ selector: '.novo', prop: 'color', value: 'green', targetSelector: '.novo', zkId: 0 })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(3)
    expect(r.rule).toEqual({ selector: '.novo', media: null, value: 'green', fonte: 1 })
    expect(readFileSync(components, 'utf8')).toContain('.novo { color: green; }')
  })

  it('nível 5 ("só este"): o eco aponta a folha da regra ORIGINAL, onde a modificadora foi ancorada', async () => {
    const r = await editar(
      { selector: '.card', prop: 'font-size', value: '30px', targetSelector: '.card', zkId: 0 },
      { onlyThis: true },
    )

    expect(r.type).toBe('ok')
    expect(r.level).toBe(5)
    expect(r.rule).toEqual({ selector: '.card--zk0', media: null, value: '30px', fonte: 1 })
    expect(readFileSync(components, 'utf8')).toContain('.card--zk0 { font-size: 30px; }')
    expect(readFileSync(tokens, 'utf8')).toBe(TOKENS)
  })
})
