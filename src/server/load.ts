import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import * as CSSselect from 'css-select'
import postcss, { type Root } from 'postcss'

export interface DocContext {
  html: string
  doc: unknown
  css: string
  root: Root
  cssStart: number
  sha: string
}

/** Lê o arquivo e monta o índice de HTML e CSS com offsets de origem. */
export function load(file: string): DocContext {
  const html = readFileSync(file, 'utf8')
  return index(html)
}

/** Mesma coisa, a partir do texto — usado pelo watcher e pelos testes. */
export function index(html: string): DocContext {
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  const styleEl = CSSselect.selectOne('style', doc as never) as never as {
    sourceCodeLocation: { startTag: { endOffset: number }; endTag: { startOffset: number } }
  } | null

  if (!styleEl) {
    throw new Error('Nenhum bloco <style> encontrado. O ZARK Pincel só edita arquivos com CSS embutido.')
  }

  const cssStart = styleEl.sourceCodeLocation.startTag.endOffset
  const css = html.slice(cssStart, styleEl.sourceCodeLocation.endTag.startOffset)

  return {
    html,
    doc,
    css,
    root: postcss.parse(css),
    cssStart,
    sha: createHash('sha256').update(html).digest('hex'),
  }
}

/** Converte um offset dentro do CSS para offset dentro do HTML. */
export function abs(ctx: DocContext, cssOffset: number): number {
  return ctx.cssStart + cssOffset
}
