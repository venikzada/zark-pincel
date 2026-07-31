// @vitest-environment happy-dom
//
// Aparência da barra (ajustes pedidos pelo dono depois de testar): cantos
// pouco arredondados a partir de UM token, e tipografia Inter SEM baixar
// nenhuma fonte.
//
// LIMITE HONESTO deste arquivo: happy-dom resolve cascata mas não pinta —
// então aqui provamos o que é verificável de verdade no CSS entregue (o
// token existe, todo canto sai dele, a pilha começa em Inter, nada de rede) e
// a estrutura que impede o vazamento (a folha mora no shadow root). A prova
// de PINTURA — a barra em Inter e a página do cliente intocada — roda em
// Chrome real, em test/aceitacao-chrome.test.ts.
import { describe, it, expect, afterEach } from 'vitest'
import { bootstrap } from '../../src/client/bootstrap.js'
import type { StampedRule } from '../../src/server/stamp.js'

interface SocketFalso {
  send(dado: string): void
  onMessage(cb: (dado: string) => void): void
  onClose(cb: () => void): void
}

let desmontar: (() => void) | null = null
afterEach(() => {
  desmontar?.()
  desmontar = null
})

/** Monta o overlay e devolve o shadow root + o TEXTO da folha de estilo dele. */
function montar(): { root: ShadowRoot; folha: HTMLStyleElement; css: string } {
  document.body.innerHTML = '<h1 data-zk-id="1" id="t">Título</h1>'
  const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string }
  w.__ZK_RULES = []
  w.__ZK_SHA = 'sha-teste'

  const socket: SocketFalso = { send: () => {}, onMessage: () => {}, onClose: () => {} }
  const { host, root, overlay } = bootstrap({ criarSocket: () => socket })
  desmontar = () => { overlay.destroy(); host.remove() }

  const folha = root.querySelector('style') as HTMLStyleElement
  return { root, folha, css: folha.textContent ?? '' }
}

/** Toda declaração `border-radius: X` da folha, com o valor cru de cada uma. */
function valoresDeBorderRadius(css: string): string[] {
  return [...css.matchAll(/border-radius:\s*([^;}]+)/g)].map(m => (m[1] ?? '').trim())
}

describe('cantos: um token só, pouco arredondado', () => {
  it('os tokens --zk-raio e --zk-raio-sm existem e são pequenos (pouco arredondado, não zero)', () => {
    const { css } = montar()
    const raio = /--zk-raio:\s*(\d+)px/.exec(css)
    const raioSm = /--zk-raio-sm:\s*(\d+)px/.exec(css)

    expect(raio, 'o token --zk-raio precisa existir na folha da barra').not.toBeNull()
    expect(raioSm, 'o token --zk-raio-sm precisa existir na folha da barra').not.toBeNull()

    const px = Number(raio?.[1])
    const pxSm = Number(raioSm?.[1])
    expect(px).toBeGreaterThan(0)          // "não zero"
    expect(px).toBeLessThanOrEqual(6)      // "pouco arredondado"
    expect(pxSm).toBeGreaterThan(0)
    expect(pxSm).toBeLessThan(px)
  })

  it('NENHUM border-radius fica cravado: painel, botões, campos, amostras e slider usam o token', () => {
    const { css } = montar()
    const valores = valoresDeBorderRadius(css)

    // caso plural de verdade: há vários cantos na barra, não um.
    expect(valores.length, 'a barra deveria ter vários border-radius (painel, botões, campos, amostras, slider)')
      .toBeGreaterThanOrEqual(8)

    const cravados = valores.filter(v => !v.startsWith('var(--zk-raio'))
    expect(cravados, `estes border-radius não usam o token: ${cravados.join(' | ')}`).toEqual([])
  })

  it('os elementos concretos que o dono citou (botão, campo, amostra de cor, slider) estão entre os que usam o token', () => {
    const { css } = montar()
    for (const seletor of ['button {', '.zk-select {', '.zk-amostra {', '.zk-slider {', '.zk-ia-tx {', '.zk-controle {']) {
      const i = css.indexOf(seletor)
      expect(i, `seletor ${seletor} sumiu da folha`).toBeGreaterThan(-1)
      const bloco = css.slice(i, css.indexOf('}', i))
      expect(bloco, `${seletor} deveria arredondar pelo token`).toMatch(/border-radius:\s*var\(--zk-raio/)
    }
  })
})

describe('tipografia Inter, sem baixar nada', () => {
  it('a pilha começa em Inter e cai numa família de sistema decente', () => {
    const { css } = montar()
    const m = /--zk-fonte:\s*([^;]+);/.exec(css)
    expect(m, 'o token --zk-fonte precisa existir').not.toBeNull()

    const pilha = (m?.[1] ?? '').split(',').map(s => s.trim())
    expect(pilha[0]).toBe('Inter')
    expect(pilha.at(-1)).toBe('sans-serif')
    expect(pilha).toContain('system-ui')
  })

  it('NENHUMA requisição de fonte externa: sem @import, sem @font-face, sem Google Fonts, sem <link>', () => {
    const { css } = montar()
    expect(css).not.toMatch(/@import/i)
    expect(css).not.toMatch(/@font-face/i)
    expect(css).not.toMatch(/fonts\.googleapis|fonts\.gstatic|typekit|url\(/i)
    // e o overlay não pendura <link> nenhum na página do cliente
    expect(document.head.querySelectorAll('link').length).toBe(0)
  })

  it('a família é aplicada ao Shadow DOM inteiro — declarada em :host, herdada por tudo lá dentro', () => {
    const { css } = montar()
    const hostBloco = css.slice(css.indexOf(':host {'), css.indexOf('}', css.indexOf(':host {')))
    expect(hostBloco).toMatch(/font-family:\s*var\(--zk-fonte\)/)
  })

  it('não vaza pra página: a folha vive DENTRO do shadow root, e nada foi escrito no documento', () => {
    const { root, folha } = montar()
    // A garantia é estrutural, não de sorte: uma folha dentro de um shadow
    // root não alcança a árvore de luz, por especificação.
    expect(folha.getRootNode()).toBe(root)
    expect(document.head.querySelectorAll('style').length).toBe(0)
    expect(document.body.getAttribute('style')).toBeNull()
    expect(document.documentElement.getAttribute('style')).toBeNull()
  })

  it('os NÚMEROS continuam em mono — dígito de largura fixa não faz a linha pular enquanto o slider é arrastado', () => {
    const { css } = montar()
    const i = css.indexOf('.zk-valor {')
    const bloco = css.slice(i, css.indexOf('}', i))
    expect(bloco).toMatch(/font-family:\s*var\(--zk-fonte-mono\)/)
    expect(/--zk-fonte-mono:\s*[^;]*ui-monospace/.test(css)).toBe(true)
  })
})
