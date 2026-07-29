/**
 * Dados PUROS do allowlist de formatação inline — sem `parse5`, sem DOM,
 * sem nenhuma API específica de ambiente. Compartilhado pelas DUAS
 * implementações de `sanitizeInlineHtml` (servidor via `parse5`, cliente via
 * DOM nativo — ver `src/server/sanitize-html.ts` e `src/client/sanitize-html.ts`).
 *
 * Existe como arquivo próprio (em vez de as duas implementações
 * reimplementarem cada uma sua cópia da lista) porque a lista É a regra de
 * segurança — duas cópias divergindo silenciosamente com o tempo seria pior
 * do que qualquer duplicação de código de travessia.
 */

/**
 * Tags de formatação inline que sobrevivem à edição de texto — o que os
 * títulos/parágrafos da landing legitimamente usam (itálico laranja via
 * `<em>`, negrito, links). Qualquer outra tag (bloco, mídia, formulário)
 * já é barrada mais cedo, no momento de ENTRAR em edição — ver
 * `podeEditarTexto` em src/client/edit-text.ts.
 */
export const TAGS_INLINE_PERMITIDAS = new Set([
  'em', 'strong', 'b', 'i', 'span', 'a', 'code', 'small', 'sub', 'sup', 'br', 'mark', 'u',
])

/**
 * Tags cujo conteúdo é código/recurso, não texto do autor — nunca sobrevivem
 * como elemento. Em vez de descartar em silêncio, o nó inteiro (tag +
 * conteúdo) vira TEXTO escapado — o autor vê o que tentou colar, só que
 * inerte, o mesmo efeito prático do escape cru que `escapeHtmlText` sempre
 * fez pra texto simples.
 */
export const TAGS_PERIGOSAS = new Set(['script', 'style', 'iframe', 'object', 'embed'])

/**
 * Só `href` em `<a>` sobrevive — nunca com esquema `javascript:` — e nenhum
 * outro atributo (nunca evento, nunca `style`). Pura função de decisão sobre
 * um único par nome/valor — as duas implementações chamam isto pra cada
 * atributo de cada elemento permitido, em vez de cada uma reimplementar a
 * mesma checagem com sua própria estrutura de atributo nativa.
 */
export function atributoSobrevive(tag: string, nome: string, valor: string): boolean {
  return tag === 'a' && nome.toLowerCase() === 'href' && !/^\s*javascript:/i.test(valor)
}
