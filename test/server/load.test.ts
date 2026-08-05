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
    expect(ctx.css).toContain('.titulo {')
    expect(ctx.css).not.toContain('<style')
    // o css recortado tem que bater exatamente com a fatia do html original
    expect(ctx.html.slice(ctx.cssStart, ctx.cssStart + ctx.css.length)).toBe(ctx.css)
  })

  it('abs converte offset do css para offset do html', () => {
    const ctx = load(fixture('minimo.html'))
    const i = ctx.css.indexOf('.titulo')
    expect(ctx.html.slice(abs(ctx, i), abs(ctx, i) + 7)).toBe('.titulo')
  })

  it('o sha identifica o conteúdo', () => {
    const ctx = load(fixture('minimo.html'))
    expect(ctx.sha).toMatch(/^[0-9a-f]{64}$/)
  })

  it('funciona no arquivo real de 585 linhas', () => {
    const ctx = load(fixture('landing.html'))
    let regras = 0
    ctx.root.walkRules(() => {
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

  it('compatibilidade: ctx.css e ctx.root continuam apontando para a fonte inline', () => {
    // Garantia de que a suíte antiga continua verde durante a transição.
    const html = '<html><head><style>.a { color: red }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.css).toBe('.a { color: red }')
    expect(ctx.css).toBe(ctx.fontes[0]?.css)
    expect(ctx.root).toBe(ctx.fontes[0]?.root)
    expect(ctx.cssStart).toBe(ctx.fontes[0]?.base)
  })

  it('sem <style> nenhum: mesmo com um .css externo válido, load() lança — a compat não pode apontar pra fora do HTML', () => {
    // Reprodução do Critical da review: se a compat caísse na fonte
    // externa, ctx.root/ctx.cssStart descreveriam o .css enquanto o Editor
    // continua montando o MagicString sobre o HTML — corrupção silenciosa.
    const dir = mkdtempSync(join(tmpdir(), 'load-so-externo-'))
    try {
      writeFileSync(join(dir, 'estilo.css'), '.a { color: red }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="estilo.css">
</head><body></body></html>`, 'utf8')

      expect(() => load(arquivoHtml)).toThrow(/Nenhum CSS editável/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // Esta asserção foi INVERTIDA na review final, por decisão do coordenador:
  // ela travava "a ÚLTIMA", que é mudança de comportamento. Até esta branch a
  // compat era `CSSselect.selectOne('style', doc)` — o PRIMEIRO `<style>` do
  // documento — e o contrato desta parte 1 é inércia. Escolher a folha que
  // vence a cascata é da parte 2.
  it('DUAS fontes inline: a compat aponta para a PRIMEIRA (inércia — era o que selectOne devolvia)', () => {
    const html = '<html><head><style>.a { color: red }</style><style>.b { color: blue }</style></head><body></body></html>'
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(2)
    expect(ctx.fontes[0]?.css).toBe('.a { color: red }')
    expect(ctx.fontes[1]?.css).toBe('.b { color: blue }')
    // a compat é a PRIMEIRA fonte inline
    expect(ctx.css).toBe('.a { color: red }')
    expect(ctx.root).toBe(ctx.fontes[0]?.root)
    expect(ctx.cssStart).toBe(ctx.fontes[0]?.base)
  })

  it('<style> no <head> + <style> dentro de um <svg> inline: a compat é o do <head>, nunca o do <svg>', () => {
    // O caso perigoso: SVG exportado do Figma/Illustrator quase sempre traz
    // um <style> dentro. Se a compat fosse a última fonte inline, mudar a cor
    // de um h1 passaria a operar dentro do <svg>: as regras do <head> ficam
    // invisíveis e a regra nova nasce dentro do gráfico.
    const html = [
      '<html><head><style>h1 { color: red }</style></head>',
      '<body><svg><style>.s { fill: lime }</style><path d="M0 0"/></svg></body></html>',
    ].join('')
    const ctx = index(html)

    expect(ctx.fontes).toHaveLength(2)
    expect(ctx.fontes[0]?.css).toBe('h1 { color: red }')
    expect(ctx.fontes[1]?.css).toBe('.s { fill: lime }')
    expect(ctx.css).toBe('h1 { color: red }')
    expect(ctx.root).toBe(ctx.fontes[0]?.root)
    expect(ctx.cssStart).toBe(ctx.fontes[0]?.base)
  })

  it('e se tiver TRÊS <style>? todas viram fonte, na ordem do documento — só a compat é que aponta pra primeira', () => {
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
    expect(ctx.css).toBe('.a { color: red }')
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

  it('regressão: um <style> só, com .css externo junto — a compat continua apontando pro <style>', () => {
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
      expect(ctx.root).toBe(ctx.fontes[1]?.root) // fontes[1] é o <style>
      expect(ctx.css).toBe(ctx.fontes[1]?.css)
      expect(ctx.cssStart).toBe(ctx.fontes[1]?.base)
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
      expect(ctx.css).toBe('.a { color: red }')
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
      // a compat continua sendo o <style>, não a folha externa que sobrou
      expect(ctx.css).toBe('.a { color: red }')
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
      expect(ctx.css).toBe('.a { color: red }')
      expect(ctx.ignoradas).toEqual([{ href: 'fechado.css', motivo: 'ilegivel' }])
    } finally {
      chmodSync(join(dir, 'fechado.css'), 0o600)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
