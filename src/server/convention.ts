import type { AtRule, Rule } from 'postcss'
import type { DocContext, FonteCss } from './load.js'

export type Convention = 'mobile-first' | 'desktop-first' | 'indefinido'

export interface Breakpoint {
  kind: 'min' | 'max'
  px: number
  node: AtRule
  /**
   * A fonte (`FonteCss`) de onde `node` veio. Existe porque `node.source` traz
   * offsets RELATIVOS ao texto daquela fonte, nunca globais — somar a base de
   * uma fonte diferente ao offset de `node` aponta pra uma posição sem
   * sentido no arquivo errado (`abs(fonteErrada, node.source.end.offset)`).
   * Quem usa um `Breakpoint` como âncora de escrita (`ensureMedia` em
   * `apply.ts`) precisa filtrar por esta fonte ANTES de escolher a âncora —
   * nunca pegar emprestado o nó de uma folha pra escrever noutra.
   */
  fonte: FonteCss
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
 * Determina se o PROJETO é escrito mobile-first ou desktop-first, contando
 * min-width contra max-width em TODAS as fontes (`ctx.fontes`) — não só na de
 * compatibilidade. Olhar uma folha só erra a convenção sempre que o projeto
 * tiver `tokens.css` + `components.css`: o breakpoint pode estar inteiro numa
 * folha que a fonte de compatibilidade nem enxerga, e é essa convenção que
 * decide onde um `@media` novo é inserido. Empate é 'indefinido'.
 */
export function detectConvention(ctx: DocContext): ConventionInfo {
  let min = 0
  let max = 0
  const bps: Breakpoint[] = []

  for (const fonte of ctx.fontes) {
    fonte.root.walkAtRules('media', at => {
      const parsed = parseMediaQuery(at.params)
      if (!parsed) return                     // prefers-reduced-motion, print, etc.
      if (parsed.kind === 'min') min++
      else max++
      bps.push({ ...parsed, node: at, fonte })
    })
  }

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

/**
 * Acha a regra que GOVERNA o elemento — a que vence a cascata, não a
 * primeira que casar. Percorre `ctx.fontes` em ordem CRESCENTE de `ordem` (a
 * posição na cascata) e, dentro de cada fonte, em ordem de documento; a
 * última correspondência do conjunto inteiro é a devolvida. Duas folhas
 * declarando o mesmo seletor — `tokens.css` com um `.card` base e
 * `components.css` sobrescrevendo — é o caso NORMAL de um projeto com
 * design system em arquivo separado, não uma exceção: devolver a primeira
 * (como antes desta task) apontaria a escrita pra regra que o navegador
 * ignora.
 */
export function findRule(ctx: DocContext, selector: string, mediaParams: string | null = null): Rule | null {
  let found: Rule | null = null
  const fontesEmOrdem = [...ctx.fontes].sort((a, b) => a.ordem - b.ordem)
  for (const fonte of fontesEmOrdem) {
    fonte.root.walkRules(r => {
      if (!isEditableRule(r)) return
      if (r.selector === selector && mediaOf(r) === mediaParams) found = r
    })
  }
  return found
}

/** Acha o bloco `@media` com estes `params` dentro da fonte informada. */
export function findMedia(fonte: FonteCss, params: string): AtRule | null
/**
 * @deprecated Use `findMedia(fonte, params)`. Busca só na fonte de
 * COMPATIBILIDADE (a primeira fonte inline) — mesmo padrão de `abs()` em
 * `load.ts`: existe só para não quebrar quem ainda não migrou para N fontes
 * (`apply.ts`/`policy.ts`, que migram na Task 4). Documento sem fonte inline
 * não tem fonte de compatibilidade e a busca devolve `null`.
 */
export function findMedia(ctx: DocContext, params: string): AtRule | null
export function findMedia(x: FonteCss | DocContext, params: string): AtRule | null {
  // `'fontes' in x` distingue DocContext (tem `fontes`) de FonteCss (não
  // tem) sem precisar de `any` — mesmo truque do `abs()` overload.
  const fonte = 'fontes' in x ? (x.fontes.find(f => f.tipo === 'inline') ?? null) : x
  if (!fonte) return null

  let found: AtRule | null = null
  fonte.root.walkAtRules('media', at => {
    if (!found && at.params === params) found = at
  })
  return found
}
