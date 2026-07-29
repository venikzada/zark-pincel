/**
 * Saneamento de HTML do lado do SERVIDOR — a barreira que importa de verdade
 * (nunca se confia cegamente no que o cliente já saneou, mesma disciplina de
 * `validarCampo` em policy.ts). Usa `parse5` (já dependência do projeto) em
 * vez de regex: HTML tem regras de aninhamento/escaping demais pra um regex
 * tratar com segurança, e o servidor não tem DOM real disponível.
 *
 * A lista branca (quais tags/atributos sobrevivem) mora em
 * `../shared/sanitize-html-data.ts`, junto com a implementação IRMÃ do
 * cliente (`../client/sanitize-html.ts`, que usa DOM nativo em vez de
 * `parse5` — ver o comentário lá do porquê: `parse5` inteiro no bundle do
 * navegador inchava o overlay de 10 KB para 308 KB). `test/shared/
 * sanitize-html-agreement.test.ts` prova que as duas concordam.
 */
import * as parse5 from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { TAGS_INLINE_PERMITIDAS, TAGS_PERIGOSAS, atributoSobrevive } from '../shared/sanitize-html-data.js'

export { TAGS_INLINE_PERMITIDAS }

type No = DefaultTreeAdapterTypes.ChildNode
type Elemento = DefaultTreeAdapterTypes.Element | DefaultTreeAdapterTypes.Template

function ehElemento(no: No): no is Elemento {
  return no.nodeName !== '#text' && no.nodeName !== '#comment' && no.nodeName !== '#documentType'
}

/** Filtra os atributos do elemento pela regra compartilhada (ver `atributoSobrevive`). */
function limparAtributos(tag: string, attrs: DefaultTreeAdapterTypes.Element['attrs']): DefaultTreeAdapterTypes.Element['attrs'] {
  return attrs.filter(a => atributoSobrevive(tag, a.name, a.value))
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
 * exceto `href` em `<a>` (nunca `javascript:`).
 */
export function sanitizeInlineHtml(html: string): string {
  const frag = parse5.parseFragment(html)
  const limpo = sanitizeNos(frag.childNodes)
  return parse5.serialize({ nodeName: '#document-fragment', childNodes: limpo })
}
