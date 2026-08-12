import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import postcss from 'postcss'
import { serve, type PincelServer } from '../src/server/serve.js'
import { index } from '../src/server/load.js'
import { initRepo } from '../src/server/git.js'

const fixture = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-e2e-'))
  file = join(dir, 'index.html')
  copyFileSync(fixture('landing.html'), file)
  initRepo(dir)
  server = await serve({ file, overlayScript: '/* noop */', useGit: true })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const estado = async () =>
  JSON.parse(await (await fetch(`http://localhost:${server.port}/__zk/state`)).text()) as { sha: string }

const patch = (ws: WebSocket, msg: unknown) =>
  new Promise<Record<string, unknown>>(res => {
    ws.once('message', d => res(JSON.parse(String(d))))
    ws.send(JSON.stringify(msg))
  })

const conectar = () =>
  new Promise<WebSocket>(res => {
    const ws = new WebSocket(`ws://localhost:${server.port}`)
    ws.on('open', () => res(ws))
  })

describe('M1 — critério de pronto', () => {
  it('edita o h1 do hero em largura mobile e o desktop fica intacto', async () => {
    const antes = readFileSync(file, 'utf8')
    const ws = await conectar()

    const r = await patch(ws, {
      type: 'patch', sha: (await estado()).sha,
      req: {
        kind: 'style', selector: '.hero h1', prop: 'font-size', value: '34px',
        media: '(max-width: 760px)', targetSelector: '.hero h1', zkId: 0,
      },
    })
    expect(r.type).toBe('ok')

    const depois = readFileSync(file, 'utf8')

    // 1. o clamp do desktop está intacto
    expect(depois).toContain('font-size: clamp(2.6rem, 7vw, 5.4rem);')

    // 2. o valor novo está DENTRO do @media de 760
    const bloco = depois.slice(depois.indexOf('@media (max-width: 760px)'))
    expect(bloco.slice(0, bloco.indexOf('\n    }'))).toContain('font-size: 34px')

    // 3. o CSS reparseia e ganhou exatamente uma regra
    const a = index(antes), b = index(depois)
    expect(() => postcss.parse(b.fontes[0]!.css)).not.toThrow()
    let ra = 0, rb = 0
    a.fontes[0]!.root.walkRules(() => { ra++ }); b.fontes[0]!.root.walkRules(() => { rb++ })
    expect(rb).toBe(ra + 1)

    // 4. o diff é pequeno — nada foi reformatado
    const linhasAntes = antes.split('\n'), linhasDepois = depois.split('\n')
    expect(linhasDepois.length).toBe(linhasAntes.length + 1)

    // 5. nenhum carimbo vazou para o disco
    expect(depois).not.toContain('data-zk-id')
    expect(depois).not.toContain('__ZK_RULES')

    // 6. proibições
    expect(depois).not.toContain('!important')
    expect(depois).not.toContain('position: absolute')

    // 7. git registrou a edição
    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: .hero h1')

    ws.close()
  })

  it('sobrevive a edição concorrente do Claude Code', async () => {
    const ws = await conectar()
    const sha = (await estado()).sha

    // alguém reescreve o arquivo por fora
    const atual = readFileSync(file, 'utf8')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(file, atual.replace('<title>', '<title>editado '))

    const r = await patch(ws, {
      type: 'patch', sha,
      req: { kind: 'style', selector: '.hero h1', prop: 'font-size', value: '77px', media: null, targetSelector: '.hero h1', zkId: 0 },
    })

    expect(r.type).toBe('conflict')
    expect(readFileSync(file, 'utf8')).not.toContain('font-size: 77px')
    ws.close()
  })

  it('dez edições seguidas não degradam o arquivo', async () => {
    const ws = await conectar()
    for (let i = 0; i < 10; i++) {
      const r = await patch(ws, {
        type: 'patch', sha: (await estado()).sha,
        req: {
          kind: 'style', selector: '.hero h1', prop: 'font-size', value: `${30 + i}px`,
          media: '(max-width: 760px)', targetSelector: '.hero h1', zkId: 0,
        },
      })
      expect(r.type).toBe('ok')
    }

    const final = readFileSync(file, 'utf8')
    expect(() => postcss.parse(index(final).fontes[0]!.css)).not.toThrow()
    expect(final).toContain('font-size: 39px')
    expect((final.match(/@media \(max-width: 760px\)/g) ?? []).length).toBe(1)
    expect(final).not.toContain(';;')
    ws.close()
  })
})
