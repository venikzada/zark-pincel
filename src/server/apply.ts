import MagicString from 'magic-string'
import type { Container, Declaration, Rule } from 'postcss'
import { abs, type DocContext } from './load.js'
import { declValueRange, indentOf, isOneLine, needsSemicolon, textOf } from './css-offsets.js'
import { detectConvention, findMedia } from './convention.js'
import { elementoPorZkId } from './zkid.js'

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
    const decls = rule.nodes.filter(
      (n): n is Declaration => n.type === 'decl' && n.prop === prop,
    )
    // A ÚLTIMA declaração da propriedade é quem vence a cascata em fallback
    // progressivo (`font-size: 2rem; font-size: clamp(...)`) — pegar a
    // primeira edita o valor que já perde, e a tela não muda.
    const decl = decls.at(-1)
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

  /** Nível 3 da política: cria uma regra dentro de um container existente. */
  addRuleTo(container: Container, selector: string, decls: Record<string, string>): void {
    const nodes = container.nodes
    if (!nodes || nodes.length === 0) throw new Error('container vazio não é suportado no M1')

    // Quando o container é a RAIZ do documento, a regra nova não pode ser
    // ancorada no último filho às cegas: num arquivo desktop-first o último
    // filho da raiz costuma ser o @media mais estreito, e ancorar ali faz a
    // regra nova nascer DEPOIS de todo @media — vencendo o responsivo por
    // ordem de origem (mesma especificidade, quem vem depois ganha). A regra
    // de nível 3 sem @media é uma regra BASE; ela precisa entrar antes do
    // primeiro @media, ou seja, depois do último filho top-level que NÃO é
    // at-rule. Dentro de um @media (container !== ctx.root) o comportamento
    // de sempre — ancorar no último filho — continua correto.
    let last: (typeof nodes)[number]
    if (container === this.ctx.root) {
      const base = [...nodes].reverse().find(n => n.type !== 'atrule')
      if (!base) {
        // Nenhuma regra base no arquivo pra servir de âncora: TODO filho
        // top-level é at-rule (ex.: arquivo 100% dentro de @media). Herdar o
        // fallback de "último nó" recriaria o C2 geometricamente — ancorar
        // no último @media faz a regra base nova nascer DEPOIS dele, e
        // vencer o responsivo por ordem de origem. Recusar com uma mensagem
        // clara é a mesma disciplina do container vazio, alguns nós acima.
        throw new Error(
          'não há regra base no arquivo para ancorar a regra nova; ' +
          'gravar depois dos blocos @media faria a regra vencer o responsivo',
        )
      }
      last = base
    } else {
      last = nodes.at(-1)!
    }

    const ind = indentOf(last)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    this.ms.appendLeft(abs(this.ctx, last.source!.end!.offset), `\n${ind}${selector} { ${body} }`)
    this.edits++
  }

  /**
   * Insere uma regra nova logo depois de `anchor`, no MESMO container em que
   * `anchor` já vive (raiz ou dentro do @media que for). Usado pela classe
   * modificadora do "só este": duas regras de mesma especificidade (a
   * original e a `.base--zkN` que a modifica) são desempatadas pela cascata
   * por ORDEM DE ORIGEM — "depois da regra que ela modifica" é a única
   * posição que garante que a modificadora vence, e "mesmo container" garante
   * que ela não escapa pra fora de um @media em que a original esteja.
   */
  insertRuleAfter(anchor: Rule, selector: string, decls: Record<string, string>): void {
    const ind = indentOf(anchor)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    this.ms.appendLeft(abs(this.ctx, anchor.source!.end!.offset), `\n${ind}${selector} { ${body} }`)
    this.edits++
  }

  /**
   * Acrescenta `className` ao atributo `class` do elemento carimbado
   * `zkId`, preservando as classes já existentes (e o estilo de aspas do
   * autor) — ou cria o atributo do zero se o elemento ainda não tinha
   * nenhuma classe. É a única operação desta classe que edita o HTML fora
   * de `overwriteRange`/texto: usada pelo "só este" (nível 5) para prender a
   * classe modificadora no elemento certo, nunca nos outros que a regra
   * original também atinge.
   */
  addClassToElement(zkId: number, className: string): void {
    const el = elementoPorZkId(this.ctx, zkId)
    if (!el) throw new Error(`elemento ${zkId} não encontrado no arquivo`)
    const startTag = el.sourceCodeLocation?.startTag
    if (!startTag) throw new Error(`elemento ${zkId} não tem tag de abertura no arquivo`)

    // Offsets de `startTag`/`startTag.attrs` vêm do parse5 sobre o HTML
    // INTEIRO (não do CSS), logo já são absolutos — diferente dos offsets de
    // postcss usados no resto desta classe, estes NUNCA passam por `abs()`.
    const classAttr = startTag.attrs?.class
    if (classAttr) {
      const bruto = this.ctx.html.slice(classAttr.startOffset, classAttr.endOffset)
      const aspas = /=(['"])/.exec(bruto)?.[1] ?? '"'
      const atual = el.attribs?.class ?? ''
      this.ms.overwrite(classAttr.startOffset, classAttr.endOffset, `class=${aspas}${atual} ${className}${aspas}`)
    } else {
      const at = startTag.startOffset + 1 + el.name.length
      this.ms.appendLeft(at, ` class="${className}"`)
    }
    this.edits++
  }

  /**
   * Garante que existe um @media para o breakpoint e põe a regra dentro dele.
   * Bloco novo entra respeitando a convenção do arquivo:
   * desktop-first => max-width decrescente; mobile-first => min-width crescente.
   */
  ensureMedia(
    px: number,
    kind: 'min' | 'max',
    selector: string,
    decls: Record<string, string>,
  ): { placedAfter: number | 'início' } {
    const params = `(${kind}-width: ${px}px)`

    const existente = findMedia(this.ctx, params)
    if (existente) {
      this.addRuleTo(existente, selector, decls)
      return { placedAfter: px }
    }

    const info = detectConvention(this.ctx)
    const mesmoTipo = info.bps.filter(b => b.kind === kind)
    if (mesmoTipo.length === 0) {
      throw new Error(`arquivo não tem nenhum @media com ${kind}-width para servir de âncora`)
    }

    const desktopFirst = info.convention !== 'mobile-first'
    const ordenados = [...mesmoTipo].sort((a, b) => (desktopFirst ? b.px - a.px : a.px - b.px))

    let ancora: (typeof ordenados)[number] | null = null
    for (const b of ordenados) {
      if (desktopFirst ? b.px > px : b.px < px) ancora = b
      else break
    }

    const primeiro = ordenados[0]!
    const ind = indentOf((ancora ?? primeiro).node)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    const bloco = `\n${ind}@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}`

    if (ancora) {
      this.ms.appendLeft(abs(this.ctx, ancora.node.source!.end!.offset), bloco)
    } else {
      // No anchor: insert before first existing @media block.
      // The insertion offset already points after the whitespace that precedes @media in the file,
      // so we cannot add indentation at the start. Instead, we build @media directly and close
      // with \n${ind} to reposition the original block correctly.
      this.ms.appendRight(
        abs(this.ctx, primeiro.node.source!.start!.offset),
        `@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}\n${ind}`,
      )
    }

    this.edits++
    return { placedAfter: ancora ? ancora.px : 'início' }
  }

  /**
   * Sobrescreve um intervalo bruto do arquivo. Usado por operações de HTML
   * (ex.: texto de elemento, em text.ts) — diferente das outras operações
   * desta classe, que sempre trabalham em cima de nós do postcss.
   * `MagicString.overwrite` lança quando início === fim (intervalo vazio);
   * esse é o caso do elemento sem conteúdo, então usamos `appendLeft` ali.
   */
  overwriteRange(inicio: number, fim: number, texto: string): void {
    if (inicio === fim) this.ms.appendLeft(inicio, texto)
    else this.ms.overwrite(inicio, fim, texto)
    this.edits++
  }
}
