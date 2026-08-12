import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'

/**
 * CRÍTICO (review pós-Task 3, reprovada — confirmado por execução pelo
 * controlador). `detectConvention` passou a devolver `@media` de QUALQUER
 * fonte do documento, mas `ensureMedia` (apply.ts, nível 3 da política)
 * escolhia a âncora sem checar de qual fonte o nó vinha, e sempre escrevia
 * na fonte de compatibilidade (o HTML) — offsets do postcss são relativos
 * ao TEXTO de cada fonte, nunca globais, então somar a base do HTML ao
 * offset de um `@media` de `components.css` aponta pra uma posição sem
 * sentido dentro do HTML.
 *
 * Reproduzido pelo controlador: HTML sem NENHUM `@media`, `components.css`
 * com um único `@media (max-width: 500px)`, e um pedido de nível 3 (regra
 * nova) num breakpoint que ainda não existe (400px). O servidor respondia
 * `ok` e a marcação saía com uma `}` injetada DENTRO do atributo `class`.
 *
 * A correção (`Breakpoint.fonte` em convention.ts + filtro em
 * `ensureMedia`) faz este cenário RECUSAR em vez de corromper — é a mesma
 * disciplina de "recusa honesta em vez de sucesso falso" da guarda anterior
 * (`recusarSeForaDoHtml`), só que aqui o risco era pior: não só mentir
 * sobre ter salvo, mas gravar lixo estrutural no arquivo do usuário.
 */

let dir: string, file: string, css: string, server: PincelServer

const HTML_ORIGINAL = `<html><head>
<link rel="stylesheet" href="components.css">
<style>.titulo { font-size: 20px; }</style>
</head><body><div class="card"><h1 class="titulo">Oi</h1></div></body></html>
`
const CSS_ORIGINAL = '@media (max-width: 500px) { .card { padding: 8px; } }\n'

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-serve-media-fonte-'))
  css = join(dir, 'components.css')
  file = join(dir, 'index.html')
  writeFileSync(css, CSS_ORIGINAL, 'utf8')
  writeFileSync(file, HTML_ORIGINAL, 'utf8')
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

describe('CRÍTICO: ensureMedia não pode pegar emprestado @media de outra fonte como âncora', () => {
  it('@media só na folha EXTERNA + nível 3 pedindo breakpoint novo — recusa em vez de corromper o HTML', async () => {
    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: {
        kind: 'style', selector: '.titulo', prop: 'font-size', value: '18px',
        media: '(max-width: 400px)', targetSelector: '.titulo', zkId: 1,
      },
    })
    ws.close()

    // a resposta NÃO pode ser `ok` — sem @media no HTML pra ancorar, a
    // ferramenta recusa em vez de escrever o offset de outra fonte.
    expect(r.type).toBe('error')

    const htmlDepois = readFileSync(file, 'utf8')

    // asserção ESTRUTURAL, não só sobre o CSS: o elemento sobrevive intacto.
    expect(htmlDepois).toContain('<h1 class="titulo">Oi</h1>')
    // nenhuma chave de CSS pode aparecer DENTRO de uma tag HTML — é a
    // assinatura exata da corrupção que o controlador reproduziu.
    const tags = htmlDepois.match(/<[a-zA-Z][^>]*>/g) ?? []
    for (const tag of tags) expect(tag).not.toMatch(/[{}]/)

    // e, como a operação foi RECUSADA (não meia-aplicada), os dois arquivos
    // ficam byte a byte intocados.
    expect(htmlDepois).toBe(HTML_ORIGINAL)
    expect(readFileSync(css, 'utf8')).toBe(CSS_ORIGINAL)
  })
})
