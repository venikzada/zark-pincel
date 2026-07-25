import MagicString from 'magic-string'
import type { Declaration, Rule } from 'postcss'
import { abs, type DocContext } from './load.js'
import { declValueRange, indentOf, isOneLine, needsSemicolon, textOf } from './css-offsets.js'

/**
 * Acumula todas as edições num único MagicString sobre o texto ORIGINAL.
 * Todos os offsets são do documento original — o MagicString reconcilia.
 */
export class Editor {
  private readonly ms: MagicString
  private edits = 0

  constructor(private readonly ctx: DocContext) {
    this.ms = new MagicString(ctx.html)
  }

  get dirty(): boolean {
    return this.edits > 0
  }

  toString(): string {
    return this.ms.toString()
  }

  /** Nível 1 da política: a declaração existe, troca só o valor. */
  setDeclValue(rule: Rule, prop: string, value: string): void {
    const decl = rule.nodes.find(
      (n): n is Declaration => n.type === 'decl' && n.prop === prop,
    )
    if (!decl) throw new Error(`declaração ${prop} não existe em ${rule.selector}`)
    const [start, end] = declValueRange(this.ctx, decl)
    this.ms.overwrite(start, end, value)
    this.edits++
  }

  /** Nível 2 da política: a regra existe, acrescenta a declaração nela. */
  addDecl(rule: Rule, prop: string, value: string): void {
    const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl')

    if (decls.length === 0) {
      // regra vazia: insere logo depois da chave de abertura
      const at = abs(this.ctx, rule.source!.start!.offset) + textOf(this.ctx, rule).indexOf('{') + 1
      this.ms.appendLeft(at, ` ${prop}: ${value};`)
      this.edits++
      return
    }

    const last = decls.at(-1)!
    const semi = needsSemicolon(this.ctx, last) ? ';' : ''
    // end.offset é EXCLUSIVO, então já é o ponto "logo depois" da declaração
    const at = abs(this.ctx, last.source!.end!.offset)

    this.ms.appendLeft(
      at,
      isOneLine(this.ctx, rule)
        ? `${semi} ${prop}: ${value};`
        : `${semi}\n${indentOf(last)}${prop}: ${value};`,
    )
    this.edits++
  }

  addRuleTo(): void {
    throw new Error('implementado na Task 6')
  }

  ensureMedia(): never {
    throw new Error('implementado na Task 6')
  }
}
