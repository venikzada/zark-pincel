// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { bundleOverlay } from '../../src/server/bundle.js'
import type { StampedRule } from '../../src/server/stamp.js'

/**
 * Forma mínima do que o bundle exporta — não dá pra importar os tipos reais
 * de `bootstrap.ts`/`overlay.ts` através de um `import()` de data URI (o
 * TypeScript não enxerga tipo através de um specifier calculado em runtime),
 * então declaramos aqui só a fatia que este teste usa. Espelha
 * `WebSocketLike`/`BootstrapDeps`/`Bootstrap`/`OverlayHandle` de
 * `src/client/bootstrap.ts` e `overlay.ts`.
 */
interface SocketFalso {
  send(dado: string): void
  onMessage(cb: (dado: string) => void): void
  onClose(cb: () => void): void
}
interface BundleDeps {
  criarSocket?: () => SocketFalso
}
interface OverlayHandleMinimo {
  handleResponse(msg: unknown): void
  destroy(): void
}
interface BootstrapMinimo {
  host: HTMLElement
  root: ShadowRoot
  overlay: OverlayHandleMinimo
}
interface ModuloBundle {
  bootstrap(deps?: BundleDeps): BootstrapMinimo
}

/**
 * Empacota o overlay e importa o resultado como um módulo ES DE VERDADE (via
 * data URI), em vez de só inspecionar o texto do bundle. É o que permite
 * rodar o bundle produzido pelo esbuild — já minificado — dentro do
 * happy-dom deste teste.
 */
async function carregarBundleComoModulo(): Promise<ModuloBundle> {
  const bundle = await bundleOverlay()
  const dataUri = `data:text/javascript;base64,${Buffer.from(bundle, 'utf8').toString('base64')}`
  return (await import(/* @vite-ignore */ dataUri)) as ModuloBundle
}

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

  /**
   * Prova COMPORTAMENTAL de que overlay.ts (montarOverlay) e cascade.ts
   * (resolveGoverning) entraram os dois no bundle — e não ficaram como
   * import externo — rodando o bundle de verdade num happy-dom.
   *
   * Por que não asserir os NOMES `montarOverlay`/`resolveGoverning` (como
   * a versão anterior deste teste fazia): `minifyIdentifiers` do esbuild
   * (ligado em `bundle.ts`) renomeia todo binding local pra economizar
   * bytes — os nomes originais não sobrevivem à minificação, e mais cedo
   * essa asserção literal PROIBIA ligar `minifyIdentifiers`, o que forçou
   * cortar a categoria `media` de `css-facts.ts` só pra caber no orçamento.
   *
   * A prova aqui é imune a qualquer renomeação futura de identificador
   * porque não olha pro NOME — olha pra CONSEQUÊNCIA de rodar o código:
   * 1. `mod.bootstrap()` precisa existir e criar host+shadow root com
   *    `.painel` dentro — só acontece se `montarOverlay` (overlay.ts) foi
   *    de fato empacotado e executado, não deixado de fora.
   * 2. Clicar num elemento carimbado com uma regra CSS correspondente em
   *    `__ZK_RULES` precisa produzir o botão "A+" e, ao clicá-lo, um patch
   *    de `font-size` calculado a partir do valor CRU "20px" da regra
   *    `#t` — isso só acontece se `resolveGoverning` (cascade.ts) rodou de
   *    verdade e resolveu a regra governante pela cascata (seletor bate,
   *    media ativo, especificidade). Sem `resolveGoverning` executando,
   *    não haveria regra "governante" nenhuma e nenhum patch sairia.
   */
  it('roda de verdade num happy-dom — monta, seleciona e resolve a cascata (prova de empacotamento imune a minifyIdentifiers)', async () => {
    const mod = await carregarBundleComoModulo()

    document.body.innerHTML = '<h1 data-zk-id="1" id="t">Título</h1>'
    const alvo = document.getElementById('t')!

    const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string }
    w.__ZK_RULES = [{ selector: '#t', media: null, props: ['font-size'], values: { 'font-size': '20px' } }]
    w.__ZK_SHA = 'sha-teste'

    let enviado: { type: string; req: { prop: string; selector: string } } | null = null
    const socket: SocketFalso = {
      send: dado => { enviado = JSON.parse(dado) as typeof enviado },
      onMessage: () => {},
      onClose: () => {},
    }

    const { host, root, overlay } = mod.bootstrap({ criarSocket: () => socket })
    try {
      // (1) montarOverlay rodou de verdade — não é código morto no bundle.
      expect(document.body.contains(host)).toBe(true)
      expect(root.querySelector('.painel')).not.toBeNull()

      document.elementFromPoint = () => alvo
      alvo.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))

      const botaoMais = root.getElementById('mais')
      expect(botaoMais).not.toBeNull()

      document.elementFromPoint = () => host
      botaoMais!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))

      // (2) resolveGoverning rodou de verdade — achou a regra #t pela
      // cascata e forneceu o valor CRU que o passo escalou.
      expect(enviado).toMatchObject({ type: 'patch', req: { prop: 'font-size', selector: '#t' } })
    } finally {
      overlay.destroy()
      host.remove()
    }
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
   *
   * Teto escolhido (48 KiB = 49152 bytes): depois de ligar
   * `minifyIdentifiers` (bundle.ts) e restaurar a categoria `media` de
   * `css-facts.ts` (NOTICE.md), o bundle real ficou em ~31,7 KB. 48 KiB é
   * ~1,55× esse valor — folga real de trabalho pra próximas features (a
   * mesma barra de ferramentas do M2 que quase estourou o teto de 40 KiB
   * antigo), sem abrir mão de pegar uma regressão grande (ex.: parse5
   * vazando de novo, que salta pra ~300 KB e estouraria qualquer teto
   * desta ordem de grandeza). Um teto colado no valor atual (como o de
   * 40 KiB antigo, que sobrava só 251 bytes) transforma qualquer acréscimo
   * futuro numa negociação de bytes — foi exatamente isso que forçou o
   * corte da categoria `media` na rodada anterior.
   */
  it('fica abaixo de 48 KiB — parse5 não pode vazar pro bundle do navegador, com folga real pra features futuras', async () => {
    const bundle = await bundleOverlay()
    const bytes = Buffer.byteLength(bundle, 'utf8')
    expect(bytes, `bundle tem ${bytes} bytes`).toBeLessThan(48 * 1024)
  })

  /**
   * A barra roda DENTRO da página do cliente. Uma fonte externa aqui somaria
   * uma requisição de rede à página dele e quebraria offline — por isso a
   * tipografia é `Inter` com queda pra pilha do sistema, e NADA é baixado.
   * Este teste olha o bundle REAL entregue ao navegador (não o fonte), onde
   * os comentários já foram removidos pela minificação: qualquer ocorrência
   * aqui é código de verdade, não texto de comentário.
   */
  it('não pede nenhuma fonte externa: sem @import, sem @font-face, sem Google Fonts/Typekit', async () => {
    const bundle = await bundleOverlay()
    expect(bundle).not.toMatch(/@import/i)
    expect(bundle).not.toMatch(/@font-face/i)
    expect(bundle).not.toMatch(/fonts\.googleapis|fonts\.gstatic|use\.typekit/i)
    // a pilha entregue começa mesmo em Inter (o bundle carrega a folha da barra como string)
    expect(bundle).toMatch(/--zk-fonte:\s*Inter,/)
  })

  it('não contém nenhum vestígio do parse5 (nome de pacote, nem o comentário de licença dele)', async () => {
    const bundle = await bundleOverlay()
    expect(bundle).not.toMatch(/parse5/i)
  })
})
