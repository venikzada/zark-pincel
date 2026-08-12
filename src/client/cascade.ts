import type { StampedRule } from '../server/stamp.js'

export interface Governing {
  selector: string
  media: string | null
  specificity: number
  /**
   * Valor CRU declarado pelo autor na regra vencedora, para a propriedade
   * pedida — `null` quando a regra não trouxe `values` (literal de teste
   * antigo) ou (o que não deveria acontecer) não tem a propriedade. É o que
   * permite escalar a NOTAÇÃO (clamp/simples) em vez do computado.
   */
  value: string | null
}

/** Especificidade de UM seletor simples (sem vírgula). Ver specificityOf. */
function especificidadeDeUmSeletor(selector: string): number {
  const limpo = selector
    .replace(/::[\w-]+(\([^)]*\))?/g, '')      // pseudo-elementos não contam como classe
    .replace(/\s*[>+~]\s*/g, ' ')

  const ids = (limpo.match(/#[\w-]+/g) ?? []).length
  const classes = (limpo.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+(\([^)]*\))?/g) ?? []).length
  const tipos = (limpo.match(/(^|\s)[a-zA-Z][\w-]*/g) ?? []).length

  return ids * 10000 + classes * 100 + tipos
}

/**
 * Especificidade como número único comparável: a*10000 + b*100 + c.
 * Suficiente para desempate — não precisamos do vetor completo.
 *
 * Seletor com vírgula é uma LISTA de seletores simples, cada um avaliado
 * separadamente pela cascata — não é "mais específico" por listar mais
 * seletores. Somar as partes fazia `.a, .b` (200) vencer `.card` (100) por
 * puro acidente de como o autor escreveu o CSS; a especificidade real da
 * lista é a do seletor mais específico dentro dela.
 */
export function specificityOf(selector: string): number {
  return Math.max(...selector.split(',').map(especificidadeDeUmSeletor))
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

  // Quanto MAIOR a chave, mais específica a query.
  // Entre max-width, a mais estreita vence; entre min-width, a maior vence.
  // Misturando os dois tipos, max-width prevalece — escolha determinística e
  // documentada, já que o corpus alvo é desktop-first.
  const chave = (q: string): number => {
    const px = Number(/(\d+)px/.exec(q)?.[1] ?? 0)
    return q.includes('max-width') ? 1_000_000 - px : px
  }
  return [...dimensionais].sort((a, b) => chave(b) - chave(a))[0] ?? null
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
    if (r.media !== null && r.media !== mediaAtivo) continue   // regra base (media:null) sempre se aplica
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
      melhor = { selector: r.selector, media: r.media, specificity: esp, value: r.values?.[prop] ?? null }
    }
  }

  return melhor
}

/**
 * Atualiza `rules` (a MESMA referência que `__ZK_RULES` aponta, capturada
 * uma vez no carregamento da página) com o valor que o servidor ACABOU de
 * gravar. Sem isto, o segundo A+/A- (ou seta) recalcula a partir do valor
 * ORIGINAL do carregamento, não do que acabou de ser escrito — o ajuste
 * converge pra um ponto fixo em vez de acumular (C9, defeito 1: a mesma
 * classe do bug do `sha` desatualizado já corrigido em bootstrap.ts, só que
 * pra `__ZK_RULES` em vez do sha).
 *
 * Atualiza a entrada existente (mesma FOLHA, mesmo par seletor+media) se
 * houver — o caso normal (nível 1/2, edita a regra que já existia). Cria uma
 * entrada nova quando a gravação criou uma regra que `rules` ainda não
 * conhecia: nível 3 (regra nova pro seletor original) ou nível 5 do "só este"
 * (a classe modificadora nunca existiu em `rules` antes da primeira edição
 * "só este"). Mutação in-place de propósito — é a mesma referência que
 * `resolveGoverning` vai ler da próxima vez que ALGUM elemento for
 * selecionado.
 *
 * A FOLHA (`written.fonte`, a `ordem` que o servidor ecoa) faz parte da
 * identidade da entrada, e não é detalhe: `tokens.css` e `components.css`
 * declarando o mesmo `.card` produzem DUAS entradas com o mesmo par
 * seletor+media, e o servidor grava na de ordem MAIOR (a que governa). Casar
 * só por seletor+media achava a PRIMEIRA — a que o navegador ignora — e
 * deixava a governante com o valor do carregamento. O passo seguinte
 * escalava o valor obsoleto contra o computado real e gravava um número
 * MENOR do que o já gravado: apertar "aumentar" diminuía o arquivo.
 *
 * `fonte` ausente (literal de teste anterior a este campo) volta ao
 * casamento por seletor+media — nunca deixa de achar uma entrada que antes
 * achava.
 */
export function applyWrittenValue(
  rules: StampedRule[],
  written: { selector: string; media: string | null; prop: string; value: string; fonte?: number },
): void {
  const existente = rules.find(r =>
    r.selector === written.selector
    && r.media === written.media
    && (written.fonte === undefined || r.fonte === written.fonte),
  )
  if (existente) {
    existente.values = { ...existente.values, [written.prop]: written.value }
    if (!existente.props.includes(written.prop)) existente.props = [...existente.props, written.prop]
    return
  }
  rules.push({
    selector: written.selector,
    media: written.media,
    props: [written.prop],
    values: { [written.prop]: written.value },
    fonte: written.fonte,
  })
}
