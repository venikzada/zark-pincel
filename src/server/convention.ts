import type { AtRule, Rule } from 'postcss'
import type { DocContext } from './load.js'

export type Convention = 'mobile-first' | 'desktop-first' | 'indefinido'

export interface Breakpoint {
  kind: 'min' | 'max'
  px: number
  node: AtRule
}

export interface ConventionInfo {
  convention: Convention
  min: number
  max: number
  bps: Breakpoint[]
}

/**
 * Lê uma media query dimensional em px. Devolve null para tudo que não for isso.
 * A regex exige `\)` logo depois do número (+ espaço opcional): sem essa
 * fronteira, `900pxzzz` casava "900" e aceitava a query como se fosse
 * `(max-width: 900px)` válida — silenciosamente, numa função que decide
 * onde o CSS cai.
 */
export function parseMediaQuery(params: string): { kind: 'min' | 'max'; px: number } | null {
  const min = /min-width:\s*(\d+)px\s*\)/i.exec(params)
  if (min) return { kind: 'min', px: Number(min[1]) }
  const max = /max-width:\s*(\d+)px\s*\)/i.exec(params)
  if (max) return { kind: 'max', px: Number(max[1]) }
  return null
}

/**
 * Determina se o arquivo é escrito mobile-first ou desktop-first,
 * contando min-width contra max-width. Empate é 'indefinido'.
 */
export function detectConvention(ctx: DocContext): ConventionInfo {
  let min = 0
  let max = 0
  const bps: Breakpoint[] = []

  ctx.root.walkAtRules('media', at => {
    const parsed = parseMediaQuery(at.params)
    if (!parsed) return                     // prefers-reduced-motion, print, etc.
    if (parsed.kind === 'min') min++
    else max++
    bps.push({ ...parsed, node: at })
  })

  const convention: Convention = min > max ? 'mobile-first' : max > min ? 'desktop-first' : 'indefinido'
  return { convention, min, max, bps }
}

/** Params do @media que contém a regra, ou null se ela está na raiz (ou dentro de outra at-rule). */
export function mediaOf(rule: Rule): string | null {
  const parent = rule.parent
  return parent && parent.type === 'atrule' && (parent as AtRule).name === 'media'
    ? (parent as AtRule).params
    : null
}

/**
 * Uma regra é editável pelo M1 quando NENHUM ancestral é uma at-rule
 * diferente de @media. `@supports`, `@keyframes`, `@layer`, `@container` etc.
 * mudam o que a regra dentro deles significa (condicional, não-cascata,
 * seletor de porcentagem) — tratá-las como "regra da raiz" faz o motor
 * escrever no bloco errado e a tela não mudar (I1). A spec §9.2 previa
 * degradar para "só editar valor existente"; a correção mínima aqui é
 * marcar como não-editável e nunca oferecer essas regras para escrita.
 */
export function isEditableRule(rule: Rule): boolean {
  let node = rule.parent
  while (node && node.type === 'atrule') {
    // postcss não expõe `Container.parent` como união discriminada — depois
    // de confirmar `type === 'atrule'` o cast nomeado é a única forma de
    // enxergar `.name` sem `any`.
    if ((node as AtRule).name !== 'media') return false
    node = node.parent
  }
  return true
}

export function findRule(ctx: DocContext, selector: string, mediaParams: string | null = null): Rule | null {
  let found: Rule | null = null
  ctx.root.walkRules(r => {
    if (found || !isEditableRule(r)) return
    if (r.selector === selector && mediaOf(r) === mediaParams) found = r
  })
  return found
}

export function findMedia(ctx: DocContext, params: string): AtRule | null {
  let found: AtRule | null = null
  ctx.root.walkAtRules('media', at => {
    if (!found && at.params === params) found = at
  })
  return found
}
