import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Rule } from 'postcss'
import { load, index, abs, fonteDaRegra } from '../../src/server/load.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('load', () => {
  it('extrai o css e sabe onde ele começa no html', () => {
    const ctx = load(fixture('minimo.html'))
    const fonte = ctx.fontes[0]!
    expect(fonte.css).toContain('.titulo {')
    expect(fonte.css).not.toContain('<style')
    // o css recortado tem que bater exatamente com a fatia do html original
    expect(ctx.html.slice(fonte.base, fonte.base + fonte.css.length)).toBe(fonte.css)
  })

  it('abs converte offset do css para offset do html', () => {
    const ctx = load(fixture('minimo.html'))
    const fonte = ctx.fontes[0]!
    const i = fonte.css.indexOf('.titulo')
    expect(ctx.html.slice(abs(fonte, i), abs(fonte, i) + 7)).toBe('.titulo')
  })

  it('o sha identifica o conteúdo', () => {
    const ctx = load(fixture('minimo.html'))
    expect(ctx.sha).toMatch(/^[0-9a-f]{64}$/)
  })

  it('funciona no arquivo real de 585 linhas', () => {
    const ctx = load(fixture('landing.html'))
    let regras = 0
    ctx.fontes[0]!.root.walkRules(() => {
      regras++
    })
    expect(regras).toBeGreaterThan(50)
  })
})

describe('N fontes de CSS', () => {
  it('HTML com <style> só: uma fonte, e o CSS é exatamente o conteúdo do bloco', () => {
    const html = '<html><head><style>.a { color: red }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(1)
    expect(ctx.fontes[0]?.tipo).toBe('inline')
    expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
    expect(ctx.fontes[0]?.root.first).toBeDefined()
  })

  it('plural: <link> local + <style> viram duas fontes com CSS e sha PRÓPRIOS', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-fontes-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), '.card { padding: 8px }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.card { padding: 16px }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(2)
      expect(ctx.fontes[0]?.css).toContain('8px')
      expect(ctx.fontes[1]?.css).toContain('16px')
      expect(ctx.fontes[0]?.arquivo.endsWith('tokens.css')).toBe(true)
      expect(ctx.fontes[1]?.arquivo.endsWith('index.html')).toBe(true)
      // sha do ARQUIVO de cada fonte — dois arquivos diferentes, dois shas
      expect(ctx.fontes[0]?.sha).not.toBe(ctx.fontes[1]?.sha)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('abs soma a base da FONTE, não a de outra — offsets não se cruzam', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-abs-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), '.a { color: red }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.b { color: blue }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)
      const externa = ctx.fontes[0]!
      const inline = ctx.fontes[1]!

      // a folha externa começa no byte 0 do PRÓPRIO arquivo
      expect(abs(externa, 0)).toBe(0)
      // a inline começa depois da tag de abertura, dentro do HTML
      expect(abs(inline, 0)).toBe(inline.base)
      expect(inline.base).toBeGreaterThan(0)
      // e o offset 0 de uma nunca coincide com o da outra
      expect(abs(externa, 0)).not.toBe(abs(inline, 0))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fonteDaRegra devolve a folha dona da regra, não a primeira que tiver o seletor', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-dona-'))
    try {
      // MESMO seletor nas duas folhas: se a busca fosse por texto, erraria
      writeFileSync(join(dir, 'tokens.css'), '.card { padding: 8px }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.card { padding: 16px }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)
      const regraExterna = ctx.fontes[0]!.root.first as Rule
      const regraInline = ctx.fontes[1]!.root.first as Rule

      expect(fonteDaRegra(ctx, regraExterna)).toBe(ctx.fontes[0])
      expect(fonteDaRegra(ctx, regraInline)).toBe(ctx.fontes[1])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sem CSS nenhum: o erro diz o que procurou e por que cada folha foi descartada', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-vazio-'))
    try {
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
<link rel="stylesheet" href="sumiu.css">
</head><body></body></html>`, 'utf8')

      expect(() => load(arquivoHtml)).toThrow(/Nenhum CSS editável/)
      // a mensagem precisa citar os DOIS motivos — um só deixaria o usuário
      // procurando pela folha que ele não sabe que foi descartada
      expect(() => load(arquivoHtml)).toThrow(/remota/)
      expect(() => load(arquivoHtml)).toThrow(/não encontrado/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sem <style> nenhum, só um .css externo válido: o documento ABRE, com a folha externa como única fonte', () => {
    // INVERSÃO deliberada (M5 parte 2, Task 4): enquanto existia a camada de
    // compatibilidade (`ctx.css`/`ctx.root`/`ctx.cssStart`, derivados sempre
    // de um `<style>`), um documento sem bloco nenhum era recusado mesmo com
    // `.css` local válido. É exatamente o `design-system-apps/html` do
    // usuário — e é o comportamento que este milestone existe pra mudar.
    const dir = mkdtempSync(join(tmpdir(), 'load-so-externo-'))
    try {
      writeFileSync(join(dir, 'estilo.css'), '.a { color: red }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="estilo.css">
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(1)
      expect(ctx.fontes[0]?.tipo).toBe('arquivo')
      expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
      // e o HTML continua identificado como arquivo próprio — é nele que a
      // classe do "só este" e a edição de texto vão cair
      expect(ctx.arquivoHtml.endsWith('index.html')).toBe(true)
      expect(ctx.html).toContain('<link rel="stylesheet" href="estilo.css">')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('e se tiver DUAS folhas externas e nenhum <style>? as duas viram fonte, na ordem do documento', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-so-externo-2-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), ':root { --a: red }', 'utf8')
      writeFileSync(join(dir, 'components.css'), '.card { color: var(--a) }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="components.css">
</head><body><div class="card">oi</div></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)

      expect(ctx.fontes.map(f => f.ordem)).toEqual([0, 1])
      expect(ctx.fontes[0]?.arquivo.endsWith('tokens.css')).toBe(true)
      expect(ctx.fontes[1]?.arquivo.endsWith('components.css')).toBe(true)
      // shas PRÓPRIOS: dois arquivos, duas travas independentes
      expect(ctx.fontes[0]?.sha).not.toBe(ctx.fontes[1]?.sha)
      expect(ctx.fontes[0]?.sha).not.toBe(ctx.sha)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('DUAS fontes inline: as duas viram fonte, na ordem do documento', () => {
    const html = '<html><head><style>.a { color: red }</style><style>.b { color: blue }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(2)
    expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
    expect(ctx.fontes[1]?.css).toBe('.b { color: blue }')
    // mesmo arquivo (o HTML), bases DIFERENTES — é o que mantém as duas
    // edições no mesmo MagicString sem uma apagar a outra
    expect(ctx.fontes[0]?.arquivo).toBe(ctx.fontes[1]?.arquivo)
    expect(ctx.fontes[0]?.base).not.toBe(ctx.fontes[1]?.base)
  })

  it('<style> no <head> + <style> dentro de um <svg> inline: as duas são fontes, na ordem do documento', () => {
    // SVG exportado do Figma/Illustrator quase sempre traz um <style>
    // dentro. As duas são folhas de verdade do documento e as duas precisam
    // ser enxergadas — a do <svg> vem DEPOIS, e é isso que a `ordem` diz.
    const html = [
      '<html><head><style>h1 { color: red }</style></head>',
      '<body><svg><style>.s { fill: lime }</style><path d="M0 0"/></svg></body></html>',
    ].join('')
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(2)
    expect(ctx.fontes[0]?.css).toBe('h1 { color: red }')
    expect(ctx.fontes[1]?.css).toBe('.s { fill: lime }')
    expect(ctx.fontes.map(f => f.ordem)).toEqual([0, 1])
  })

  it('e se tiver TRÊS <style>? todas viram fonte, na ordem do documento', () => {
    const html = [
      '<html><head><style>.a { color: red }</style><style>.b { color: blue }</style></head>',
      '<body><style>.c { color: green }</style></body></html>',
    ].join('')
    const ctx = index(html)

    expect(ctx.fontes.map(f => f.css)).toEqual([
      '.a { color: red }',
      '.b { color: blue }',
      '.c { color: green }',
    ])
    // cada fonte recortada bate com a fatia do HTML de onde saiu
    for (const f of ctx.fontes) {
      expect(html.slice(f.base, f.base + f.css.length)).toBe(f.css)
    }
  })

  it('.css com acentos: o css da fonte é o conteúdo INTEIRO do arquivo, sem truncar nem sobrar', () => {
    // `fim` vinha de `stat` — BYTES. "configuração" tem 2 acentos, então em
    // UTF-8 o arquivo tem mais bytes do que unidades de String; fatiar por
    // bytes cortaria o fim do CSS. Aqui o corte se dá pelo texto lido.
    const dir = mkdtempSync(join(tmpdir(), 'load-acento-'))
    try {
      const conteudo = '/* configuração de espaçamento é isso */ .a { color: red }'
      writeFileSync(join(dir, 'tokens.css'), conteudo, 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.b { color: blue }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)
      const externa = ctx.fontes[0]!

      expect(externa.tipo).toBe('arquivo')
      expect(externa.css).toBe(conteudo)
      expect(externa.css).toBe(externa.textoDoArquivo)
      // o `fim` é o fim em unidades de String, não o tamanho em BYTES: com
      // acento os dois números DIVERGEM, e é essa divergência que a parte 2
      // herdaria como limite de escrita errado
      expect(externa.fim).toBe(conteudo.length)
      expect(Buffer.byteLength(conteudo, 'utf8')).toBeGreaterThan(conteudo.length)
      // e a regra do FIM do arquivo continua existindo depois do parse
      const seletores: string[] = []
      externa.root.walkRules(r => {
        seletores.push(r.selector)
      })
      expect(seletores).toEqual(['.a'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('regressão: um <style> só, com .css externo junto — as duas fontes, na ordem do documento', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-regressao-'))
    try {
      writeFileSync(join(dir, 'tokens.css'), '.card { padding: 8px }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="tokens.css">
<style>.card { padding: 16px }</style>
</head><body></body></html>`, 'utf8')

      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(2)
      expect(ctx.fontes[0]?.tipo).toBe('arquivo')   // o <link>, declarado antes
      expect(ctx.fontes[1]?.tipo).toBe('inline')    // o <style>, depois
      expect(ctx.fontes[1]?.css).toBe('.card { padding: 16px }')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('folha externa ruim NÃO derruba o documento', () => {
  /** Cria uma pasta temporária com o HTML e devolve o caminho dele. */
  const montar = (prefixo: string, html: string, arquivos: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), prefixo))
    for (const [nome, conteudo] of Object.entries(arquivos)) {
      writeFileSync(join(dir, nome), conteudo, 'utf8')
    }
    const arquivoHtml = join(dir, 'index.html')
    writeFileSync(arquivoHtml, html, 'utf8')
    return { dir, arquivoHtml }
  }

  it('.css TRUNCADO: o documento abre, e a folha ruim vira ignorada com motivo ilegivel', () => {
    // Antes desta correção o CssSyntaxError subia de `postcss.parse` e o
    // documento inteiro não abria — enquanto na main, que nem lia o .css,
    // ele abria normalmente.
    const { dir, arquivoHtml } = montar('load-truncado-', `<html><head>
<link rel="stylesheet" href="quebrado.css">
<style>.a { color: red }</style>
</head><body></body></html>`, { 'quebrado.css': '.b{ padding: 1' })
    try {
      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(1)
      expect(ctx.fontes[0]?.tipo).toBe('inline')
      expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
      expect(ctx.ignoradas).toEqual([{ href: 'quebrado.css', motivo: 'ilegivel' }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('e se tiver MAIS DE UMA folha ruim junto de uma boa? as ruins são ignoradas, a boa carrega', () => {
    const { dir, arquivoHtml } = montar('load-varias-ruins-', `<html><head>
<link rel="stylesheet" href="quebrado.css">
<link rel="stylesheet" href="boa.css">
<link rel="stylesheet" href="binario.css">
<style>.a { color: red }</style>
</head><body></body></html>`, {
      'quebrado.css': '.b{ padding: 1',
      'boa.css': '.c { margin: 0 }',
      // HTML no lugar de CSS (erro clássico de href trocado)
      'binario.css': '<!doctype html><html><body>não sou css</body></html>',
    })
    try {
      const ctx = load(arquivoHtml)

      expect(ctx.fontes.map(f => f.css)).toEqual(['.c { margin: 0 }', '.a { color: red }'])
      expect(ctx.ignoradas).toEqual([
        { href: 'quebrado.css', motivo: 'ilegivel' },
        { href: 'binario.css', motivo: 'ilegivel' },
      ])
      // a folha boa e o <style> continuam sendo as duas fontes, nesta ordem
      expect(ctx.fontes[1]?.css).toBe('.a { color: red }')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const comoRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const talvez = comoRoot ? it.skip : it
  // Rodando como root a permissão não se aplica (root lê arquivo 000), então
  // o teste não teria como falhar — melhor pular do que fingir que passou.
  talvez('.css SEM PERMISSÃO de leitura: o documento abre mesmo assim', () => {
    const { dir, arquivoHtml } = montar('load-sem-permissao-', `<html><head>
<link rel="stylesheet" href="fechado.css">
<style>.a { color: red }</style>
</head><body></body></html>`, { 'fechado.css': '.b { color: blue }' })
    try {
      chmodSync(join(dir, 'fechado.css'), 0o000)

      const ctx = load(arquivoHtml)

      expect(ctx.fontes).toHaveLength(1)
      expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
      expect(ctx.ignoradas).toEqual([{ href: 'fechado.css', motivo: 'ilegivel' }])
    } finally {
      chmodSync(join(dir, 'fechado.css'), 0o600)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
