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

// Contexto de RUNTIME — o que o cliente de fato manda pelo WebSocket (ver
// handoff.ts): SEM html/htmlVizinhos. `htmlNoFonte`/`htmlVizinhosNoFonte` são
// produzidos aqui do lado do servidor (serve.ts chama `htmlDoFonte`), nunca
// aceitos do payload — é essa fronteira que corrige o vazamento do DOM vivo.
function ctxDe(overrides: Partial<ContextoElemento> = {}): ContextoElemento {
  return {
    seletor: '.titulo',
    xpath: '/html[1]/body[1]/h1[1]',
    zkId: 0,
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
    const bruto = readFileSync(caminho, 'utf8')
    const gravado = JSON.parse(bruto)
    expect(gravado.linhaNoArquivo).toBe(23)
    expect(gravado.xpath).toBe('/html[1]/body[1]/h1[1]')

    // O defeito corrigido: htmlNoFonte vem do ARQUIVO (via sourceCodeLocation
    // do parse5), byte a byte igual à tag no disco — nunca do outerHTML do
    // DOM vivo (que teria data-zk-id). minimo.html não tem estilo inline nem
    // atributo de runtime no <h1>, então a fatia bate exatamente com o fonte.
    expect(gravado.htmlNoFonte).toBe('<h1 class="titulo">Olá</h1>')
    // Sobre o JSON SERIALIZADO INTEIRO — não só um campo — nunca o carimbo.
    expect(bruto).not.toContain('data-zk-id')

    expect(readFileSync(join(dir, '.zark-pincel', 'pendentes.md'), 'utf8')).toContain('põe um selo de novo no canto')
  })

  it('plural: dois pedidos em zkIds diferentes (0 e 4) resolvem linhas DIFERENTES e corretas, e o htmlNoFonte de cada um bate com o elemento certo', async () => {
    const ws = await conectar()
    const r1 = await trocar(ws, { type: 'handoff', ctx: ctxDe({ zkId: 0, seletor: '.titulo' }), pedido: 'pedido no h1' })
    const r2 = await trocar(ws, { type: 'handoff', ctx: ctxDe({ zkId: 4, seletor: '.card' }), pedido: 'pedido no card' })
    ws.close()

    const bruto1 = readFileSync(join(dir, r1.arquivo as string), 'utf8')
    const bruto2 = readFileSync(join(dir, r2.arquivo as string), 'utf8')
    const g1 = JSON.parse(bruto1)
    const g2 = JSON.parse(bruto2)
    expect(g1.linhaNoArquivo).toBe(23)
    expect(g2.linhaNoArquivo).toBe(27)
    expect(r1.arquivo).not.toBe(r2.arquivo)

    expect(g1.htmlNoFonte).toBe('<h1 class="titulo">Olá</h1>')
    expect(g2.htmlNoFonte).toBe('<div class="card">b</div>')
    expect(g1.htmlNoFonte).not.toBe(g2.htmlNoFonte)
    expect(bruto1).not.toContain('data-zk-id')
    expect(bruto2).not.toContain('data-zk-id')
  })

  /**
   * A segunda saída do handoff (pedido do dono depois de testar): além do
   * JSON na fila e da linha curta de referência, a resposta traz o PROMPT
   * COMPLETO em português, pronto pra colar em qualquer IA. As duas saídas
   * convivem — a referência gasta menos token pra quem usa Claude Code na
   * mesma pasta.
   */
  it('a resposta traz o PROMPT completo além da linha de referência, com a linha real do arquivo, o seletor, o XPath e o HTML do FONTE', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'handoff', ctx: ctxDe(), pedido: 'deixa o título maior no celular' })
    ws.close()

    expect(r.type).toBe('handoff-ok')
    const prompt = r.prompt as string
    expect(typeof prompt).toBe('string')

    expect(prompt).toContain('deixa o título maior no celular')
    expect(prompt).toContain('linha: 23')                       // a MESMA linha que o JSON grava
    expect(prompt).toContain('seletor CSS: .titulo')
    expect(prompt).toContain('/html[1]/body[1]/h1[1]')
    expect(prompt).toContain('<h1 class="titulo">Olá</h1>')     // HTML do ARQUIVO, não do DOM
    expect(prompt).toContain('index.html')
    expect(prompt).toContain('!important')                      // a instrução final de edição cirúrgica

    // O carimbo NUNCA vai junto — asserido sobre o prompt INTEIRO, não sobre
    // um campo. Mesma disciplina do JSON gravado.
    expect(prompt).not.toContain('data-zk-id')

    // e a saída antiga continua existindo, intacta
    expect(r.linha).toBe(`deixa o título maior no celular [](${r.arquivo as string})`)
    expect(existsSync(join(dir, r.arquivo as string))).toBe(true)
  })

  it('plural: dois pedidos em elementos diferentes produzem PROMPTS diferentes, cada um com a sua linha e o seu HTML', async () => {
    const ws = await conectar()
    const r1 = await trocar(ws, { type: 'handoff', ctx: ctxDe({ zkId: 0, seletor: '.titulo' }), pedido: 'pedido no h1' })
    const r2 = await trocar(ws, { type: 'handoff', ctx: ctxDe({ zkId: 4, seletor: '.card' }), pedido: 'pedido no card' })
    ws.close()

    const p1 = r1.prompt as string
    const p2 = r2.prompt as string
    expect(p1).not.toBe(p2)
    expect(p1).toContain('linha: 23')
    expect(p2).toContain('linha: 27')
    expect(p1).toContain('<h1 class="titulo">Olá</h1>')
    expect(p2).toContain('<div class="card">b</div>')
    expect(p2).not.toContain('linha: 23')
    expect(p1).not.toContain('data-zk-id')
    expect(p2).not.toContain('data-zk-id')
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
