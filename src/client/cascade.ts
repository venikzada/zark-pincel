import type { StampedRule } from '../server/stamp.js'

export interface Governing {
  selector: string
  media: string | null
  specificity: number
}

/**
 * Especificidade como número único comparável: a*10000 + b*100 + c.
 * Suficiente para desempate — não precisamos do vetor completo.
 */
export function specificityOf(selector: string): number {
  const limpo = selector
    .replace(/::[\w-]+(\([^)]*\))?/g, '')      // pseudo-elementos não contam como classe
    .replace(/\s*[>+~]\s*/g, ' ')

  const ids = (limpo.match(/#[\w-]+/g) ?? []).length
  const classes = (limpo.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+(\([^)]*\))?/g) ?? []).length
  const tipos = (limpo.match(/(^|\s)[a-zA-Z][\w-]*/g) ?? []).length

  return ids * 10000 + classes * 100 + tipos
}

/** Descobre qual @media dimensional está ativo agora. O mais estreito vence. */
export function activeMedia(
  rules: StampedRule[],
  matcher: (q: string) => boolean = q => window.matchMedia(q).matches,
): string | null {
  const dimensionais = [...new Set(rules.map(r => r.media).filter((m): m is string => m !== null))]
    .filter(m => /(min|max)-width/.test(m))
    .filter(matcher)

  if (dimensionais.length === 0) return null

  // desempate: max-width menor é mais específico; min-width maior é mais específico
  return dimensionais.sort((a, b) => {
    const pa = Number(/(\d+)px/.exec(a)?.[1] ?? 0)
    const pb = Number(/(\d+)px/.exec(b)?.[1] ?? 0)
    const aMax = a.includes('max-width')
    return aMax ? pa - pb : pb - pa
  })[0] ?? null
}

/**
 * Qual regra governa a propriedade neste elemento, dentro do @media ativo.
 * Espelha o que o motor do Chrome faz — validado contra CSS.getMatchedStylesForNode.
 */
export function resolveGoverning(
  el: Element,
  prop: string,
  rules: StampedRule[],
  mediaAtivo: string | null,
): Governing | null {
  let melhor: Governing | null = null

  for (const r of rules) {
    if (r.media !== mediaAtivo) continue
    if (!r.props.includes(prop)) continue

    let bate = false
    try {
      bate = el.matches(r.selector)
    } catch {
      continue                                   // seletor que o navegador não aceita
    }
    if (!bate) continue

    const esp = specificityOf(r.selector)
    // empate vai para a última declarada, como manda a cascata
    if (!melhor || esp >= melhor.specificity) {
      melhor = { selector: r.selector, media: r.media, specificity: esp }
    }
  }

  return melhor
}
