/**
 * O CAMINHO DO NAVEGADOR, parte 2: depois que a rota de CSS passou a servir
 * `.css` de verdade, QUALQUER outro arquivo local do projeto — imagem, JS,
 * fonte — continuava recebendo o HTML carimbado como resposta. O usuário
 * abria o projeto e via a própria logo quebrada: mesma classe de defeito que
 * a rota de CSS já corrigiu (o navegador aplica algo que não é a página do
 * usuário), agora sobre imagem/script em vez de folha de estilo.
 *
 * A regra da rota continua sendo uma só: só é servido o que está DENTRO da
 * pasta do HTML, verificado com a MESMA disciplina de `css-sources.ts`
 * (`resolverCaminhoContido` — lexical + real, symlink e caixa incluídos).
 * Nenhum caminho vindo da URL é resolvido contra o disco sem essa checagem —
 * por isso o teste de travessia com socket cru abaixo.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { serve, type PincelServer } from '../../src/server/serve.js'

let raiz: string, dir: string, file: string, logo: string, logoEmSubpasta: string, script: string, server: PincelServer

// PNG real de 1x1 pixel (vermelho) — assinatura `0x89 0x50 0x4E 0x47`
// ("\x89PNG"), a prova de que o que voltou é o ARQUIVO, não texto disfarçado.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const LOGO_BYTES = Buffer.from(PNG_BASE64, 'base64')
const SCRIPT = 'console.log("oi")\n'
const SEGREDO_BYTES = Buffer.from('89504e470d0a1a0a', 'hex') // finge ser um PNG, mas está FORA da pasta

beforeEach(async () => {
  // Duas pastas: a do projeto (`dir`) e a de cima (`raiz`), onde mora o
  // arquivo que a travessia tentaria alcançar.
  raiz = mkdtempSync(join(tmpdir(), 'pincel-estatico-'))
  writeFileSync(join(raiz, 'fora.png'), SEGREDO_BYTES)

  dir = join(raiz, 'projeto')
  mkdirSync(dir)
  mkdirSync(join(dir, 'assets'))

  logo = join(dir, 'logo.png')
  logoEmSubpasta = join(dir, 'assets', 'logo.png')
  script = join(dir, 'script.js')
  file = join(dir, 'index.html')

  writeFileSync(logo, LOGO_BYTES)
  writeFileSync(logoEmSubpasta, LOGO_BYTES)
  writeFileSync(script, SCRIPT, 'utf8')
  writeFileSync(file, `<!doctype html>
<html><head><style>.a { color: red }</style></head><body>
<img src="logo.png">
<img src="assets/logo.png">
<script src="script.js"></script>
</body></html>
`, 'utf8')

  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(raiz, { recursive: true, force: true })
})

const pegar = async (caminho: string): Promise<{ tipo: string; bytes: Buffer }> => {
  const r = await fetch(`http://127.0.0.1:${server.port}${caminho}`)
  return { tipo: r.headers.get('content-type') ?? '', bytes: Buffer.from(await r.arrayBuffer()) }
}

/**
 * Pedido HTTP CRU — `fetch` normaliza `..` na URL antes de mandar, então ele
 * não consegue provar nada sobre travessia. Aqui a linha de pedido vai
 * exatamente como escrita, que é o que um cliente hostil faria.
 */
const pegarCru = (caminhoCru: string): Promise<Buffer> =>
  new Promise((res, rej) => {
    const socket = connect(server.port, '127.0.0.1', () => {
      socket.write(`GET ${caminhoCru} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    })
    const pedacos: Buffer[] = []
    socket.on('data', d => { pedacos.push(d) })
    socket.on('end', () => res(Buffer.concat(pedacos)))
    socket.on('error', rej)
  })

describe('serve — arquivos estáticos do projeto (imagem, JS, subpasta)', () => {
  it('GET de uma imagem local devolve os BYTES do arquivo, provado pela assinatura PNG', async () => {
    const { tipo, bytes } = await pegar('/logo.png')

    expect(tipo).toContain('image/png')
    // a prova é a ASSINATURA do PNG (0x89 0x50), não o tamanho
    expect(bytes[0]).toBe(0x89)
    expect(bytes[1]).toBe(0x50)
    expect(bytes.equals(LOGO_BYTES)).toBe(true)
  })

  it('GET de um .js local devolve o conteúdo com content-type de JavaScript', async () => {
    const { tipo, bytes } = await pegar('/script.js')

    expect(tipo).toContain('javascript')
    expect(bytes.toString('utf8')).toBe(SCRIPT)
  })

  it('arquivo numa SUBPASTA (assets/logo.png) é servido pelo mesmo caminho relativo do <img>', async () => {
    const { tipo, bytes } = await pegar('/assets/logo.png')

    expect(tipo).toContain('image/png')
    expect(bytes.equals(LOGO_BYTES)).toBe(true)
  })

  it('travessia (`/../fora.png`), com arquivo existindo FORA da pasta, não devolve o conteúdo de fora', async () => {
    const resposta = await pegarCru('/../fora.png')
    const texto = resposta.toString('latin1')

    expect(texto).not.toContain(SEGREDO_BYTES.toString('latin1'))
    // cai no comportamento de sempre: o HTML carimbado
    expect(texto).toContain('text/html')
  })

  it('regressão: GET de arquivo inexistente continua devolvendo o HTML carimbado', async () => {
    const { tipo, bytes } = await pegar('/nao-existe.png')

    expect(tipo).toContain('text/html')
    expect(bytes.toString('utf8')).toContain('__ZK_RULES')
  })

  it('GET do próprio HTML continua devolvendo o HTML carimbado, com o overlay', async () => {
    const { tipo, bytes } = await pegar('/index.html')

    expect(tipo).toContain('text/html')
    const texto = bytes.toString('utf8')
    expect(texto).toContain('__ZK_RULES')
    expect(texto).toContain('data-zk-id=')
  })

  it('regressão: `/__zk/state` continua JSON — a rota estática não roubou nenhuma rota que já existia', async () => {
    const { tipo, bytes } = await pegar('/__zk/state')

    expect(tipo).toContain('application/json')
    expect(JSON.parse(bytes.toString('utf8'))).toMatchObject({ file: 'index.html' })
  })
})
