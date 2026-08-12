import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

/**
 * Guarda TEMPORÁRIA (TODO Task 4, ver `recusarSeForaDoHtml` em policy.ts):
 * `findRule` (Task 3 desta mesma parte 2) já enxerga regras de folha `.css`
 * externa, mas `serve.ts` ainda só persiste `ed.toString()` — sempre o HTML.
 * Sem a guarda, editar uma regra que vive em `components.css` respondia
 * `ok` sem gravar NADA: o `Editor` acumulava a edição no `MagicString` do
 * `.css`, e esse `MagicString` nunca chegava ao disco. Esta suíte prova que,
 * até a Task 4 ligar a gravação de N arquivos em `serve.ts`, a ferramenta
 * recusa em vez de mentir — e que o caminho normal (`<style>` no próprio
 * HTML) continua gravando sem regressão.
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

describe('serve — guarda temporária: regra em folha externa ainda não grava (TODO Task 4)', () => {
  it('editar `.card` (vive em components.css) NÃO responde `ok` — recusa com o nome do arquivo, e o .css continua intocado', async () => {
    const antes = readFileSync(css, 'utf8')
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: { kind: 'style', selector: '.card', prop: 'padding', value: '16px', media: null, targetSelector: '.card', zkId: 0 },
    })
    ws.close()

    expect(r.type).toBe('error')
    expect(String(r.message)).toContain('components.css')
    expect(String(r.message)).toContain('folha externa')

    // o pior modo de falha seria dizer sucesso E não gravar — provamos as
    // DUAS pontas: a resposta não é `ok`, E o arquivo não mudou um byte.
    expect(readFileSync(css, 'utf8')).toBe(antes)
    expect(readFileSync(css, 'utf8')).not.toContain('16px')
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
