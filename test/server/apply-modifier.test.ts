import { describe, it, expect } from 'vitest'
import postcss from 'postcss'
import { index } from '../../src/server/load.js'
import { findRule } from '../../src/server/convention.js'
import { Editor } from '../../src/server/apply.js'

/** Reparseia o resultado — falha em qualquer CSS quebrado. */
function reparse(html: string) {
  const ctx = index(html)
  expect(() => postcss.parse(ctx.fontes[0]!.css)).not.toThrow()
  return ctx
}

describe('insertRuleAfter — nível 5 (classe modificadora do "só este")', () => {
  it('insere a regra nova logo depois da âncora, no mesmo container (raiz)', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
.section-title { font-size: 2rem; }
.outra { color: blue; }
</style>
</head>
<body><h2 class="section-title">a</h2></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.insertRuleAfter(findRule(ctx, '.section-title')!, '.section-title--zk0', { 'font-size': '3rem' })
    const out = ed.toString()

    // a regra modificadora vem DEPOIS da original — é isso que garante que
    // ela vence a cascata (mesma especificidade, ordem de origem decide)
    const iOriginal = out.indexOf('.section-title {')
    const iModificadora = out.indexOf('.section-title--zk0')
    const iOutra = out.indexOf('.outra')
    expect(iModificadora).toBeGreaterThan(iOriginal)
    // e entra IMEDIATAMENTE depois da âncora — antes da próxima regra do arquivo
    expect(iModificadora).toBeLessThan(iOutra)
    expect(out).toContain('.section-title--zk0 { font-size: 3rem; }')

    reparse(out)
  })

  it('dentro de um @media, a regra nova fica no MESMO bloco da âncora (não escapa pra fora)', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
.section-title { font-size: 2rem; }
@media (max-width: 600px) {
  .section-title { font-size: 1.2rem; }
}
</style>
</head>
<body><h2 class="section-title">a</h2></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    const anchor = findRule(ctx, '.section-title', '(max-width: 600px)')!
    ed.insertRuleAfter(anchor, '.section-title--zk0', { 'font-size': '1.5rem' })
    const out = ed.toString()

    const bloco = out.slice(out.indexOf('@media'))
    expect(bloco).toContain('.section-title--zk0 { font-size: 1.5rem; }')
    // a regra base (fora do @media) continua intacta
    expect(out.slice(0, out.indexOf('@media'))).not.toContain('--zk0')

    reparse(out)
  })
})

describe('addClassToElement — nível 5 (prende a classe modificadora no elemento certo)', () => {
  it('acrescenta a classe preservando as classes existentes e o estilo de aspas do autor', () => {
    const html = `<!DOCTYPE html>
<html>
<head><style>.section-title{color:red}</style></head>
<body><h2 class="section-title reveal">a</h2></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.addClassToElement(0, 'section-title--zk0')
    const out = ed.toString()

    expect(out).toContain('class="section-title reveal section-title--zk0"')
    reparse(out)
  })

  it('preserva aspas simples quando é assim que o autor escreveu', () => {
    const html = `<!DOCTYPE html>
<html>
<head><style>.section-title{color:red}</style></head>
<body><h2 class='section-title'>a</h2></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.addClassToElement(0, 'section-title--zk0')
    const out = ed.toString()

    expect(out).toContain(`class='section-title section-title--zk0'`)
    reparse(out)
  })

  it('cria o atributo class do zero quando o elemento não tinha nenhuma classe', () => {
    const html = `<!DOCTYPE html>
<html>
<head><style>h2{color:red}</style></head>
<body><h2>a</h2></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.addClassToElement(0, 'h2--zk0')
    const out = ed.toString()

    expect(out).toContain('<h2 class="h2--zk0">a</h2>')
    reparse(out)
  })

  // e se tiver mais de um elemento com a mesma classe? — só o zkId pedido é
  // tocado, os outros ficam byte a byte intactos (o defeito plural do briefing)
  it('só o elemento do zkId pedido é tocado — os outros com a MESMA classe ficam intactos', () => {
    const html = `<!DOCTYPE html>
<html>
<head><style>.section-title{color:red}</style></head>
<body>
<h2 class="section-title">Um</h2>
<h2 class="section-title">Dois</h2>
<h2 class="section-title">Três</h2>
</body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    ed.addClassToElement(1, 'section-title--zk1')   // o SEGUNDO, não o primeiro
    const out = ed.toString()

    expect(out).toContain('<h2 class="section-title">Um</h2>')
    expect(out).toContain('<h2 class="section-title section-title--zk1">Dois</h2>')
    expect(out).toContain('<h2 class="section-title">Três</h2>')
  })

  it('elemento inexistente lança em vez de gravar silenciosamente', () => {
    const html = `<!DOCTYPE html>
<html>
<head><style>.a{color:red}</style></head>
<body><h2 class="a">a</h2></body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    expect(() => ed.addClassToElement(99, 'a--zk99')).toThrow(/não encontrado/)
  })
})
