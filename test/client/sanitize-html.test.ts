// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { sanitizeInlineHtml, TAGS_INLINE_PERMITIDAS } from '../../src/client/sanitize-html.js'

describe('sanitizeInlineHtml (cliente, DOM nativo — sem parse5)', () => {
  it('preserva texto simples sem tag nenhuma', () => {
    expect(sanitizeInlineHtml('Prompt genérico')).toBe('Prompt genérico')
  })

  it('preserva um <em> — o caso real dos títulos da landing', () => {
    expect(sanitizeInlineHtml('Prompt genérico gera <em>foto genérica</em>.'))
      .toBe('Prompt genérico gera <em>foto genérica</em>.')
  })

  it('não escapa aspas (texto vai pra conteúdo, não atributo)', () => {
    expect(sanitizeInlineHtml('diz "oi"')).toBe('diz "oi"')
  })

  it('escapa < e > e & que sobram soltos no texto', () => {
    expect(sanitizeInlineHtml('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d')
  })

  it('<script> vira texto escapado — nunca uma tag real no resultado', () => {
    const out = sanitizeInlineHtml('<script>alert(1)</script>')
    expect(out).not.toContain('<script>')
    expect(out).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('<style>/<iframe> também viram texto escapado, não só <script>', () => {
    expect(sanitizeInlineHtml('<style>body{color:red}</style>')).not.toContain('<style>')
    expect(sanitizeInlineHtml('<iframe src="evil.com"></iframe>')).not.toContain('<iframe')
  })

  it('desembrulha uma tag de BLOCO desconhecida (<div>) — mantém o texto, descarta só a tag', () => {
    expect(sanitizeInlineHtml('a <div class="x">bloco</div> b')).toBe('a bloco b')
  })

  it('remove atributo de EVENTO de uma tag inline permitida', () => {
    expect(sanitizeInlineHtml('<span onclick="roubar()">clique</span>')).toBe('<span>clique</span>')
  })

  it('preserva href de <a>, mas nunca com esquema javascript:', () => {
    expect(sanitizeInlineHtml('<a href="#ok">ir</a>')).toBe('<a href="#ok">ir</a>')
    expect(sanitizeInlineHtml('<a href="javascript:alert(1)">ir</a>')).toBe('<a>ir</a>')
  })

  it('recusa <img> aninhado dentro de um <em> (desembrulha, sem sobrar tag nenhuma)', () => {
    expect(sanitizeInlineHtml('oi <em><img src="x.png"></em>')).toBe('oi <em></em>')
  })

  it('string vazia continua vazia', () => {
    expect(sanitizeInlineHtml('')).toBe('')
  })

  // e se tiver MAIS de uma tag inline misturada com uma perigosa e uma desconhecida?
  it('mistura de tags permitidas, perigosa e desconhecida no MESMO trecho — cada uma tratada do seu jeito', () => {
    const out = sanitizeInlineHtml('Olá <strong>forte</strong> <script>x()</script> <div>bloco</div> <em>fim</em>')
    expect(out).toBe('Olá <strong>forte</strong> &lt;script&gt;x()&lt;/script&gt; bloco <em>fim</em>')
  })

  it('TAGS_INLINE_PERMITIDAS inclui exatamente as tags de formatação esperadas', () => {
    for (const tag of ['em', 'strong', 'b', 'i', 'span', 'a', 'code', 'small', 'sub', 'sup', 'br', 'mark', 'u']) {
      expect(TAGS_INLINE_PERMITIDAS.has(tag)).toBe(true)
    }
    expect(TAGS_INLINE_PERMITIDAS.has('div')).toBe(false)
    expect(TAGS_INLINE_PERMITIDAS.has('script')).toBe(false)
  })
})
