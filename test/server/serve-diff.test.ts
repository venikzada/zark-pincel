/**
 * "Ver alterações": a evidência concreta de que a edição foi pro disco. A
 * ferramenta já grava a cada edição — um botão "salvar" seria mentira, não
 * haveria nada pendente. O que faltava era PROVA, e a prova é o `git diff` do
 * arquivo desde o commit em que a sessão começou.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'
import { initRepo } from '../../src/server/git.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

let dir: string, file: string, server: PincelServer | null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-diff-'))
  file = join(dir, 'index.html')
  copyFileSync(fixture('minimo.html'), file)
  server = null
})
afterEach(async () => {
  await server?.close()
  rmSync(dir, { recursive: true, force: true })
})

const conectar = () =>
  new Promise<WebSocket>(res => {
    const ws = new WebSocket(`ws://localhost:${server!.port}`)
    ws.on('open', () => res(ws))
  })

const trocar = (ws: WebSocket, msg: unknown) =>
  new Promise<Record<string, unknown>>(res => {
    ws.once('message', d => res(JSON.parse(String(d))))
    ws.send(JSON.stringify(msg))
  })

const shaAtual = async (): Promise<string> =>
  JSON.parse(await (await fetch(`http://localhost:${server!.port}/__zk/state`)).text()).sha

const patchDeFontSize = (sha: string, value: string) => ({
  type: 'patch', sha,
  req: { kind: 'style', selector: '.titulo', prop: 'font-size', value, media: null, targetSelector: '.titulo', zkId: 0 },
})

describe('mensagem `diff` — com git ligado', () => {
  beforeEach(async () => {
    initRepo(dir)
    server = await serve({ file, overlayScript: '/* noop */' })
  })

  it('sem nenhuma edição ainda, responde que não há alteração — em vez de um campo vazio sem explicação', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'diff' })
    ws.close()

    expect(r.type).toBe('diff-ok')
    expect(r.git).toBe(true)
    expect(r.texto).toContain('nenhuma alteração em index.html')
  })

  it('depois de uma edição, devolve o DIFF REAL do arquivo — com a linha que saiu e a que entrou', async () => {
    const ws = await conectar()
    const ok = await trocar(ws, patchDeFontSize(await shaAtual(), '34px'))
    expect(ok.type).toBe('ok')

    // pré-condição: a edição está MESMO no disco (senão o teste provaria uma
    // ausência trivial — um diff vazio de um arquivo nunca editado).
    expect(readFileSync(file, 'utf8')).toContain('font-size: 34px;')

    const r = await trocar(ws, { type: 'diff' })
    ws.close()

    expect(r.type).toBe('diff-ok')
    expect(r.git).toBe(true)
    const texto = r.texto as string
    expect(texto).toContain('index.html')
    expect(texto).toContain('-      font-size: clamp(2rem, 5vw, 4rem);')   // o que saiu
    expect(texto).toContain('+      font-size: 34px;')                     // o que entrou
  })

  /**
   * O caso que exige comparar com a marca d'água da SESSÃO em vez de um
   * `git diff` seco: com o git ligado cada edição já vira commit, então a
   * árvore de trabalho está sempre limpa. Duas edições seguidas precisam
   * aparecer JUNTAS, acumuladas desde o início da sessão.
   */
  it('plural: DUAS edições aparecem acumuladas no mesmo diff, apesar de cada uma já ter virado commit', async () => {
    const ws = await conectar()
    await trocar(ws, patchDeFontSize(await shaAtual(), '34px'))
    const segunda = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: { kind: 'style', selector: '.card', prop: 'border-color', value: 'var(--lava)', media: null, targetSelector: '.card', zkId: 3 },
      confirmMultiple: true,
    })
    expect(segunda.type).toBe('ok')

    const r = await trocar(ws, { type: 'diff' })
    ws.close()

    const texto = r.texto as string
    expect(texto).toContain('+      font-size: 34px;')     // primeira edição
    expect(texto).toContain('border-color')                // segunda edição
  })
})

/**
 * O CENÁRIO-BANDEIRA desta parte 2: o HTML não tem `<style>` nenhum, o CSS
 * vive num `.css` separado, e a edição cai INTEIRA nesse arquivo. Enquanto
 * "Ver alterações" perguntava o diff só do HTML, ele respondia "nenhuma
 * alteração em index.html" logo depois de uma gravação que ESTÁ no disco — a
 * ferramenta desmentindo a própria evidência que este botão existe pra dar.
 */
describe('mensagem `diff` — quando a edição cai inteira numa folha externa', () => {
  let css: string

  beforeEach(async () => {
    css = join(dir, 'components.css')
    writeFileSync(css, '.card { padding: 8px; }\n', 'utf8')
    writeFileSync(file, `<!doctype html>
<html><head>
<link rel="stylesheet" href="components.css">
</head><body><div class="card">a</div></body></html>
`, 'utf8')
    initRepo(dir)
    server = await serve({ file, overlayScript: '/* noop */' })
  })

  it('sem nenhuma edição, a frase nomeia TODOS os arquivos da sessão — não só o HTML', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'diff' })
    ws.close()

    expect(r.type).toBe('diff-ok')
    expect(r.texto).toBe('nenhuma alteração em index.html, components.css desde que esta sessão começou.')
  })

  it('editar só o `.css` externo e pedir "Ver alterações" mostra a mudança DO `.css`', async () => {
    const htmlAntes = readFileSync(file, 'utf8')
    const ws = await conectar()
    const ok = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: { kind: 'style', selector: '.card', prop: 'padding', value: '16px', media: null, targetSelector: '.card', zkId: 0 },
    })
    expect(ok.type).toBe('ok')

    // pré-condições: a edição foi pro `.css` e o HTML não foi tocado — sem
    // isto o teste provaria uma ausência trivial.
    expect(readFileSync(css, 'utf8')).toBe('.card { padding: 16px; }\n')
    expect(readFileSync(file, 'utf8')).toBe(htmlAntes)

    const r = await trocar(ws, { type: 'diff' })
    ws.close()

    expect(r.type).toBe('diff-ok')
    expect(r.git).toBe(true)
    const texto = r.texto as string
    expect(texto).toContain('components.css')
    expect(texto).toContain('-.card { padding: 8px; }')    // o que saiu
    expect(texto).toContain('+.card { padding: 16px; }')   // o que entrou
    // e nunca a frase de "não mudou nada"
    expect(texto).not.toContain('nenhuma alteração')
  })
})

describe('mensagem `diff` — com git desligado', () => {
  beforeEach(async () => {
    server = await serve({ file, overlayScript: '/* noop */', useGit: false })
  })

  it('explica que não há histórico e sugere ligar — nunca finge que devolveu um diff', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'diff' })
    ws.close()

    expect(r.type).toBe('diff-ok')
    expect(r.git).toBe(false)
    const texto = r.texto as string
    expect(texto).toContain('git está desligado')
    expect(texto).toContain('git init')
    // e não mente sobre a gravação: o arquivo foi escrito do mesmo jeito
    expect(texto).toContain('gravadas no arquivo')
  })
})

describe('a guarda da mensagem `diff` não afrouxa as que já existiam', () => {
  beforeEach(async () => {
    server = await serve({ file, overlayScript: '/* noop */', useGit: false })
  })

  it('`{type:"diff"}` é aceita pela guarda própria', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'diff' })
    ws.close()
    expect(r.type).toBe('diff-ok')
  })

  it('patch malformado continua recusado (a guarda de patch não foi relaxada)', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'patch', sha: 'x' })
    ws.close()
    expect(r.type).toBe('error')
  })

  it('mensagem de tipo desconhecido continua recusada — `diff` não virou um curinga', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'diffzinho' })
    ws.close()
    expect(r.type).toBe('error')
  })

  it('handoff com ctx inválido continua recusado', async () => {
    const ws = await conectar()
    const r = await trocar(ws, { type: 'handoff', ctx: { seletor: '.titulo' }, pedido: 'x' })
    ws.close()
    expect(r.type).toBe('error')
  })
})
