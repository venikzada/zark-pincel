import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

const HTML = `<!doctype html>
<html><head><style>
.titulo { font-size: 20px; }
</style></head>
<body><h1 class="titulo">Oi</h1></body></html>
`

let servidor: PincelServer | null = null
let dir = ''

afterEach(async () => {
  await servidor?.close()
  servidor = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

async function abrir(): Promise<{ ws: WebSocket; arquivo: string }> {
  dir = mkdtempSync(join(tmpdir(), 'pincel-undo-'))
  const arquivo = join(dir, 'index.html')
  writeFileSync(arquivo, HTML, 'utf8')
  servidor = await serve({ file: arquivo, overlayScript: '', useGit: false })
  const ws = new WebSocket(`ws://127.0.0.1:${servidor.port}`)
  await new Promise(res => ws.once('open', res))
  return { ws, arquivo }
}

/** Manda uma mensagem e resolve com a PRÓXIMA resposta do servidor. */
function trocar(ws: WebSocket, msg: unknown): Promise<Record<string, unknown>> {
  return new Promise(res => {
    ws.once('message', raw => res(JSON.parse(String(raw)) as Record<string, unknown>))
    ws.send(JSON.stringify(msg))
  })
}

const editar = (sha: string, value: string) => ({
  type: 'patch',
  sha,
  req: {
    kind: 'style', selector: '.titulo', prop: 'font-size',
    value, media: null, targetSelector: '.titulo', zkId: 1,
  },
})

/** O sha atual vem do próprio servidor — nunca recalculado aqui, senão o teste duplica a implementação. */
const shaAtual = async (): Promise<string> => {
  const r = await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`)
  return ((await r.json()) as { sha: string }).sha
}

describe('o servidor empilha cada gravação', () => {
  it('a primeira gravação faz podeDesfazer virar true', async () => {
    const { ws } = await abrir()
    const ok = await trocar(ws, editar(await shaAtual(), '30px'))

    expect(ok.type).toBe('ok')
    expect(ok.podeDesfazer).toBe(true)
    ws.close()
  })

  it('plural: DUAS gravações seguidas continuam empilhando, e o disco reflete a última', async () => {
    const { ws, arquivo } = await abrir()

    const um = await trocar(ws, editar(await shaAtual(), '30px'))
    expect(um.type).toBe('ok')
    const dois = await trocar(ws, editar(um.sha as string, '40px'))

    expect(dois.type).toBe('ok')
    expect(dois.podeDesfazer).toBe(true)
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 40px')
    ws.close()
  })

})
