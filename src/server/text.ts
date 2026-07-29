import type { DocContext } from './load.js'
import type { Editor } from './apply.js'
import { elementoPorZkId, type NoDeTexto } from './zkid.js'
import { sanitizeInlineHtml, TAGS_INLINE_PERMITIDAS } from '../shared/sanitize-html.js'

/**
 * Escapa o que quebraria o markup. NÃO escapa aspas: o texto vai para
 * conteúdo de elemento, não para valor de atributo, e escapar aspas ali
 * sujaria o arquivo sem necessidade nenhuma.
 */
export function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Intervalo [início, fim) do CONTEÚDO do elemento no arquivo — entre o fim da
 * tag de abertura e o início da tag de fechamento. `null` quando o elemento
 * não existe ou não tem tag de fechamento no arquivo (ex.: `<img>`).
 */
export function findTextRange(ctx: DocContext, zkId: number): [number, number] | null {
  const el = elementoPorZkId(ctx, zkId)
  const loc = el?.sourceCodeLocation
  if (!loc?.startTag || !loc.endTag) return null
  return [loc.startTag.endOffset, loc.endTag.startOffset]
}

/**
 * Verdadeiro se algum descendente de `nos` é um elemento fora do allowlist de
 * formatação inline (`TAGS_INLINE_PERMITIDAS`, compartilhado com o
 * `podeEditarTexto` do cliente) — bloco, mídia, formulário, ou qualquer outra
 * estrutura que a edição de texto destruiria. Nó de texto/comentário não
 * conta; a checagem é recursiva porque um `<div>` alguns níveis abaixo de um
 * `<em>` continua sendo estrutura que não pode ser apagada silenciosamente.
 * Espelha `apenasInlinePermitido` de edit-text.ts — o servidor NUNCA confia
 * cegamente que o cliente já recusou: se um cliente desatualizado (ou uma
 * mensagem manual pelo WebSocket) tentar editar um elemento com bloco dentro,
 * a recusa acontece aqui também.
 */
function contemEstruturaNaoInline(nos: NoDeTexto[] | undefined): boolean {
  for (const n of nos ?? []) {
    if (n.type !== 'tag' && n.type !== 'script' && n.type !== 'style') continue   // texto/comentário: não é estrutura
    if (!TAGS_INLINE_PERMITIDAS.has((n.name ?? '').toLowerCase())) return true
    if (contemEstruturaNaoInline(n.children)) return true
  }
  return false
}

/**
 * Substitui o conteúdo do elemento carimbado `zkId`. Recusa elementos que
 * contenham estrutura fora do allowlist inline — trocar o conteúdo ali
 * apagaria estrutura que a edição não sabe reconstruir (ex.: um `<div>`
 * dentro do parágrafo). Formatação inline simples (`<em>`, `<strong>`, ...)
 * é permitida: `texto` chega como HTML (já saneado pelo cliente em
 * `sanitizeInlineHtml`) e passa pela MESMA sanitização aqui de novo — o
 * servidor nunca escreve em disco o que confiou cegamente vir da rede.
 */
export function setText(ed: Editor, ctx: DocContext, zkId: number, texto: string): void {
  const el = elementoPorZkId(ctx, zkId)
  if (!el) throw new Error(`elemento ${zkId} não encontrado no arquivo`)

  if (contemEstruturaNaoInline(el.childNodes)) {
    throw new Error('elemento tem filhos que não são formatação inline permitida — editar o texto apagaria a estrutura')
  }

  const faixa = findTextRange(ctx, zkId)
  if (!faixa) throw new Error('elemento não tem tag de fechamento no arquivo')

  ed.overwriteRange(faixa[0], faixa[1], sanitizeInlineHtml(texto))
}
