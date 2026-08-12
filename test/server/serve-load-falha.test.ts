import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'

/**
 * O `load()` que roda DEPOIS de uma gravação bem-sucedida não pode nem
 * responder `error` (a edição já está no disco — o cliente pensaria que
 * falhou) nem subir (não há `catch` acima do listener de `message`: a exceção
 * mataria o processo e levaria junto a pilha de desfazer, que só vive em
 * memória).
 *
 * O primeiro teste provoca a falha DE VERDADE, sem simular nada: um agente
 * externo reescreve o HTML apontando para um `estilo.css` que ele ainda não
 * escreveu — o documento fica sem NENHUMA folha legível, e o `load()` do
 * caminho de conflito, que roda dentro de um `catch`, é o que lança. (Um HTML
 * sem `<style>` mas com `.css` local válido abre normalmente desde o M5 —
 * não serve mais para provocar a falha.)
 *
 * O segundo cobre o outro `load()`, o do caminho de EDIÇÃO. Depois da
 * correção da leitura por folha, nenhuma entrada realista faz aquele `load`
 * específico estourar (é o mesmo arquivo que acabou de ser gravado, com o
 * mesmo `<style>`), então a falha é INJETADA no seam exato que o servidor
 * tem que defender. O que está sendo exercitado é o código real do
 * `serve.ts`: a resposta que ele manda e o fato de ele continuar de pé.
 */
const injecao = vi.hoisted(() => ({ falharNoProximoLoad: false }))

vi.mock('../../src/server/load.js', async () => {
  const real = await vi.importActual<typeof import('../../src/server/load.js')>('../../src/server/load.js')
  return {
    ...real,
    load: (arquivo: string) => {
      if (injecao.falharNoProximoLoad) {
        injecao.falharNoProximoLoad = false
        throw new Error('folha ilegível no instante da releitura')
      }
      return real.load(arquivo)
    },
  }
})

// `vi.mock` é içado acima dos imports: o `serve` abaixo já enxerga o load acima.
import { serve, type PincelServer } from '../../src/server/serve.js'

const HTML = `<!doctype html>
<html><head><style>
.titulo { font-size: 20px; }
</style></head>
<body><h1 class="titulo">Oi</h1></body></html>
`

/**
 * O mesmo documento no MEIO de um agente mover o CSS para um arquivo
 * externo: o `<link>` já está lá, o `estilo.css` ainda não. Sem `<style>` e
 * sem folha legível, `load()` deste documento LANÇA.
 */
const HTML_SEM_STYLE = `<!doctype html>
<html><head><link rel="stylesheet" href="estilo.css"></head>
<body><h1 class="titulo">Oi</h1></body></html>
`

let servidor: PincelServer | null = null
let dir = ''

afterEach(async () => {
  injecao.falharNoProximoLoad = false
  await servidor?.close()
  servidor = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

async function abrir(): Promise<{ ws: WebSocket; arquivo: string }> {
  dir = mkdtempSync(join(tmpdir(), 'pincel-load-falha-'))
  const arquivo = join(dir, 'index.html')
  writeFileSync(arquivo, HTML, 'utf8')
  servidor = await serve({ file: arquivo, overlayScript: '', useGit: false })
  const ws = new WebSocket(`ws://127.0.0.1:${servidor.port}`)
  await new Promise(res => ws.once('open', res))
  return { ws, arquivo }
}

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

const shaAtual = async (): Promise<string> => {
  const r = await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`)
  return ((await r.json()) as { sha: string }).sha
}

describe('um load() que estoura não pode derrubar o servidor', () => {
  it('conflito + documento que não abre mais: responde conflict, continua de pé e volta a gravar quando o disco melhora', async () => {
    const { ws, arquivo } = await abrir()

    const ok = await trocar(ws, editar(await shaAtual(), '24px'))
    expect(ok.type).toBe('ok')

    // O agente externo reescreve o arquivo apontando para um estilo.css que
    // ainda não existe: o documento fica sem NENHUMA folha editável, e um
    // `load()` dele LANÇA.
    writeFileSync(arquivo, HTML_SEM_STYLE, 'utf8')

    // O sha do cliente ainda é o da gravação anterior: passa a checagem
    // inicial contra `ctx.sha`, e é a conferência dos arquivos no DISCO que
    // descobre o conflito. O `load()` do `catch` é o que estoura — sem `try`
    // próprio, a exceção escaparia do listener e mataria o processo aqui.
    const conflito = await trocar(ws, editar(String(ok.sha), '30px'))
    expect(conflito.type).toBe('conflict')

    // de pé: o HTTP ainda responde
    expect((await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`)).status).toBe(200)

    // e volta a funcionar sozinho quando o disco volta a um documento válido
    writeFileSync(arquivo, HTML, 'utf8')
    const aindaConflito = await trocar(ws, editar(String(ok.sha), '30px'))
    expect(aindaConflito.type).toBe('conflict') // ctx recarregado nesta passada

    const okDepois = await trocar(ws, editar(await shaAtual(), '30px'))
    expect(okDepois.type).toBe('ok')
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 30px;')

    ws.close()
  })

  it('gravação bem-sucedida + load que estoura na releitura: o cliente recebe ok, não error — e a próxima mensagem é respondida', async () => {
    const { ws, arquivo } = await abrir()

    injecao.falharNoProximoLoad = true
    const r = await trocar(ws, editar(await shaAtual(), '24px'))

    // a edição está no disco: responder `error` seria mentir para o cliente
    expect(r.type).toBe('ok')
    expect(readFileSync(arquivo, 'utf8')).toContain('font-size: 24px;')
    // e o passo entrou na pilha de desfazer, que morreria com o processo
    expect(r.podeDesfazer).toBe(true)

    // vivo: a próxima mensagem é respondida. O `ctx` ficou velho (o load
    // falhou), então o sha novo do cliente não bate com ele e esta cai em
    // `conflict` — recuperável, ao contrário de um processo morto.
    const seguinte = await trocar(ws, editar(String(r.sha), '30px'))
    expect(seguinte.type).toBe('conflict')
    expect((await fetch(`http://127.0.0.1:${servidor!.port}/__zk/state`)).status).toBe(200)

    ws.close()
  })
})
