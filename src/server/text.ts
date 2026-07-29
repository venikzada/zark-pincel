import type { DocContext } from './load.js'
import type { Editor } from './apply.js'
import { elementoPorZkId } from './zkid.js'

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
 * Substitui o texto do elemento carimbado `zkId`. Recusa elementos que
 * contenham outros elementos — trocar o conteúdo ali apagaria a estrutura
 * que o autor escreveu (ex.: um `<strong>` dentro do parágrafo).
 */
export function setText(ed: Editor, ctx: DocContext, zkId: number, texto: string): void {
  const el = elementoPorZkId(ctx, zkId)
  if (!el) throw new Error(`elemento ${zkId} não encontrado no arquivo`)

  const temFilhoElemento = (el.childNodes ?? []).some(n => n.type === 'tag' || n.type === 'script')
  if (temFilhoElemento) {
    throw new Error('elemento tem filhos elementares — editar o texto apagaria a estrutura')
  }

  const faixa = findTextRange(ctx, zkId)
  if (!faixa) throw new Error('elemento não tem tag de fechamento no arquivo')

  ed.overwriteRange(faixa[0], faixa[1], escapeHtmlText(texto))
}
