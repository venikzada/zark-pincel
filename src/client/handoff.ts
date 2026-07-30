/**
 * Handoff para IA: coleta, no elemento selecionado, o contexto cirúrgico que
 * uma IA de código lê sem ambiguidade — a dor que motivou o produto inteiro.
 *
 * Defeito corrigido aqui (ver handoff-fonte-report.md): este módulo NÃO monta
 * mais `html`/`htmlVizinhos` a partir do DOM vivo. `outerHTML` inclui três
 * contaminações de origens diferentes — `data-zk-id` (nosso carimbo, que a
 * IA podia copiar de volta pro entregável do cliente), `style="…"` (preview
 * que `overlay.ts` aplica via `style.setProperty` depois de cada edição, só
 * pra feedback visual — nunca existiu no arquivo) e atributos que o
 * JavaScript da PRÓPRIA página do usuário acrescenta em runtime (ex.: `href`
 * resolvido, `target`, `rel`). Mostrar isso à IA como se fosse o arquivo é
 * pior que não dar contexto nenhum: parece preciso e não é.
 *
 * O HTML que a IA precisa ver — o que ela vai de fato editar — só existe de
 * verdade no ARQUIVO FONTE. Por isso `htmlNoFonte`/`htmlVizinhosNoFonte` são
 * produzidos do lado do SERVIDOR (`handoff-store.ts`), fatiando o arquivo via
 * `sourceCodeLocation` do `parse5` — o mesmo índice que já resolve `zkId` →
 * linha. Aqui, do lado do cliente, só coletamos o que É OBSERVÁVEL no
 * DOM/CSSOM da página carregada e que o arquivo fonte NÃO diz: como o
 * elemento se comporta (fatos de CSS computado, tamanho, breakpoint ativo,
 * texto renderizado) — nunca a marcação em si.
 */
import type { StampedRule } from '../server/stamp.js'
import { activeMedia } from './cascade.js'
import { collectCssFacts, type CssFacts } from '../../third_party/clickdeck/css-facts.js'

export interface RegraQueBate {
  selector: string
  media: string | null
  props: string[]
}

/**
 * Contexto de RUNTIME: tudo que só existe observando a página carregada no
 * navegador (CSSOM computado, geometria, breakpoint, texto renderizado) —
 * nada aqui descreve a MARCAÇÃO do elemento, só o seu COMPORTAMENTO. É este
 * (e só este) objeto que o cliente manda pro servidor no handoff; o servidor
 * completa com `htmlNoFonte`/`htmlVizinhosNoFonte` (ver `handoff-store.ts`)
 * antes de gravar o pedido.
 */
export interface ContextoElemento {
  seletor: string
  /** XPath POSICIONAL (com índices `[n]` por nome de tag) — o que desambigua "qual dos N cards" sem depender de id. */
  xpath: string
  zkId: number
  regras: RegraQueBate[]
  cssFacts: Record<string, string>
  breakpointAtivo: string | null
  /** innerText do elemento, truncado (ver L_TXT). */
  textoVisivel: string
}

// Limite do campo de texto visível — evita estourar o contexto da IA com um
// payload gigante (um parágrafo enorme). Os limites de HTML (html/vizinhos)
// moraram aqui antes da correção; agora vivem em `handoff-store.ts`, junto
// com quem de fato monta esses campos a partir do arquivo fonte.
const L_TXT = 512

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

/**
 * Monta o contexto de RUNTIME do elemento selecionado — a metade que só o
 * navegador sabe. O servidor completa com `htmlNoFonte`/`htmlVizinhosNoFonte`
 * (a partir do arquivo, não do DOM) antes de gravar o pedido — ver
 * `handoff-store.ts` e o dispatcher de `handoff` em `serve.ts`.
 */
export function coletarContexto(el: Element, rules: StampedRule[]): ContextoElemento {
  const elHtml = el as HTMLElement
  return {
    seletor: selEstavel(el),
    xpath: xpathDe(el),
    zkId: zkIdEl(el),
    regras: regrasBatem(el, rules),
    cssFacts: achatarFatos(collectCssFacts(elHtml)),
    breakpointAtivo: activeMedia(rules),
    textoVisivel: truncar(elHtml.innerText ?? el.textContent ?? '', L_TXT),
  }
}
