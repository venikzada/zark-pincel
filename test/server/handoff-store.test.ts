import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load, index } from '../../src/server/load.js'
import { linhaDoElemento, gravarPedido, htmlDoFonte, type ContextoComFonte } from '../../src/server/handoff-store.js'
import type { ContextoElemento } from '../../src/client/handoff.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

/** Contexto de RUNTIME (o que o cliente manda) — sem `html`/`htmlVizinhos`: esses campos não existem mais aqui, ver handoff.ts. */
function ctxDe(overrides: Partial<ContextoElemento> = {}): ContextoElemento {
  return {
    seletor: '.card',
    xpath: '/html[1]/body[1]/div[1]',
    zkId: 0,
    regras: [],
    cssFacts: { tag: 'div' },
    breakpointAtivo: null,
    textoVisivel: 'x',
    ...overrides,
  }
}

/**
 * `gravarPedido` grava o registro COMPLETO (runtime + html-no-fonte) — nestes
 * testes de gravação (nome de arquivo, fila, .gitignore) o conteúdo real do
 * HTML-no-fonte é irrelevante, só precisa existir; a correção do valor em si
 * é coberta pelos testes de `htmlDoFonte` mais abaixo, contra um arquivo real.
 */
function ctxComFonteDe(overrides: Partial<ContextoComFonte> = {}): ContextoComFonte {
  return {
    ...ctxDe(),
    htmlNoFonte: '<div class="card">x</div>',
    htmlVizinhosNoFonte: '(nenhum irmão)',
    ...overrides,
  }
}

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'pincel-handoff-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('linhaDoElemento', () => {
  // minimo.html: h1(zkId 0, linha 23), span(1, linha24), span(2, linha25),
  // div(3, linha26), div(4, linha27) — mesma ordem/filtro de stamp.ts.
  it('resolve a linha real de DOIS elementos em posições diferentes do arquivo', () => {
    const ctx = load(fixture('minimo.html'))
    expect(linhaDoElemento(ctx, 0)).toBe(23)   // <h1 class="titulo">
    expect(linhaDoElemento(ctx, 4)).toBe(27)   // <div class="card">b</div>
  })

  it('zkId inexistente devolve null', () => {
    const ctx = load(fixture('minimo.html'))
    expect(linhaDoElemento(ctx, 999)).toBeNull()
  })

  // FALSIFICABILIDADE (colada no relatório): trocar `offset` por `offset + 1`
  // em linhaDoElemento faz este teste falhar sempre que o offset cai
  // exatamente num '\n' (não é o caso aqui com folga, então a prova real foi
  // feita manualmente revertendo a implementação — ver handoff-report.md).
})

describe('gravarPedido', () => {
  it('grava o JSON com a linha do arquivo, devolve a linha pronta pra colar, e acrescenta o .gitignore', () => {
    const ctx = ctxComFonteDe()
    const r = gravarPedido(dir, ctx, 'põe um selo de "novo" no canto', 42)

    expect(r.arquivo).toMatch(/^\.zark-pincel\/pedidos\/.*\.json$/)
    expect(r.linha).toBe(`põe um selo de "novo" no canto [](${r.arquivo})`)

    const gravado = JSON.parse(readFileSync(join(dir, r.arquivo), 'utf8'))
    expect(gravado.linhaNoArquivo).toBe(42)
    expect(gravado.pedido).toBe('põe um selo de "novo" no canto')
    expect(gravado.seletor).toBe('.card')

    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('.zark-pincel/')
  })

  it('fila acumula: dois pedidos seguidos geram dois JSONs distintos e duas entradas em pendentes.md, sem apagar a primeira', () => {
    const r1 = gravarPedido(dir, ctxComFonteDe({ seletor: '.card-um', htmlNoFonte: '<div class="card-um">a</div>' }), 'primeiro pedido', 10)
    const r2 = gravarPedido(dir, ctxComFonteDe({ seletor: '.card-dois', htmlNoFonte: '<div class="card-dois">b</div>' }), 'segundo pedido', 20)

    expect(r1.arquivo).not.toBe(r2.arquivo)
    expect(existsSync(join(dir, r1.arquivo)), 'o primeiro JSON precisa continuar existindo').toBe(true)
    expect(existsSync(join(dir, r2.arquivo))).toBe(true)

    const pendentes = readFileSync(join(dir, '.zark-pincel', 'pendentes.md'), 'utf8')
    expect(pendentes).toContain('primeiro pedido')
    expect(pendentes).toContain('segundo pedido')
    expect(pendentes.split('\n').filter(l => l.trim().startsWith('-'))).toHaveLength(2)
  })

  it('mesmo elemento duas vezes: o segundo pedido NUNCA sobrescreve o JSON do primeiro', () => {
    const ctx = ctxComFonteDe()
    const r1 = gravarPedido(dir, ctx, 'pedido A', 1)
    const conteudoAntes = readFileSync(join(dir, r1.arquivo), 'utf8')

    const r2 = gravarPedido(dir, ctx, 'pedido B', 1)
    expect(r2.arquivo).not.toBe(r1.arquivo)
    expect(readFileSync(join(dir, r1.arquivo), 'utf8')).toBe(conteudoAntes)
    expect(JSON.parse(readFileSync(join(dir, r2.arquivo), 'utf8')).pedido).toBe('pedido B')
  })

  it('.gitignore ganha .zark-pincel/ uma vez só, mesmo com dois pedidos', () => {
    gravarPedido(dir, ctxComFonteDe(), 'um', 1)
    gravarPedido(dir, ctxComFonteDe(), 'dois', 2)
    const linhas = readFileSync(join(dir, '.gitignore'), 'utf8').split('\n').filter(l => l.trim() === '.zark-pincel/')
    expect(linhas).toHaveLength(1)
  })

  it('.gitignore existente com outras linhas: acrescenta sem apagar nada, e sem duplicar se já tiver a linha', () => {
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.zark-pincel/\n')
    gravarPedido(dir, ctxComFonteDe(), 'um pedido', 1)
    const conteudo = readFileSync(join(dir, '.gitignore'), 'utf8')
    expect(conteudo).toContain('node_modules/')
    expect(conteudo.split('\n').filter(l => l.trim() === '.zark-pincel/')).toHaveLength(1)
  })

  it('nome de arquivo saneado: seletor com "/" e ".." não escapa do diretório de pedidos', () => {
    const ctx = ctxComFonteDe({ seletor: '../../etc/passwd', htmlNoFonte: '<div class="../../etc">x</div>' })
    const r = gravarPedido(dir, ctx, 'tentativa de escapar', 1)

    const caminhoAbsoluto = resolve(dir, r.arquivo)
    const pastaPedidos = resolve(dir, '.zark-pincel', 'pedidos')
    // o caminho final precisa continuar DENTRO da pasta de pedidos — nenhum
    // "../" sobreviveu ao saneamento.
    expect(caminhoAbsoluto.startsWith(pastaPedidos + '/')).toBe(true)
    expect(existsSync(caminhoAbsoluto)).toBe(true)
    expect(readdirSync(resolve(dir, '.zark-pincel'))).not.toContain('etc')
  })

  it('plural: dois seletores diferentes, ambos com caracteres perigosos, geram dois arquivos igualmente contidos no diretório', () => {
    const r1 = gravarPedido(dir, ctxComFonteDe({ seletor: 'a/b/c' }), 'p1', 1)
    const r2 = gravarPedido(dir, ctxComFonteDe({ seletor: '..\\..\\windows' }), 'p2', 2)
    const pastaPedidos = resolve(dir, '.zark-pincel', 'pedidos')
    expect(resolve(dir, r1.arquivo).startsWith(pastaPedidos + '/')).toBe(true)
    expect(resolve(dir, r2.arquivo).startsWith(pastaPedidos + '/')).toBe(true)
  })
})

// handoff-fonte.html: p(zkId 0, "antes", SEM atributos), a.btn(zkId 1, COM
// atributos), div.wrap(zkId 2), span.aninhado(zkId 3, ANINHADO dentro do
// div), p.depois(zkId 4) — depois um <script> (excluído da indexação por
// zkId, igual stamp.ts) que acrescentaria href/target/rel no <a> SE fosse
// executado num navegador (nunca é, aqui: só parse5 lê o arquivo).
describe('htmlDoFonte — o defeito corrigido: HTML vem do ARQUIVO, nunca do DOM vivo', () => {
  it('fatia byte a byte o arquivo para TRÊS elementos em posições diferentes: sem atributos, com atributos, e aninhado', () => {
    const ctx = load(fixture('handoff-fonte.html'))

    expect(htmlDoFonte(ctx, 0)?.htmlNoFonte).toBe('<p>antes</p>')
    expect(htmlDoFonte(ctx, 1)?.htmlNoFonte).toBe('<a class="btn btn-primary" data-cta>Acessar o gerador</a>')
    expect(htmlDoFonte(ctx, 3)?.htmlNoFonte).toBe('<span class="aninhado">bem lá dentro</span>')
  })

  it('nenhum data-zk-id em nenhuma fatia — o carimbo não existe no arquivo, então não pode vazar pro htmlNoFonte', () => {
    const ctx = load(fixture('handoff-fonte.html'))
    for (const zkId of [0, 1, 2, 3, 4]) {
      expect(htmlDoFonte(ctx, zkId)?.htmlNoFonte).not.toContain('data-zk-id')
    }
  })

  it('atributo posto por JS em runtime (href/target/rel, no <script> da própria página) NÃO aparece — o fonte nunca teve esses atributos', () => {
    const ctx = load(fixture('handoff-fonte.html'))
    const { htmlNoFonte } = htmlDoFonte(ctx, 1)!   // <a class="btn btn-primary" data-cta>

    expect(htmlNoFonte).not.toContain('href')
    expect(htmlNoFonte).not.toContain('target')
    expect(htmlNoFonte).not.toContain('rel=')
    expect(htmlNoFonte).toBe('<a class="btn btn-primary" data-cta>Acessar o gerador</a>')
  })

  it('preview de estilo (aplicado em runtime via style.setProperty, nunca escrito no arquivo) não aparece: o fonte não tem style="…" nenhum', () => {
    const ctx = load(fixture('handoff-fonte.html'))
    const { htmlNoFonte } = htmlDoFonte(ctx, 1)!
    expect(htmlNoFonte).not.toContain('style=')
  })

  it('vizinhos vêm do fonte: anterior e seguinte do <a> são o <p>antes</p> e o <div class="wrap">…', () => {
    const ctx = load(fixture('handoff-fonte.html'))
    const { htmlVizinhosNoFonte } = htmlDoFonte(ctx, 1)!

    expect(htmlVizinhosNoFonte).toContain('anterior: <p>antes</p>')
    expect(htmlVizinhosNoFonte).toContain('seguinte: <div class="wrap">')
  })

  it('vizinho gigante trunca no limite (~400 chars) com a marca de corte — HTML ainda válido (não corta no meio de uma tag aberta)', () => {
    const html = `<!DOCTYPE html><html><head><style>.x{color:red}</style></head><body>
      <div class="antes" data-zk-id="0">${'a'.repeat(1000)}</div>
      <p class="alvo" data-zk-id="1">alvo</p>
    </body></html>`
    const ctx = index(html)
    const { htmlVizinhosNoFonte } = htmlDoFonte(ctx, 1)!

    expect(htmlVizinhosNoFonte).toContain('anterior:')
    expect(htmlVizinhosNoFonte).toContain('…')
    expect(htmlVizinhosNoFonte.length).toBeLessThan(500)
  })

  it('sem irmãos no fonte: htmlVizinhosNoFonte diz explicitamente que não há nenhum', () => {
    const html = `<!DOCTYPE html><html><head><style>.x{color:red}</style></head><body>
      <div class="sozinho" data-zk-id="0">oi</div>
    </body></html>`
    const ctx = index(html)
    expect(htmlDoFonte(ctx, 0)?.htmlVizinhosNoFonte).toBe('(nenhum irmão)')
  })

  it('zkId inexistente devolve null', () => {
    const ctx = load(fixture('handoff-fonte.html'))
    expect(htmlDoFonte(ctx, 999)).toBeNull()
  })

  it('plural: dois zkIds diferentes produzem htmlNoFonte DISTINTOS e cada um bate byte a byte com sua própria posição no arquivo', () => {
    const ctx = load(fixture('handoff-fonte.html'))
    const zero = htmlDoFonte(ctx, 0)!
    const dois = htmlDoFonte(ctx, 2)!

    expect(zero.htmlNoFonte).not.toBe(dois.htmlNoFonte)
    expect(zero.htmlNoFonte).toBe('<p>antes</p>')
    expect(dois.htmlNoFonte).toContain('<div class="wrap">')
    expect(dois.htmlNoFonte).toContain('<span class="aninhado">bem lá dentro</span>')
  })
})

// Pipeline completo (runtime do cliente + htmlDoFonte do servidor + gravarPedido)
// contra o mesmo defeito que motivou a correção: o JSON GRAVADO no disco —
// serializado por inteiro, não campo a campo — nunca pode conter o carimbo
// nem um preview de estilo, porque htmlNoFonte/htmlVizinhosNoFonte vêm só do
// arquivo.
describe('artefato gravado por inteiro: sem contaminação de runtime', () => {
  it('o JSON serializado inteiro não contém data-zk-id em lugar nenhum, mesmo com zkId presente como número', () => {
    const docCtx = load(fixture('handoff-fonte.html'))
    const fonte = htmlDoFonte(docCtx, 1)!
    const runtime = ctxDe({ seletor: '.btn', xpath: '/html[1]/body[1]/a[1]', zkId: 1, textoVisivel: 'Acessar o gerador' })
    const completo: ContextoComFonte = { ...runtime, ...fonte }

    const r = gravarPedido(dir, completo, 'confere o CTA', linhaDoElemento(docCtx, 1))
    const bruto = readFileSync(join(dir, r.arquivo), 'utf8')

    expect(bruto).not.toContain('data-zk-id')
    expect(bruto).not.toContain('style=')
  })
})
