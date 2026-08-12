import { describe, it, expect } from 'vitest'
import { index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { findTextRange, setText, escapeHtmlText } from '../../src/server/text.js'
import postcss from 'postcss'

const doc = (corpo: string) =>
  index(`<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body>${corpo}</body></html>`)

/** Reparseia — falha em qualquer HTML/CSS quebrado. */
const reparse = (html: string) => {
  const c = index(html)
  expect(() => postcss.parse(c.fontes[0]!.css)).not.toThrow()
  return c
}

describe('escapeHtmlText', () => {
  it('escapa os três caracteres que quebram markup', () => {
    expect(escapeHtmlText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d')
  })
  it('não escapa aspas — não estamos em contexto de atributo', () => {
    expect(escapeHtmlText('diz "oi"')).toBe('diz "oi"')
  })
})

describe('setText', () => {
  it('troca o texto preservando a tag e os atributos', () => {
    const ctx = doc(`<h1 class="t" id="x">Antes</h1>`)
    const ed = new Editor(ctx)
    // o carimbo é o índice do elemento; o h1 é o primeiro elemento do body
    setText(ed, ctx, 0, 'Depois')
    const out = ed.toString()

    expect(out).toContain('<h1 class="t" id="x">Depois</h1>')
    expect(out).not.toContain('Antes')
    reparse(out)
  })

  it('escapa markup vindo do usuário em vez de injetar', () => {
    const ctx = doc(`<p>oi</p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 0, '<script>alert(1)</script>')
    const out = ed.toString()

    expect(out).not.toContain('<script>alert(1)</script>')
    expect(out).toContain('&lt;script&gt;')
    reparse(out)
  })

  // C9 (defeito 2): <strong>/<em>/... são formatação INLINE permitida — o
  // servidor sanitiza (allowlist), não escapa tudo cru. A regra antiga
  // ("qualquer filho elementar recusa") bloqueava exatamente o <em> que os
  // títulos da landing usam pra fazer o itálico laranja.
  it('preserva <strong> (formatação inline permitida) em vez de recusar', () => {
    const ctx = doc(`<p>oi <strong>forte</strong></p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 0, 'novo <strong>forte</strong>')
    const out = ed.toString()

    expect(out).toContain('<p>novo <strong>forte</strong></p>')
    reparse(out)
  })

  it('recusa elemento com filho de BLOCO (<div>), em vez de destruí-lo', () => {
    // outer <div> (não <p>): <div> dentro de <p> faz o parser HTML5 real
    // fechar o <p> automaticamente ANTES do <div> (elemento de bloco não é
    // filho válido de <p>) — usar <div> como container evita esse
    // auto-fechamento e testa exatamente a recusa que queremos.
    const ctx = doc(`<div>oi <div>bloco</div></div>`)
    const ed = new Editor(ctx)
    expect(() => setText(ed, ctx, 0, 'novo')).toThrow(/filhos/)
  })

  it('recusa elemento com <img>', () => {
    const ctx = doc(`<p>oi <img src="x.png"></p>`)
    const ed = new Editor(ctx)
    expect(() => setText(ed, ctx, 0, 'novo')).toThrow(/filhos/)
  })

  // o servidor nunca confia cegamente no que chega pela rede: mesmo que o
  // cliente já devesse ter saneado, um <script> colado ainda vira texto
  // escapado aqui, nunca uma tag real gravada no arquivo.
  it('sanitiza <script> vindo no texto (defesa em profundidade, não só o cliente)', () => {
    const ctx = doc(`<p>oi</p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 0, 'oi <script>alert(1)</script>')
    const out = ed.toString()

    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
    reparse(out)
  })

  it('funciona quando há VÁRIOS elementos irmãos — não troca o errado', () => {
    const ctx = doc(`<p>um</p><p>dois</p><p>três</p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 1, 'DOIS')          // o segundo
    const out = ed.toString()

    expect(out).toContain('<p>um</p>')
    expect(out).toContain('<p>DOIS</p>')
    expect(out).toContain('<p>três</p>')
    reparse(out)
  })

  // e se tiver mais de um — o caso do meio de TRÊS irmãos, exigido pelo
  // briefing (editar o `<p>` do meio muda só ele)
  it('três <p> irmãos: editar só o do meio não toca nos outros dois', () => {
    const ctx = doc(`<p>primeiro</p><p>meio</p><p>último</p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 1, 'MEIO NOVO')
    const out = ed.toString()

    expect(out).toContain('<p>primeiro</p>')
    expect(out).toContain('<p>MEIO NOVO</p>')
    expect(out).toContain('<p>último</p>')
    expect(out).not.toContain('meio</p>')   // o texto velho do meio sumiu
    reparse(out)
  })

  it('aceita elemento vazio', () => {
    const ctx = doc(`<p></p>`)
    const ed = new Editor(ctx)
    setText(ed, ctx, 0, 'agora tem')
    expect(ed.toString()).toContain('<p>agora tem</p>')
    reparse(ed.toString())
  })

  it('elemento inexistente (zkId fora do intervalo) lança em vez de gravar em qualquer lugar', () => {
    const ctx = doc(`<p>único</p>`)
    const ed = new Editor(ctx)
    expect(() => setText(ed, ctx, 5, 'x')).toThrow(/não encontrado/)
  })
})

describe('findTextRange', () => {
  it('devolve null para zkId inexistente', () => {
    const ctx = doc(`<p>x</p>`)
    expect(findTextRange(ctx, 99)).toBeNull()
  })

  it('devolve o intervalo do CONTEÚDO, não da tag inteira', () => {
    const ctx = doc(`<p>oi</p>`)
    const faixa = findTextRange(ctx, 0)
    expect(faixa).not.toBeNull()
    if (faixa) expect(ctx.html.slice(faixa[0], faixa[1])).toBe('oi')
  })
})
