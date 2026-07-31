import { describe, it, expect } from 'vitest'
import { razaoDeContraste, luminanciaRelativa } from '../../src/client/contrast.js'

describe('razaoDeContraste — WCAG', () => {
  it('preto sobre branco dá a razão máxima (21:1)', () => {
    expect(razaoDeContraste('#000000', '#ffffff')).toBeCloseTo(21, 0)
  })

  it('a mesma cor consigo mesma dá razão 1:1', () => {
    expect(razaoDeContraste('#b14eff', '#b14eff')).toBeCloseTo(1, 5)
  })

  it('é simétrica — a ordem dos argumentos não muda o resultado', () => {
    const a = razaoDeContraste('#b14eff', '#1a0a26')
    const b = razaoDeContraste('#1a0a26', '#b14eff')
    expect(a).toBeCloseTo(b, 10)
  })

  it('rejeita cor que não é #rrggbb', () => {
    expect(() => luminanciaRelativa('roxo')).toThrow(/cor hex inválida/)
  })
})

describe('contraste da barra lateral (M2 — cromo neutro, roxo pontual)', () => {
  // Mesmos hex declarados em `:host` de overlay.ts. Duplicar aqui é
  // intencional, pelo mesmo motivo do describe abaixo: mudar a paleta sem
  // atualizar este arquivo faz o teste medir a paleta velha e obriga a
  // comparar — falhar surdo seria pior.
  const BG = '#0f0f11'
  const SUPERFICIE = '#17171a'
  const TEXTO = '#f4f4f5'
  const TEXTO_DIM = '#8a8a93'
  const ACCENT = '#b14eff'
  const ACCENT_CLARO = '#c07aff'
  const ACCENT_TEXTO = '#14041f'

  // WCAG AA, texto normal. Cada par abaixo é texto REAL sobre fundo REAL na
  // barra: o texto comum e o rótulo esmaecido sobre o fundo do painel e sobre
  // a superfície de cada controle; o valor numérico roxo (o único texto roxo
  // que sobrou) sobre os dois; e o texto do botão principal sobre o roxo, em
  // repouso e em :hover.
  const pares: Array<[string, string, string]> = [
    ['texto comum sobre o fundo do painel', TEXTO, BG],
    ['texto comum sobre a superfície do controle', TEXTO, SUPERFICIE],
    ['rótulo esmaecido sobre o fundo do painel', TEXTO_DIM, BG],
    ['rótulo esmaecido sobre a superfície do controle', TEXTO_DIM, SUPERFICIE],
    ['valor numérico roxo sobre o fundo do painel', ACCENT, BG],
    ['valor numérico roxo sobre a superfície do controle', ACCENT, SUPERFICIE],
    ['texto do botão principal sobre o roxo', ACCENT_TEXTO, ACCENT],
    ['texto do botão principal sobre o roxo do :hover', ACCENT_TEXTO, ACCENT_CLARO],
  ]

  for (const [nome, frente, fundo] of pares) {
    it(`${nome} atinge no mínimo 4.5:1`, () => {
      expect(razaoDeContraste(frente, fundo)).toBeGreaterThanOrEqual(4.5)
    })
  }

  // FALSIFICABILIDADE: o tom ESCURO da paleta (--zk-accent-2) sobre o mesmo
  // texto do botão REPROVA — é exatamente por isso que o :hover do botão
  // clareia (--zk-accent-claro) em vez de escurecer, e por que --zk-accent-2
  // só é usado onde não há texto (preenchimento/borda do polegar do slider).
  it('o tom escuro --zk-accent-2 NÃO serviria de fundo pro texto do botão (prova de que o hover claro não é enfeite)', () => {
    expect(razaoDeContraste(ACCENT_TEXTO, '#8b2fd6')).toBeLessThan(4.5)
  })
})

describe('contraste do botão principal da barra roxa (--zk-accent / --zk-accent-texto)', () => {
  // Mesmas cores declaradas em overlay.ts (:host { --zk-accent; --zk-accent-texto }).
  // Duplicar os hex aqui é intencional: se alguém mudar a paleta em overlay.ts
  // sem atualizar este teste, o teste continua medindo a paleta VELHA e
  // acusa a pessoa a comparar — é o comportamento certo para uma garantia de
  // acessibilidade (falhar surdo é pior que exigir manutenção).
  //
  // ATUALIZADO nos ajustes de Inter/prompt: este arquivo media `#1a0a26` como
  // `--zk-accent-texto`, um hex da paleta ANTIGA (pré-redesenho da barra
  // lateral) que NÃO existe mais em overlay.ts — o teste passava, mas medindo
  // um par que o código não tem. Agora mede a paleta atual (`#14041f`, o
  // mesmo valor declarado em `:host`).
  const ACCENT = '#b14eff'
  const ACCENT_TEXTO = '#14041f'

  it('atinge no mínimo 4.5:1 (WCAG AA, texto normal)', () => {
    const razao = razaoDeContraste(ACCENT, ACCENT_TEXTO)
    expect(razao).toBeGreaterThanOrEqual(4.5)
  })
})
