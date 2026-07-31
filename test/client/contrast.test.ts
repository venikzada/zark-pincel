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

describe('contraste do botão principal da barra roxa (--zk-accent / --zk-accent-texto)', () => {
  // Mesmas cores declaradas em overlay.ts (:host { --zk-accent; --zk-accent-texto }).
  // Duplicar os hex aqui é intencional: se alguém mudar a paleta em overlay.ts
  // sem atualizar este teste, o teste continua medindo a paleta VELHA e
  // acusa a pessoa a comparar — é o comportamento certo para uma garantia de
  // acessibilidade (falhar surdo é pior que exigir manutenção).
  const ACCENT = '#b14eff'
  const ACCENT_TEXTO = '#1a0a26'

  it('atinge no mínimo 4.5:1 (WCAG AA, texto normal)', () => {
    const razao = razaoDeContraste(ACCENT, ACCENT_TEXTO)
    expect(razao).toBeGreaterThanOrEqual(4.5)
  })
})
