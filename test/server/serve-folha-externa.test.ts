import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

/**
 * A INVERSÃO da guarda temporária que existiu entre as Tasks 3 e 4 desta
 * parte 2 (`recusarSeForaDoHtml`, em policy.ts). Enquanto `serve.ts` só
 * persistia `ed.toString()` — sempre o HTML —, editar uma regra que vive em
 * `components.css` teria respondido `ok` sem gravar NADA, e a guarda fazia a
 * ferramenta recusar em vez de mentir. Agora `serve.ts` grava TODOS os
 * arquivos tocados, então o mesmo pedido tem que GRAVAR: a recusa deixou de
 * ser honestidade e passaria a ser um defeito.
 *
 * As duas pontas continuam sendo provadas em cada teste — a resposta E o
 * conteúdo do disco lido de volta —, porque "respondeu ok" nunca foi prova
 * de gravação nesta base de código.
 */

let dir: string, file: string, css: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-serve-folha-externa-'))
  css = join(dir, 'components.css')
  file = join(dir, 'index.html')
  writeFileSync(css, '.card { padding: 8px; }\n', 'utf8')
  writeFileSync(file, `<html><head>
<link rel="stylesheet" href="components.css">
<style>.titulo { font-size: 20px; }</style>
</head><body><div class="card"><h1 class="titulo">Oi</h1></div></body></html>
`, 'utf8')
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

describe('serve — regra de folha externa grava NA FOLHA', () => {
  it('editar `.card` (vive em components.css) responde `ok` E grava no .css — o HTML fica byte a byte igual', async () => {
    const htmlAntes = readFileSync(file, 'utf8')
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: { kind: 'style', selector: '.card', prop: 'padding', value: '16px', media: null, targetSelector: '.card', zkId: 0 },
    })
    ws.close()

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)

    // a resposta é a parte fácil; a prova é o DISCO, lido de volta
    expect(readFileSync(css, 'utf8')).toBe('.card { padding: 16px; }\n')
    // e o HTML, que esta edição não tem por que tocar, continua idêntico
    expect(readFileSync(file, 'utf8')).toBe(htmlAntes)
  })

  it('regressão: editar `.titulo` (vive no <style> do HTML) continua funcionando e gravando — o caminho normal não pode quebrar', async () => {
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: { kind: 'style', selector: '.titulo', prop: 'font-size', value: '30px', media: null, targetSelector: '.titulo', zkId: 1 },
    })
    ws.close()

    expect(r.type).toBe('ok')
    expect(readFileSync(file, 'utf8')).toContain('font-size: 30px')
    // e o .css externo, que esta edição nem tocou, continua limpo
    expect(readFileSync(css, 'utf8')).toBe('.card { padding: 8px; }\n')
  })
})
