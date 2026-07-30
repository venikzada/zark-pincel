/**
 * Derivado de ClickDeck (MIT) — https://github.com/ningsiii/ClickDeck
 * Modificado por ZARK. Licença original em ./LICENSE, detalhes em ./NOTICE.md
 */

/**
 * Snapshot CURADO de computed styles: emite, por categoria, só as
 * propriedades que DIVERGEM do valor default do navegador. É o que evita o
 * contexto mandado pra IA virar um despejo de centenas de propriedades
 * computadas.
 *
 * Modificações em relação ao original do ClickDeck (detalhadas em
 * NOTICE.md, com o motivo de cada uma): reescrito table-driven (dado em vez
 * de código duplicado); a categoria `kind`/`hints` (heurística de prompt do
 * original, não consumida por `handoff.ts`) removida; a categoria `media`
 * (object-fit/aspect-ratio, específica de img/svg/video) também removida —
 * as três mudanças existem pelo mesmo motivo: manter o bundle do overlay
 * dentro do limite de 40 KiB (regra permanente #8), sem cortar nenhuma
 * checagem de segurança. `base`/`text`/`layout`/`positioning` continuam com
 * a MESMA lista de defaults ignorados por propriedade que o original tinha.
 */
export interface CssFacts {
  base: string[]
  text: string[]
  layout: string[]
  positioning: string[]
}

/** `[propriedade, valoresDefaultIgnorados]` — array em vez de objeto pra não repetir nome de campo em cada entrada. */
type Fato = readonly [string, readonly string[]]

const F_TEXTO: Fato[] = [
  ['font-size', ['16px']],
  ['font-weight', ['400', 'normal']],
  ['line-height', ['normal']],
  ['letter-spacing', ['normal', '0px']],
  ['color', ['rgb(0, 0, 0)']],
  ['text-align', ['start', 'left']],
]

const CX = ['0', '0px', '0px 0px', '0px 0px 0px', '0px 0px 0px 0px']

const F_LAYOUT: Fato[] = [
  ['gap', ['normal', '0px']],
  ['row-gap', ['normal', '0px']],
  ['column-gap', ['normal', '0px']],
  ['padding', CX],
  ['margin', CX],
  ['align-items', ['normal', 'stretch']],
  ['justify-content', ['normal', 'start', 'flex-start']],
]

const F_POS: Fato[] = [
  ['position', ['static']],
  ['top', ['auto']],
  ['right', ['auto']],
  ['bottom', ['auto']],
  ['left', ['auto']],
  ['inset', ['auto']],
  ['z-index', ['auto']],
  ['transform', ['none']],
]

const TT = new Set(['p', 'span', 'a', 'button', 'label', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/** Preenche `destino` a partir de `fatos`, uma linha `nome: valor` por entrada cujo valor não é o default ignorado. */
function preencher(destino: string[], style: CSSStyleDeclaration, fatos: Fato[]): void {
  for (const [nome, ignorados] of fatos) {
    const valor = style.getPropertyValue(nome).trim()
    if (valor && !ignorados.includes(valor)) destino.push(`${nome}: ${valor}`)
  }
}

function ehTexto(el: HTMLElement): boolean {
  return TT.has(el.tagName.toLowerCase()) || (el.textContent ?? '').trim().length > 0
}

/** Algum dos fatos da tabela diverge do default — usado por `ehLayout`/`ehPosicionado` (a mesma pergunta, tabelas diferentes). */
function diverge(style: CSSStyleDeclaration, fatos: Fato[]): boolean {
  return fatos.some(([nome, ignorados]) => {
    const valor = style.getPropertyValue(nome).trim()
    return Boolean(valor && !ignorados.includes(valor))
  })
}

function ehLayout(style: CSSStyleDeclaration): boolean {
  const display = style.getPropertyValue('display').trim()
  return display === 'flex' || display === 'grid' || diverge(style, F_LAYOUT)
}

function ehPosicionado(style: CSSStyleDeclaration): boolean {
  return diverge(style, F_POS)
}

/** Coleta os fatos CSS curados de `el` — só o que diverge do default do navegador, agrupado por categoria. */
export function collectCssFacts(el: HTMLElement): CssFacts {
  const style = window.getComputedStyle(el)
  const fatos: CssFacts = { base: [], text: [], layout: [], positioning: [] }

  fatos.base.push(`tag: ${el.tagName.toLowerCase()}`, `display: ${style.getPropertyValue('display')}`, `position: ${style.getPropertyValue('position')}`, `visibility: ${style.getPropertyValue('visibility')}`)
  preencher(fatos.base, style, [['opacity', ['1']], ['transform', ['none']]])

  const w = Math.round(el.getBoundingClientRect().width)
  const h = Math.round(el.getBoundingClientRect().height)
  if (w > 0 || h > 0) fatos.base.push(`rect-size: ${w} x ${h}`)

  if (ehTexto(el)) preencher(fatos.text, style, F_TEXTO)
  if (ehLayout(style)) preencher(fatos.layout, style, F_LAYOUT)
  if (ehPosicionado(style)) preencher(fatos.positioning, style, F_POS)

  return fatos
}
