/**
 * O CAMINHO DO NAVEGADOR: o servidor precisa entregar as folhas `.css` do
 * documento como CSS de verdade.
 *
 * Antes disto, QUALQUER URL que não fosse `/__zk/state` respondia o HTML
 * carimbado com `content-type: text/html` — inclusive `/components.css`. Em
 * standards mode o Chrome recusa aplicar uma folha servida como `text/html`,
 * então a página abria SEM ESTILO: o usuário editava clicando num layout que
 * não é o dele, e o passo A+/A- escalava a notação do autor pelo computado
 * PADRÃO do navegador, gravando um número que ninguém pediu.
 *
 * A regra da rota é uma só: só é servido o que a DESCOBERTA já aceitou como
 * folha deste documento (`ctx.fontes`). Nenhum caminho vindo da URL é
 * resolvido contra o disco — por isso os testes de travessia abaixo.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { serve, type PincelServer } from '../../src/server/serve.js'

let raiz: string, dir: string, file: string, css: string, cssEmSubpasta: string, server: PincelServer

const CSS_COMPONENTS = '.card {\n  padding: 24px;\n}\n'
const CSS_TEMA = '.tema {\n  color: #123456;\n}\n'
const SEGREDO = 'isto está FORA da pasta do HTML e nunca pode sair pela rota de CSS'

beforeEach(async () => {
  // Duas pastas: a do projeto (`dir`) e a de cima (`raiz`), onde mora o
  // arquivo que a travessia tentaria alcançar.
  raiz = mkdtempSync(join(tmpdir(), 'pincel-css-estatico-'))
  writeFileSync(join(raiz, 'segredo.txt'), SEGREDO, 'utf8')

  dir = join(raiz, 'projeto')
  mkdirSync(dir)
  mkdirSync(join(dir, 'css'))

  css = join(dir, 'components.css')
  cssEmSubpasta = join(dir, 'css', 'tema.css')
  file = join(dir, 'index.html')

  writeFileSync(css, CSS_COMPONENTS, 'utf8')
  writeFileSync(cssEmSubpasta, CSS_TEMA, 'utf8')
  writeFileSync(file, `<!doctype html>
<html><head>
<link rel="stylesheet" href="https://cdn.exemplo/remota.css">
<link rel="stylesheet" href="components.css">
<link rel="stylesheet" href="css/tema.css">
</head><body><div class="card">a</div></body></html>
`, 'utf8')

  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(raiz, { recursive: true, force: true })
})

const pegar = async (caminho: string): Promise<{ tipo: string; corpo: string }> => {
  const r = await fetch(`http://127.0.0.1:${server.port}${caminho}`)
  return { tipo: r.headers.get('content-type') ?? '', corpo: await r.text() }
}

/**
 * Pedido HTTP CRU — `fetch` normaliza `..` na URL antes de mandar, então ele
 * não consegue provar nada sobre travessia. Aqui a linha de pedido vai
 * exatamente como escrita, que é o que um cliente hostil faria.
 */
const pegarCru = (caminhoCru: string): Promise<string> =>
  new Promise((res, rej) => {
    const socket = connect(server.port, '127.0.0.1', () => {
      socket.write(`GET ${caminhoCru} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    })
    let resposta = ''
    socket.setEncoding('utf8')
    socket.on('data', d => { resposta += d })
    socket.on('end', () => res(resposta))
    socket.on('error', rej)
  })

describe('serve — as folhas do documento são servidas como CSS', () => {
  it('GET do caminho de uma folha externa devolve o CSS com content-type text/css', async () => {
    const { tipo, corpo } = await pegar('/components.css')

    expect(tipo).toContain('text/css')
    expect(corpo).toBe(CSS_COMPONENTS)
    // e nada do carimbo do servidor vazou pra dentro da folha
    expect(corpo).not.toContain('__ZK_RULES')
    expect(corpo).not.toContain('<!doctype html>')
  })

  it('folha numa SUBPASTA é servida pelo mesmo caminho relativo que o <link> usa', async () => {
    const { tipo, corpo } = await pegar('/css/tema.css')

    expect(tipo).toContain('text/css')
    expect(corpo).toBe(CSS_TEMA)
  })

  it('`?v=2` (cache-busting) no pedido continua achando a folha — é o mesmo arquivo no disco', async () => {
    const { tipo, corpo } = await pegar('/components.css?v=2')

    expect(tipo).toContain('text/css')
    expect(corpo).toBe(CSS_COMPONENTS)
  })

  it('regressão: URL que não é fonte nenhuma continua devolvendo o HTML carimbado', async () => {
    for (const caminho of ['/', '/qualquer-coisa', '/nao-existe.css']) {
      const { tipo, corpo } = await pegar(caminho)
      expect(tipo, caminho).toContain('text/html')
      expect(corpo, caminho).toContain('__ZK_RULES')
      expect(corpo, caminho).toContain('data-zk-id=')
    }
  })

  it('a folha REMOTA não vira rota local — o href dela não abre nada aqui', async () => {
    const { tipo } = await pegar('/remota.css')
    expect(tipo).toContain('text/html')
  })

  it('travessia (`/../segredo.txt`) não devolve conteúdo de fora da pasta', async () => {
    const resposta = await pegarCru('/../segredo.txt')

    expect(resposta).not.toContain(SEGREDO)
    // cai no comportamento de sempre: o HTML carimbado
    expect(resposta).toContain('text/html')
  })

  it('travessia PERCENT-ENCODED (`/%2e%2e/segredo.txt`) também não devolve nada de fora', async () => {
    const resposta = await pegarCru('/%2e%2e/segredo.txt')

    expect(resposta).not.toContain(SEGREDO)
    expect(resposta).toContain('text/html')
  })

  it('travessia mais funda, saindo por dentro da subpasta, também não passa', async () => {
    const resposta = await pegarCru('/css/../../segredo.txt')

    expect(resposta).not.toContain(SEGREDO)
    expect(resposta).toContain('text/html')
  })

  it('`/__zk/state` continua sendo JSON — a rota de CSS não roubou nenhuma rota que já existia', async () => {
    const { tipo, corpo } = await pegar('/__zk/state')

    expect(tipo).toContain('application/json')
    expect(JSON.parse(corpo)).toMatchObject({ file: 'index.html' })
  })
})
