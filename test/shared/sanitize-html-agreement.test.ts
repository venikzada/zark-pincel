// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { sanitizeInlineHtml as sanitizeServidor } from '../../src/server/sanitize-html.js'
import { sanitizeInlineHtml as sanitizeCliente } from '../../src/client/sanitize-html.js'

/**
 * A garantia central desta divisão (Parte 0 do M2): duas implementações,
 * UMA lista branca compartilhada (`../../src/shared/sanitize-html-data.ts`).
 * O servidor usa `parse5` (a barreira que importa de verdade); o cliente usa
 * DOM nativo (`<template>`), pra não arrastar `parse5` inteiro pro bundle do
 * navegador (308 KB -> a meta é <40 KB, ver `test/server/bundle.test.ts`).
 *
 * Rodar sob `happy-dom`: o servidor (`parse5`, puro JS) funciona igual em
 * qualquer ambiente; só o cliente PRECISA de `document`/`<template>`.
 */
describe('sanitizeInlineHtml — servidor (parse5) e cliente (DOM nativo) concordam', () => {
  const casos: Array<[string, string]> = [
    ['<script>alert(1)</script>', 'script'],
    ['<iframe src="evil.com"></iframe>', 'iframe'],
    ['<span onclick="roubar()">clique</span>', 'onerror/evento em atributo'],
    ['<a href="javascript:alert(1)">ir</a>', 'javascript: em href'],
    ['<div class="x">bloco</div>', 'tag desconhecida (bloco)'],
    ['Prompt genérico gera <em>foto genérica</em>.', 'formatação válida (<em>)'],
    ['<strong>forte</strong> <script>x()</script> <div>bloco</div> <em>fim</em>', 'mistura de vários casos ao mesmo tempo'],
  ]

  it.each(casos)('concordam para: %s (%s)', (entrada) => {
    expect(sanitizeCliente(entrada)).toBe(sanitizeServidor(entrada))
  })

  it('concordam também na string vazia', () => {
    expect(sanitizeCliente('')).toBe(sanitizeServidor(''))
  })
})
