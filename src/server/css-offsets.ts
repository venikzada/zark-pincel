import type { Declaration, Node, Rule } from 'postcss'
import { abs, type FonteCss } from './load.js'

/**
 * ATENÇÃO: postcss `source.end.offset` é EXCLUSIVO.
 * `texto.slice(start.offset, end.offset)` já devolve o nó exato. Nunca somar +1.
 * Travado pelo teste de caracterização em test/server/css-offsets.test.ts.
 *
 * Por FONTE (não por `DocContext`): o offset do nó é relativo ao trecho de
 * CSS da SUA fonte, e `fonte.textoDoArquivo` é o único texto contra o qual
 * esse offset (via `abs(fonte, …)`) bate — usar o campo de compatibilidade
 * de outra fonte aqui reproduziria a corrupção de HTML que este projeto já
 * teve uma vez.
 */
export function textOf(fonte: FonteCss, node: Node): string {
  return fonte.textoDoArquivo.slice(abs(fonte, node.source!.start!.offset), abs(fonte, node.source!.end!.offset))
}

/** Indentação do nó, deduzida do whitespace que vem antes dele. */
export function indentOf(node: Node): string {
  const before = node.raws.before ?? '\n'
  return /\n([ \t]*)$/.exec(before)?.[1] ?? '  '
}

export function isOneLine(fonte: FonteCss, rule: Rule): boolean {
  return !textOf(fonte, rule).includes('\n')
}

/** Intervalo [início, fim) do VALOR da declaração, em offset absoluto do ARQUIVO da fonte. */
export function declValueRange(fonte: FonteCss, decl: Declaration): [number, number] {
  const start = abs(fonte, decl.source!.start!.offset) + decl.prop.length + (decl.raws.between ?? ': ').length
  return [start, start + decl.value.length]
}

/** true quando a declaração não termina em ';' — precisa de um antes de acrescentar outra. */
export function needsSemicolon(fonte: FonteCss, decl: Declaration): boolean {
  return !textOf(fonte, decl).trimEnd().endsWith(';')
}
