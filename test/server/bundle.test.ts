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
})
