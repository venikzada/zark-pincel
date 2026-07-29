/**
 * Saneamento de HTML do lado do CLIENTE — usa DOM nativo (`<template>`), NUNCA
 * `parse5`. `parse5` é dependência pesada e sem propósito no navegador: o
 * esbuild arrastava o módulo inteiro pro bundle do overlay, que saltou de
 * ~10 KB pra 308 KB por causa disso sozinho. O navegador já sabe fazer parse
 * de HTML — é só usar a API que ele já tem.
 *
 * Isto NÃO é a barreira que importa de verdade: o servidor sempre saneia de
 * novo antes de gravar em disco (`../server/sanitize-html.ts`, com `parse5`)
 * — nunca se confia cegamente no que chega pela rede. Este saneamento aqui é
 * só o que o USUÁRIO vê refletido na tela antes de mandar, e o que evita
 * mandar lixo óbvio pela rede à toa.
 *
 * A lista branca (quais tags/atributos sobrevivem) mora em
 * `../shared/sanitize-html-data.ts`, compartilhada com a implementação irmã
 * do servidor. `test/shared/sanitize-html-agreement.test.ts` prova que as
 * duas concordam nos mesmos casos.
 */
import { TAGS_INLINE_PERMITIDAS, TAGS_PERIGOSAS, atributoSobrevive } from '../shared/sanitize-html-data.js'

export { TAGS_INLINE_PERMITIDAS }

/**
 * Percorre os filhos de `origem` e reconstrói a versão saneada dentro de
 * `destino` — mesma recursão da implementação do servidor, só que sobre nós
 * DOM reais em vez da árvore do `parse5`.
 */
function sanitizarFilhos(origem: Node, destino: Node, doc: Document): void {
  for (const filho of Array.from(origem.childNodes)) {
    if (filho.nodeType === Node.TEXT_NODE) {
      destino.appendChild(filho.cloneNode(true))
      continue
    }
    if (filho.nodeType !== Node.ELEMENT_NODE) continue   // comentário/doctype perdido: descarta

    const el = filho as Element
    const tag = el.tagName.toLowerCase()

    if (TAGS_PERIGOSAS.has(tag)) {
      // nó inteiro (tag + conteúdo) vira TEXTO — inerte, e o serializer final
      // (destino.innerHTML na saída) escapa `<`/`>`/`&` dele como qualquer texto.
      destino.appendChild(doc.createTextNode(el.outerHTML))
      continue
    }

    if (!TAGS_INLINE_PERMITIDAS.has(tag)) {
      sanitizarFilhos(el, destino, doc)   // "desembrulha": conteúdo sobrevive, só a tag some
      continue
    }

    const novo = doc.createElement(tag)
    for (const attr of Array.from(el.attributes)) {
      if (atributoSobrevive(tag, attr.name, attr.value)) novo.setAttribute(attr.name, attr.value)
    }
    sanitizarFilhos(el, novo, doc)
    destino.appendChild(novo)
  }
}

/**
 * Sanitiza um fragmento de HTML pro allowlist de formatação inline — mesma
 * regra e mesmo resultado (por caso) que `../server/sanitize-html.ts`, só que
 * usando `<template>` (parse de fragmento nativo do navegador) em vez de
 * `parse5`. `<template>.innerHTML` parseia em modo de fragmento (mesmo
 * contexto que `parse5.parseFragment` usa por padrão), então `<script>`/
 * `<style>` viram elemento com conteúdo cru (nunca executam) igual nos dois
 * lados.
 */
export function sanitizeInlineHtml(html: string): string {
  const origem = document.createElement('template')
  origem.innerHTML = html

  const destino = document.createElement('template')
  sanitizarFilhos(origem.content, destino.content, document)

  return destino.innerHTML
}
