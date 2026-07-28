import * as CSSselect from 'css-select'
import type { Declaration, Rule } from 'postcss'
import type { DocContext } from './load.js'
import { findMedia, findRule, parseMediaQuery } from './convention.js'
import type { Editor } from './apply.js'

export interface PatchRequest {
  selector: string
  prop: string
  value: string
  media: string | null
  targetSelector: string
}

export type Decision =
  | { level: 1; kind: 'set-value'; rule: Rule; targets: number }
  | { level: 2; kind: 'add-decl'; rule: Rule; targets: number }
  | { level: 3; kind: 'create-rule'; media: string | null; targets: number }
  | { level: 4; kind: 'inline'; reason: string; targets: number }

/** Quantos elementos do documento o seletor atinge. Alimenta o diálogo de confirmação. */
export function countTargets(ctx: DocContext, selector: string): number {
  if (!selector.trim()) return 0
  try {
    return CSSselect.selectAll(selector, ctx.doc as never).length
  } catch {
    return 0
  }
}

/**
 * Política de gravação, na ordem da spec §7.3. Para no primeiro nível aplicável.
 * O nível 4 (inline) é fallback declarado, nunca conveniência.
 */
export function decide(ctx: DocContext, req: PatchRequest): Decision {
  const targets = countTargets(ctx, req.targetSelector)

  if (!req.selector.trim()) {
    return { level: 4, kind: 'inline', reason: 'elemento sem seletor estável', targets }
  }

  const rule = findRule(ctx, req.selector, req.media)

  if (rule) {
    const jaTem = rule.nodes.some(
      (n): n is Declaration => n.type === 'decl' && n.prop === req.prop,
    )
    return jaTem
      ? { level: 1, kind: 'set-value', rule, targets }
      : { level: 2, kind: 'add-decl', rule, targets }
  }

  return { level: 3, kind: 'create-rule', media: req.media, targets }
}

// `;`, `{` e `}` são fronteira de CSS: se passarem crus por `prop`/`value` até
// o Editor, o texto interpolado literalmente (`${prop}: ${value};`) deixa de
// ser UMA declaração e vira "o que o autor do payload quis" — uma segunda
// declaração, ou uma regra nova. `!important` é case-insensitive em CSS e
// aceita espaço entre `!` e `important`, então a checagem precisa ser regex,
// não `includes('!important')`.
const CARACTERES_DE_FRONTEIRA_CSS = /[;{}]/
const PADRAO_IMPORTANTE = /!\s*important/i

/**
 * Barreira de saneamento na FRONTEIRA do execute — antes de qualquer
 * ramo da política chegar a interpolar o texto no Editor. `prop`, `value` e
 * `selector` chegam do WebSocket (superfície real a partir do M2: cor,
 * tipografia, espaçamento); tratar como texto confiável e interpolar direto
 * é a mesma classe de defeito que este produto existe para eliminar.
 * `selector` tem a mesma exposição que `prop`/`value`: é interpolado cru em
 * `addRuleTo` (`${selector} { ${body} }`) — um `;`/`{`/`}` ali abriria ou
 * fecharia bloco tão livremente quanto em `value` (achado 2 da revisão).
 * `targetSelector` NÃO passa por aqui: só alimenta CSSselect.selectAll para
 * contar alvos, nunca é interpolado em CSS escrito no arquivo.
 */
function validarCampo(campo: 'prop' | 'value' | 'selector', texto: string): void {
  if (CARACTERES_DE_FRONTEIRA_CSS.test(texto)) {
    throw new Error(
      `${campo} contém caractere proibido pela política de gravação (; { ou }): ${JSON.stringify(texto)}`,
    )
  }
  if (PADRAO_IMPORTANTE.test(texto)) {
    throw new Error('!important é proibido pela política de gravação')
  }
}

/** Aplica a decisão no Editor. Nunca escreve !important. */
export function execute(ed: Editor, ctx: DocContext, req: PatchRequest, d: Decision): void {
  validarCampo('selector', req.selector)
  validarCampo('prop', req.prop)
  validarCampo('value', req.value)

  switch (d.kind) {
    case 'set-value':
      ed.setDeclValue(d.rule, req.prop, req.value)
      return

    case 'add-decl':
      ed.addDecl(d.rule, req.prop, req.value)
      return

    case 'create-rule': {
      if (d.media === null) {
        // sem @media: cria a regra no fim do bloco raiz
        ed.addRuleTo(ctx.root, req.selector, { [req.prop]: req.value })
        return
      }
      const existente = findMedia(ctx, d.media)
      if (existente) {
        ed.addRuleTo(existente, req.selector, { [req.prop]: req.value })
        return
      }
      const parsed = parseMediaQuery(d.media)
      if (!parsed) throw new Error(`media query não dimensional não recebe escrita automática: ${d.media}`)
      ed.ensureMedia(parsed.px, parsed.kind, req.selector, { [req.prop]: req.value })
      return
    }

    case 'inline':
      throw new Error(`fallback inline não implementado no M1 (motivo: ${d.reason})`)
  }
}
