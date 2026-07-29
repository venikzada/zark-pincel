/**
 * Allowlist de formatação inline + sanitização de HTML — compartilhado entre
 * cliente e servidor (C9, defeito 2). O cliente usa `TAGS_INLINE_PERMITIDAS`
 * pra decidir se um elemento pode entrar em edição de texto sem apagar
 * estrutura (`podeEditarTexto`); os dois lados usam `sanitizeInlineHtml` pra
 * decidir o que sobrevive no HTML final — o cliente antes de mandar pela
 * rede, o servidor de novo antes de gravar em disco, porque nunca se confia
 * cegamente no que chega pela borda de rede (a mesma disciplina de
 * `validarCampo` em policy.ts).
 *
 * Baseado em `parse5` (já dependência do projeto) em vez de regex: HTML tem
 * regras de aninhamento/escaping demais pra um regex tratar com segurança, e
 * o servidor não tem DOM real disponível — só o cliente tem `document`. Puro
 * JS sem APIs de Node, então o esbuild empacota isto sem problema pro
 * navegador também (ver bundle.ts).
 */
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

type No = DefaultTreeAdapterTypes.ChildNode
type Elemento = DefaultTreeAdapterTypes.Element | DefaultTreeAdapterTypes.Template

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
 * fez pra texto simples (ver `escaparComoTexto`).
 */
const TAGS_PERIGOSAS = new Set(['script', 'style', 'iframe', 'object', 'embed'])

function ehElemento(no: No): no is Elemento {
  return no.nodeName !== '#text' && no.nodeName !== '#comment' && no.nodeName !== '#documentType'
}

/** Só `href` em `<a>` sobrevive — nunca com esquema `javascript:` — e nenhum outro atributo (nunca evento). */
function limparAtributos(tag: string, attrs: DefaultTreeAdapterTypes.Element['attrs']): DefaultTreeAdapterTypes.Element['attrs'] {
  return attrs.filter(a => tag === 'a' && a.name.toLowerCase() === 'href' && !/^\s*javascript:/i.test(a.value))
}

/** Serializa o nó perigoso INTEIRO (tag + conteúdo) como um nó de TEXTO — o serializer final escapa `<`/`>`/`&` dele como qualquer texto. */
function escaparComoTexto(no: Elemento): DefaultTreeAdapterTypes.TextNode {
  return { nodeName: '#text', value: parse5.serializeOuter(no), parentNode: null }
}

function sanitizeNos(nos: No[]): No[] {
  const out: No[] = []
  for (const no of nos) {
    if (!ehElemento(no)) {
      if (no.nodeName === '#text') out.push(no)
      continue   // comentário/doctype perdido dentro do fragmento: descarta, não tem por que sobreviver
    }

    const tag = no.tagName.toLowerCase()
    if (TAGS_PERIGOSAS.has(tag)) {
      out.push(escaparComoTexto(no))
      continue
    }

    const filhos = sanitizeNos(no.childNodes)
    if (!TAGS_INLINE_PERMITIDAS.has(tag)) {
      out.push(...filhos)   // "desembrulha": mantém o conteúdo, descarta só a tag não reconhecida
      continue
    }

    out.push({ ...no, attrs: limparAtributos(tag, no.attrs), childNodes: filhos })
  }
  return out
}

/**
 * Sanitiza um fragmento de HTML pro allowlist de formatação inline.
 * `<script>`/`<style>`/`<iframe>`/`<object>`/`<embed>` viram texto escapado
 * (inerte, nunca executam); qualquer outra tag fora da lista é desembrulhada
 * (conteúdo sobrevive, só a tag some); tags permitidas perdem todo atributo
 * exceto `href` em `<a>` (nunca `javascript:`). Chamado nos dois lados —
 * ver comentário do módulo.
 */
export function sanitizeInlineHtml(html: string): string {
  const frag = parse5.parseFragment(html)
  const limpo = sanitizeNos(frag.childNodes)
  return parse5.serialize({ nodeName: '#document-fragment', childNodes: limpo })
}
