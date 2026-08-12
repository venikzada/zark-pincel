/**
 * A trava de sha não cobria folha IGNORADA. Ela só conferia o HTML e as
 * fontes do tipo `arquivo` — e uma folha ignorada (`inexistente`, `ilegivel`)
 * não tem sha, porque não tem conteúdo lido.
 *
 * Só que o caso de uso declarado desta ferramenta é um agente de IA
 * reescrevendo a pasta em paralelo. Se a folha ausente APARECE, a rota
 * estática passa a servi-la ao navegador e o estilo muda na tela, enquanto
 * `findRule`/`stamp` continuam cegos a ela: a decisão "esta é a regra que
 * governa" passa a ser tomada sobre uma cascata que já não está na tela.
 *
 * A conferência das ignoradas é pelo CAMINHO e pelo ESTADO DE EXISTÊNCIA —
 * apareceu (ou sumiu) é `conflict`, e nenhum arquivo é alterado.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'
import { load } from '../../src/server/load.js'

let dir: string, file: string, components: string, sumida: string, server: PincelServer | null

const COMPONENTS = '.card {\n  padding: 24px;\n}\n'
const HTML = `<html><head>
<link rel="stylesheet" href="components.css">
<link rel="stylesheet" href="sumida.css">
</head><body><div class="card">Oi</div></body></html>
`

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-folha-ausente-'))
  components = join(dir, 'components.css')
  sumida = join(dir, 'sumida.css')
  file = join(dir, 'index.html')
  writeFileSync(components, COMPONENTS, 'utf8')
  writeFileSync(file, HTML, 'utf8')
  server = null
})
afterEach(async () => {
  await server?.close()
  server = null
  rmSync(dir, { recursive: true, force: true })
})

const conectar = (): Promise<WebSocket> =>
  new Promise(res => {
    const ws = new WebSocket(`ws://localhost:${server!.port}`)
    ws.on('open', () => res(ws))
  })

const trocar = (ws: WebSocket, msg: unknown): Promise<Record<string, unknown>> =>
  new Promise(res => {
    ws.once('message', d => res(JSON.parse(String(d)) as Record<string, unknown>))
    ws.send(JSON.stringify(msg))
  })

const editar = async (): Promise<Record<string, unknown>> => {
  const sha = (JSON.parse(
    await (await fetch(`http://localhost:${server!.port}/__zk/state`)).text(),
  ) as { sha: string }).sha
  const ws = await conectar()
  const r = await trocar(ws, {
    type: 'patch', sha,
    req: {
      kind: 'style', selector: '.card', prop: 'padding', value: '40px',
      media: null, targetSelector: '.card', zkId: 0,
    },
  })
  ws.close()
  return r
}

describe('a trava de gravação cobre a folha IGNORADA, pela existência', () => {
  it('o carregamento registra a folha ausente como vigiada', () => {
    const ctx = load(file)

    expect(ctx.ignoradas).toEqual([{ href: 'sumida.css', motivo: 'inexistente' }])
    expect(ctx.vigiadas.map(v => ({ nome: v.arquivo.endsWith('sumida.css'), existe: v.existe })))
      .toEqual([{ nome: true, existe: false }])
  })

  it('folha ausente no carregamento que PASSA A EXISTIR antes da gravação: conflict, e nenhum arquivo alterado', async () => {
    server = await serve({ file, overlayScript: '/* noop */', useGit: false })

    // outro agente cria a folha que faltava — e ela vence a cascata do .card
    writeFileSync(sumida, '.card { padding: 99px; }\n', 'utf8')

    const r = await editar()

    expect(r.type).toBe('conflict')
    expect(readFileSync(components, 'utf8')).toBe(COMPONENTS)
    expect(readFileSync(file, 'utf8')).toBe(HTML)
    expect(readFileSync(sumida, 'utf8')).toBe('.card { padding: 99px; }\n')
  })

  it('depois do conflito a sessão volta a funcionar: o servidor recarregou e agora ENXERGA a folha nova', async () => {
    server = await serve({ file, overlayScript: '/* noop */', useGit: false })
    writeFileSync(sumida, '.card { padding: 99px; }\n', 'utf8')

    expect((await editar()).type).toBe('conflict')

    // agora a folha nova é a de ordem MAIOR — é nela que a edição cai
    const segunda = await editar()
    expect(segunda.type).toBe('ok')
    expect(readFileSync(sumida, 'utf8')).toContain('padding: 40px')
    expect(readFileSync(components, 'utf8')).toBe(COMPONENTS)
  })

  it('e o inverso: folha ILEGÍVEL que SOME antes da gravação também é conflict', async () => {
    // arquivo que existe mas não é CSS válido — vira `ilegivel` na leitura,
    // e a vigilância registra que ele EXISTIA.
    writeFileSync(sumida, '.card { padding: 8px', 'utf8')
    server = await serve({ file, overlayScript: '/* noop */', useGit: false })
    unlinkSync(sumida)

    const r = await editar()

    expect(r.type).toBe('conflict')
    expect(readFileSync(components, 'utf8')).toBe(COMPONENTS)
  })

  it('sem mudança de existência, a edição passa normalmente — a vigilância não atrapalha o caso comum', async () => {
    server = await serve({ file, overlayScript: '/* noop */', useGit: false })

    const r = await editar()

    expect(r.type).toBe('ok')
    expect(readFileSync(components, 'utf8')).toContain('padding: 40px')
  })
})
