import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from '../../src/server/load.js'
import { linhaDoElemento, gravarPedido } from '../../src/server/handoff-store.js'
import type { ContextoElemento } from '../../src/client/handoff.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

function ctxDe(overrides: Partial<ContextoElemento> = {}): ContextoElemento {
  return {
    seletor: '.card',
    xpath: '/html[1]/body[1]/div[1]',
    zkId: 0,
    html: '<div class="card">x</div>',
    htmlVizinhos: '(nenhum irmão)',
    regras: [],
    cssFacts: { tag: 'div' },
    breakpointAtivo: null,
    textoVisivel: 'x',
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
    const ctx = ctxDe()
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
    const r1 = gravarPedido(dir, ctxDe({ seletor: '.card-um', html: '<div class="card-um">a</div>' }), 'primeiro pedido', 10)
    const r2 = gravarPedido(dir, ctxDe({ seletor: '.card-dois', html: '<div class="card-dois">b</div>' }), 'segundo pedido', 20)

    expect(r1.arquivo).not.toBe(r2.arquivo)
    expect(existsSync(join(dir, r1.arquivo)), 'o primeiro JSON precisa continuar existindo').toBe(true)
    expect(existsSync(join(dir, r2.arquivo))).toBe(true)

    const pendentes = readFileSync(join(dir, '.zark-pincel', 'pendentes.md'), 'utf8')
    expect(pendentes).toContain('primeiro pedido')
    expect(pendentes).toContain('segundo pedido')
    expect(pendentes.split('\n').filter(l => l.trim().startsWith('-'))).toHaveLength(2)
  })

  it('mesmo elemento duas vezes: o segundo pedido NUNCA sobrescreve o JSON do primeiro', () => {
    const ctx = ctxDe()
    const r1 = gravarPedido(dir, ctx, 'pedido A', 1)
    const conteudoAntes = readFileSync(join(dir, r1.arquivo), 'utf8')

    const r2 = gravarPedido(dir, ctx, 'pedido B', 1)
    expect(r2.arquivo).not.toBe(r1.arquivo)
    expect(readFileSync(join(dir, r1.arquivo), 'utf8')).toBe(conteudoAntes)
    expect(JSON.parse(readFileSync(join(dir, r2.arquivo), 'utf8')).pedido).toBe('pedido B')
  })

  it('.gitignore ganha .zark-pincel/ uma vez só, mesmo com dois pedidos', () => {
    gravarPedido(dir, ctxDe(), 'um', 1)
    gravarPedido(dir, ctxDe(), 'dois', 2)
    const linhas = readFileSync(join(dir, '.gitignore'), 'utf8').split('\n').filter(l => l.trim() === '.zark-pincel/')
    expect(linhas).toHaveLength(1)
  })

  it('.gitignore existente com outras linhas: acrescenta sem apagar nada, e sem duplicar se já tiver a linha', () => {
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.zark-pincel/\n')
    gravarPedido(dir, ctxDe(), 'um pedido', 1)
    const conteudo = readFileSync(join(dir, '.gitignore'), 'utf8')
    expect(conteudo).toContain('node_modules/')
    expect(conteudo.split('\n').filter(l => l.trim() === '.zark-pincel/')).toHaveLength(1)
  })

  it('nome de arquivo saneado: seletor com "/" e ".." não escapa do diretório de pedidos', () => {
    const ctx = ctxDe({ seletor: '../../etc/passwd', html: '<div class="../../etc">x</div>' })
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
    const r1 = gravarPedido(dir, ctxDe({ seletor: 'a/b/c' }), 'p1', 1)
    const r2 = gravarPedido(dir, ctxDe({ seletor: '..\\..\\windows' }), 'p2', 2)
    const pastaPedidos = resolve(dir, '.zark-pincel', 'pedidos')
    expect(resolve(dir, r1.arquivo).startsWith(pastaPedidos + '/')).toBe(true)
    expect(resolve(dir, r2.arquivo).startsWith(pastaPedidos + '/')).toBe(true)
  })
})
