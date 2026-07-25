import type { Declaration, Node, Rule } from 'postcss'
import { abs, type DocContext } from './load.js'

/**
 * ATENÇÃO: postcss `source.end.offset` é EXCLUSIVO.
 * `css.slice(start.offset, end.offset)` já devolve o nó exato. Nunca somar +1.
 * Travado pelo teste de caracterização em test/server/css-offsets.test.ts.
 */
export function textOf(ctx: DocContext, node: Node): string {
  return ctx.css.slice(node.source!.start!.offset, node.source!.end!.offset)
}

/** Indentação do nó, deduzida do whitespace que vem antes dele. */
export function indentOf(node: Node): string {
  const before = node.raws.before ?? '\n'
  return /\n([ \t]*)$/.exec(before)?.[1] ?? '  '
}

export function isOneLine(ctx: DocContext, rule: Rule): boolean {
  return !textOf(ctx, rule).includes('\n')
}

/** Intervalo [início, fim) do VALOR da declaração, em offset absoluto do HTML. */
export function declValueRange(ctx: DocContext, decl: Declaration): [number, number] {
  const start = abs(ctx, decl.source!.start!.offset) + decl.prop.length + (decl.raws.between ?? ': ').length
  return [start, start + decl.value.length]
}

/** true quando a declaração não termina em ';' — precisa de um antes de acrescentar outra. */
export function needsSemicolon(ctx: DocContext, decl: Declaration): boolean {
  return !textOf(ctx, decl).trimEnd().endsWith(';')
}
