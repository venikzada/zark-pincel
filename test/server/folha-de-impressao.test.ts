/**
 * CRÍTICO 1 do review final: o `media` do `<link>` era ignorado por completo.
 *
 * Reprodução do controlador, verificada por execução:
 *
 *     index.html: <link href="tela.css">
 *                 <link href="print.css" media="print">
 *     >>> findRule(.card) mora em: print.css
 *     >>> regras carimbadas: [".card|media=null|fonte=0", ".card|media=null|fonte=1"]
 *
 * A folha de impressão costuma ser a ÚLTIMA do `<head>` — ou seja, ela virava
 * a de maior `ordem`: a que `findRule` aponta como governante e a que recebe
 * toda regra nova de nível 3. O painel mostrava a cor do CSS de impressão como
 * se fosse a da tela; o usuário editava; a ferramenta respondia `ok`, fazia
 * commit, e a tela não mudava — o CSS de impressão dele é que foi sujado.
 *
 * A correção EXCLUI a folha da edição (ela vira `ignorada`, motivo
 * `nao-e-para-tela`), em vez de carimbar as regras dela com o media certo:
 * o carimbo não sabe compor "media do <link>" com "@media de dentro da folha",
 * e uma regra carimbada com media `print` ficaria visível no painel de uma
 * ferramenta que só edita o que está na tela. Excluída, ela continua sendo
 * SERVIDA ao navegador (a página imprime igual) e vira uma frase honesta na
 * faixa: "essa folha não vale pra tela".
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import WebSocket from 'ws'
import { load } from '../../src/server/load.js'
import { descobrirFontes, ehParaTela } from '../../src/server/css-sources.js'
import { findRule } from '../../src/server/convention.js'
import { fonteDaRegra } from '../../src/server/load.js'
import { decide, folhaParaRegraNova, type PatchRequest } from '../../src/server/policy.js'
import { stamp } from '../../src/server/stamp.js'
import { serve, type PincelServer } from '../../src/server/serve.js'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'

let dir = ''
let server: PincelServer | null = null
afterEach(async () => {
  await server?.close()
  server = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

const CSS_TELA = '.card {\n  color: rebeccapurple;\n}\n'
const CSS_PRINT = '.card {\n  color: black;\n}\n'

/** O projeto da reprodução: a folha de tela primeiro, a de impressão DEPOIS. */
function projeto(mediaDoSegundo = 'print'): { html: string; tela: string; print: string } {
  dir = mkdtempSync(join(tmpdir(), 'impressao-'))
  const tela = join(dir, 'tela.css')
  const print = join(dir, 'print.css')
  const html = join(dir, 'index.html')
  writeFileSync(tela, CSS_TELA, 'utf8')
  writeFileSync(print, CSS_PRINT, 'utf8')
  writeFileSync(html, `<html><head>
<link rel="stylesheet" href="tela.css">
<link rel="stylesheet" href="print.css" media="${mediaDoSegundo}">
</head><body><div class="card">oi</div></body></html>
`, 'utf8')
  return { html: realpathSync(html), tela: realpathSync(tela), print: realpathSync(print) }
}

describe('ehParaTela — quem vale para a tela', () => {
  it('sem atributo, vazio, `all` e `screen` são folhas de tela', () => {
    expect(ehParaTela(undefined)).toBe(true)
    expect(ehParaTela('')).toBe(true)
    expect(ehParaTela('   ')).toBe(true)
    expect(ehParaTela('all')).toBe(true)
    expect(ehParaTela('screen')).toBe(true)
    expect(ehParaTela('  SCREEN  ')).toBe(true)
  })

  it('`print` não é; `screen, print` é (o navegador aplica na tela)', () => {
    expect(ehParaTela('print')).toBe(false)
    expect(ehParaTela('screen, print')).toBe(true)
    expect(ehParaTela('print, screen')).toBe(true)
  })

  it('media dimensional fica de fora: a folha só vale DENTRO da condição, e o carimbo diria que vale sempre', () => {
    expect(ehParaTela('(max-width: 600px)')).toBe(false)
    expect(ehParaTela('screen and (max-width: 600px)')).toBe(false)
  })

  /**
   * `only` é ruído sintático do CSS2 (existe só pra esconder a query de
   * navegador antigo) e `not print` vale pra tudo menos impressão — as duas
   * são folha de TELA. Excluí-las já era ruim; a barra ainda dizia ao usuário
   * "não vale pra tela", que é falso pra elas. A causa errada é o defeito.
   */
  it('`only screen`, `only all` e `not print` são folhas de tela', () => {
    expect(ehParaTela('only screen')).toBe(true)
    expect(ehParaTela('ONLY  SCREEN')).toBe(true)
    expect(ehParaTela('only all')).toBe(true)
    expect(ehParaTela('not print')).toBe(true)
    expect(ehParaTela('print, only screen')).toBe(true)
  })

  it('`not screen`, `not all` e `only print` continuam de fora', () => {
    expect(ehParaTela('not screen')).toBe(false)
    expect(ehParaTela('not all')).toBe(false)
    expect(ehParaTela('only print')).toBe(false)
    // e `only` não afrouxa o caso dimensional
    expect(ehParaTela('only screen and (max-width: 600px)')).toBe(false)
  })
})

describe('CRÍTICO 1 — <link media="print"> não é folha de edição', () => {
  it('a folha de impressão NÃO vira fonte: ela sai como ignorada, com o motivo próprio', () => {
    const { html, tela } = projeto()
    const ctx = load(html)

    expect(ctx.fontes).toHaveLength(1)
    expect(ctx.fontes[0]!.arquivo).toBe(tela)
    expect(ctx.ignoradas).toEqual([{ href: 'print.css', motivo: 'nao-e-para-tela' }])
  })

  it('findRule(.card) mora em tela.css — a reprodução do controlador, invertida', () => {
    const { html, tela } = projeto()
    const ctx = load(html)

    const regra = findRule(ctx, '.card', null)
    expect(regra).not.toBeNull()
    // o valor prova de qual arquivo veio, sem depender de caminho
    expect(regra!.nodes.map(n => n.toString())).toContain('color: rebeccapurple')
    expect(fonteDaRegra(ctx, regra!)!.arquivo).toBe(tela)
  })

  it('as regras da folha de impressão NÃO são carimbadas — nem como base, nem de jeito nenhum', () => {
    const { html } = projeto()
    const ctx = load(html)
    const s = stamp(ctx, '/* noop */')

    const carimbadas = s.rules.map(r => `${r.selector}|media=${r.media}|fonte=${r.fonte}`)
    expect(carimbadas).toEqual(['.card|media=null|fonte=0'])
    // e o valor que vai pro cliente é o da TELA
    expect(s.rules[0]!.values?.color).toBe('rebeccapurple')
    // a faixa conta a folha invisível em vez de fingir que ela não existe
    expect(s.ignoradas).toEqual({ 'nao-e-para-tela': 1 })
    expect(s.arquivosIgnorados).toEqual({ 'nao-e-para-tela': ['print.css'] })
  })

  it('a folha de impressão não recebe regra NOVA — mesmo sendo a última do documento', () => {
    const { html, tela } = projeto()
    const ctx = load(html)

    expect(folhaParaRegraNova(ctx)!.arquivo).toBe(tela)

    const req: PatchRequest = {
      kind: 'style', selector: '.novo', prop: 'color', value: 'red',
      media: null, targetSelector: '.novo', zkId: 0,
    }
    const d = decide(ctx, req)
    expect(d.level).toBe(3)
  })

  it('media="screen" e media="all" continuam sendo folhas normais', () => {
    for (const valor of ['screen', 'all', 'screen, print']) {
      const { html } = projeto(valor)
      const ctx = load(html)
      expect(ctx.fontes, `media="${valor}"`).toHaveLength(2)
      expect(ctx.ignoradas, `media="${valor}"`).toEqual([])
      // e aí sim a de ordem maior (a segunda) é a que governa
      expect(basename(fonteDaRegra(ctx, findRule(ctx, '.card', null)!)!.arquivo)).toBe('print.css')
      rmSync(dir, { recursive: true, force: true })
      dir = ''
    }
  })

  it('media="only screen", "only all" e "not print" viram folhas normais de edição', () => {
    for (const valor of ['only screen', 'only all', 'not print']) {
      const { html } = projeto(valor)
      const ctx = load(html)
      expect(ctx.fontes, `media="${valor}"`).toHaveLength(2)
      expect(ctx.ignoradas, `media="${valor}"`).toEqual([])
      rmSync(dir, { recursive: true, force: true })
      dir = ''
    }
  })

  it('<style media="print"> tem o mesmo tratamento do <link> — é a mesma pergunta', () => {
    const html = `<html><head>
<style>.card { color: rebeccapurple; }</style>
<style media="print">.card { color: black; }</style>
</head><body><div class="card">oi</div></body></html>`
    const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
    const { fontes, ignoradas } = descobrirFontes(doc, html, join(tmpdir(), 'nao-existe', 'index.html'))

    expect(fontes).toHaveLength(1)
    expect(ignoradas).toEqual([{ href: '<style media="print">', motivo: 'nao-e-para-tela' }])
  })
})

describe('CRÍTICO 1 — ponta a ponta: a edição cai em tela.css e print.css fica intacto', () => {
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

  it('editar `.card` grava em tela.css; print.css continua byte a byte o original', async () => {
    const { html, tela, print } = projeto()
    server = await serve({ file: html, overlayScript: '/* noop */', useGit: false })

    const sha = (JSON.parse(
      await (await fetch(`http://localhost:${server.port}/__zk/state`)).text(),
    ) as { sha: string }).sha

    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha,
      req: {
        kind: 'style', selector: '.card', prop: 'color', value: 'green',
        media: null, targetSelector: '.card', zkId: 0,
      },
    })
    ws.close()

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)
    expect(readFileSync(tela, 'utf8')).toContain('color: green')
    expect(readFileSync(print, 'utf8')).toBe(CSS_PRINT)
  })

  /**
   * A folha de impressão era VIGIADA (entrava em `ctx.vigiadas` com
   * `existe: true`), e `conferirArquivosNoDisco` transforma qualquer mudança
   * de existência em `conflict`. Resultado: apagar o `print.css` fazia toda
   * gravação numa folha de TELA responder "o arquivo mudou, recarregue" —
   * sobre um arquivo que a decisão nem consultou. Isso contradizia o critério
   * escrito no próprio código, que deixa `fora-da-pasta` e `remota` de fora da
   * vigilância justamente por não mudarem a cascata da tela.
   */
  it('apagar a folha de impressão NÃO impede a gravação numa folha de tela', async () => {
    const { html, tela, print } = projeto()
    server = await serve({ file: html, overlayScript: '/* noop */', useGit: false })

    const sha = (JSON.parse(
      await (await fetch(`http://localhost:${server.port}/__zk/state`)).text(),
    ) as { sha: string }).sha

    rmSync(print)

    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha,
      req: {
        kind: 'style', selector: '.card', prop: 'color', value: 'green',
        media: null, targetSelector: '.card', zkId: 0,
      },
    })
    ws.close()

    expect(r.type).toBe('ok')
    expect(readFileSync(tela, 'utf8')).toContain('color: green')
  })

  it('e a folha de impressão continua SERVIDA ao navegador — a página imprime igual', async () => {
    const { html } = projeto()
    server = await serve({ file: html, overlayScript: '/* noop */', useGit: false })

    const resposta = await fetch(`http://localhost:${server.port}/print.css`)
    expect(resposta.headers.get('content-type')).toContain('text/css')
    expect(await resposta.text()).toBe(CSS_PRINT)
  })
})
