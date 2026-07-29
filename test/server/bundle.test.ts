import { describe, it, expect } from 'vitest'
import { bundleOverlay } from '../../src/server/bundle.js'

describe('bundleOverlay', () => {
  it('empacota o overlay sem erro', async () => {
    await expect(bundleOverlay()).resolves.toEqual(expect.any(String))
  })

  it('embute o import relativo do cascade.js — nenhum import de módulo local sobra', async () => {
    const bundle = await bundleOverlay()
    // depois do bundle, só podem sobrar imports de pacote externo (não há
    // nenhum aqui) — nenhum import relativo (./ ou ../) pode restar, senão
    // o navegador tentaria resolver "cascade.js" sozinho e falharia.
    expect(bundle).not.toMatch(/import\s.*from\s+['"]\.{1,2}\//)
  })

  it('contém marca reconhecível do overlay e do cascade — prova que as duas peças entraram', async () => {
    const bundle = await bundleOverlay()
    expect(bundle).toContain('montarOverlay')      // exportada por overlay.ts
    expect(bundle).toContain('resolveGoverning')    // exportada por cascade.ts, usada pelo overlay
  })

  /**
   * Parte 0 do M2: `src/shared/sanitize-html.ts` (a versão antiga, baseada em
   * `parse5`) era importada por `edit-text.ts` — e o esbuild arrastava o
   * `parse5` inteiro pro bundle do navegador, que saltou de ~10 KB para
   * 308 KB. A correção divide a implementação em duas (servidor com
   * `parse5`, cliente com DOM nativo via `<template>`) compartilhando só a
   * lista branca de dados puros — ver `src/shared/sanitize-html-data.ts`.
   *
   * Falsificação: trocar o import de `src/client/edit-text.ts` de volta para
   * `../server/sanitize-html.js` (a versão com `parse5`) faz este teste
   * falhar com um número de bytes na casa das centenas de milhares.
   */
  it('fica abaixo de 40 KB — parse5 não pode vazar pro bundle do navegador', async () => {
    const bundle = await bundleOverlay()
    const bytes = Buffer.byteLength(bundle, 'utf8')
    expect(bytes, `bundle tem ${bytes} bytes`).toBeLessThan(40 * 1024)
  })

  it('não contém nenhum vestígio do parse5 (nome de pacote, nem o comentário de licença dele)', async () => {
    const bundle = await bundleOverlay()
    expect(bundle).not.toMatch(/parse5/i)
  })
})
