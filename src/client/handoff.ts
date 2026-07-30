/**
 * Handoff para IA: coleta, no elemento selecionado, o contexto cirúrgico que
 * uma IA de código lê sem ambiguidade — a dor que motivou o produto inteiro.
 * A peça que ninguém mais tem: a LINHA EXATA do elemento no arquivo fonte
 * (resolvida do lado do servidor, via o índice de `parse5` que `load.ts` já
 * mantém — ver `handoff-store.ts`). Aqui, do lado do cliente, só coletamos o
 * que é observável no DOM/CSSOM da página carregada.
 */
import type { StampedRule } from '../server/stamp.js'
import { activeMedia } from './cascade.js'
import { collectCssFacts, type CssFacts } from '../../third_party/clickdeck/css-facts.js'

export interface RegraQueBate {
  selector: string
  media: string | null
  props: string[]
}

export interface ContextoElemento {
  seletor: string
  /** XPath POSICIONAL (com índices `[n]` por nome de tag) — o que desambigua "qual dos N cards" sem depender de id. */
  xpath: string
  zkId: number
  /** outerHTML do elemento, truncado (ver L_HTML). */
  html: string
  /** Irmão anterior e seguinte, resumidos e truncados (ver L_VIZ). */
  htmlVizinhos: string
  regras: RegraQueBate[]
  cssFacts: Record<string, string>
  breakpointAtivo: string | null
  /** innerText do elemento, truncado (ver L_TXT). */
  textoVisivel: string
}

// Limites por campo — evitam estourar o contexto da IA com um payload
// gigante (um elemento com HTML profundo, ou um parágrafo enorme).
const L_HTML = 1500
const L_TXT = 512
const L_VIZ = 400

const RX_ZK = /^zk-/

/**
 * Trunca preservando HTML "razoável": nunca corta no meio de uma tag aberta
 * (se o `<` mais recente não tem `>` depois dele dentro do corte, recua até
 * esse `<`). A marca `…` deixa explícito que o campo foi cortado — nunca um
 * corte silencioso.
 */
function truncar(texto: string, limite: number): string {
  if (texto.length <= limite) return texto
  let corte = texto.slice(0, limite)
  const ultimoAbre = corte.lastIndexOf('<')
  const ultimoFecha = corte.lastIndexOf('>')
  if (ultimoAbre > ultimoFecha) corte = corte.slice(0, ultimoAbre)
  return `${corte}…`
}

/**
 * XPath POSICIONAL absoluto: cada passo leva o nome da tag e o índice dela
 * entre os irmãos de MESMO nome (equivalente a `nth-of-type`). Sem id, é o
 * índice que garante que dois irmãos idênticos (ex.: 5 `.card` iguais)
 * produzam XPaths DIFERENTES — cada um resolvendo de volta ao elemento certo
 * via `document.evaluate`.
 */
export function xpathDe(el: Element): string {
  const partes: string[] = []
  let atual: Element | null = el
  while (atual) {
    let indice = 1
    let irmao = atual.previousElementSibling
    while (irmao) {
      if (irmao.nodeName === atual.nodeName) indice++
      irmao = irmao.previousElementSibling
    }
    partes.unshift(`${atual.nodeName.toLowerCase()}[${indice}]`)
    atual = atual.parentElement
  }
  return `/${partes.join('/')}`
}

/** Mesmo carimbo que overlay.ts lê — `-1` quando ausente ou inválido (não deveria acontecer: quem chama já exigiu `data-zk-id`). */
function zkIdEl(el: Element): number {
  const bruto = el.getAttribute('data-zk-id')
  const n = bruto !== null ? Number(bruto) : NaN
  return Number.isInteger(n) ? n : -1
}

/** Seletor estável: id > classes do autor > tag — mesma prioridade de `seletorDe` em overlay.ts. */
function selEstavel(el: Element): string {
  if (el.id) return `#${el.id}`
  const classes = [...el.classList].filter(c => !RX_ZK.test(c))
  if (classes.length) return classes.map(c => `.${c}`).join('')
  return el.tagName.toLowerCase()
}

function resVizinho(el: Element | null, rotulo: string): string | null {
  if (!el) return null
  return `${rotulo}: ${truncar(el.outerHTML, L_VIZ)}`
}

/** Todas as regras de `rules` cujo seletor bate no elemento — seletor que o navegador não aceita é ignorado. */
function regrasBatem(el: Element, rules: StampedRule[]): RegraQueBate[] {
  const resultado: RegraQueBate[] = []
  for (const r of rules) {
    try {
      if (el.matches(r.selector)) resultado.push({ selector: r.selector, media: r.media, props: r.props })
    } catch {
      /* seletor inválido pro navegador: nunca deveria acontecer com CSS já parseado, mas não derruba a coleta */
    }
  }
  return resultado
}

/** Achata o `CssFacts` categorizado do ClickDeck num `Record<string,string>` plano — o formato que o JSON do pedido usa. */
function achatarFatos(fatos: CssFacts): Record<string, string> {
  const saida: Record<string, string> = {}
  for (const categoria of [fatos.base, fatos.text, fatos.layout, fatos.positioning, fatos.media]) {
    for (const linha of categoria) {
      const i = linha.indexOf(': ')
      if (i === -1) continue
      saida[linha.slice(0, i)] = linha.slice(i + 2)
    }
  }
  return saida
}

/** Monta o contexto cirúrgico do elemento selecionado, pronto para virar o JSON do pedido (ver `handoff-store.ts`). */
export function coletarContexto(el: Element, rules: StampedRule[]): ContextoElemento {
  const anterior = resVizinho(el.previousElementSibling, 'anterior')
  const seguinte = resVizinho(el.nextElementSibling, 'seguinte')
  const htmlVizinhos = [anterior, seguinte].filter((v): v is string => v !== null).join(' · ') || '(nenhum irmão)'

  const elHtml = el as HTMLElement
  return {
    seletor: selEstavel(el),
    xpath: xpathDe(el),
    zkId: zkIdEl(el),
    html: truncar(el.outerHTML, L_HTML),
    htmlVizinhos,
    regras: regrasBatem(el, rules),
    cssFacts: achatarFatos(collectCssFacts(elHtml)),
    breakpointAtivo: activeMedia(rules),
    textoVisivel: truncar(elHtml.innerText ?? el.textContent ?? '', L_TXT),
  }
}
