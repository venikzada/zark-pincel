import { describe, it, expect } from 'vitest'
import {
  scaleDeclaredValue, isStepAdjustable, stepDeclaredValue, VALUE_NOT_ADJUSTABLE_MESSAGE,
} from '../../src/client/css-value.js'

describe('scaleDeclaredValue — clamp() escala os três argumentos preservando unidade', () => {
  it('clamp(2.6rem, 7vw, 5.4rem) escalado por 2x continua clamp válido com as três unidades', () => {
    const r = scaleDeclaredValue('clamp(2.6rem, 7vw, 5.4rem)', 2)
    expect(r).toEqual({ ok: true, value: 'clamp(5.2rem, 14vw, 10.8rem)' })
  })

  it('e se tiver mais de um clamp com unidades diferentes do exemplo? (px + vw)', () => {
    const r = scaleDeclaredValue('clamp(16px, 4vw, 32px)', 2)
    expect(r).toEqual({ ok: true, value: 'clamp(32px, 8vw, 64px)' })
  })

  it('fator fracionário (reduzir): cada argumento cai na mesma proporção', () => {
    const r = scaleDeclaredValue('clamp(2.6rem, 7vw, 5.4rem)', 0.98)
    expect(r).toEqual({ ok: true, value: 'clamp(2.548rem, 6.86vw, 5.292rem)' })
  })

  it('não escala clamp com argumento não numérico (calc aninhado) — bloqueia em vez de escalar parcial', () => {
    const r = scaleDeclaredValue('clamp(1rem, calc(4vw + 1rem), 3rem)', 1.5)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe(VALUE_NOT_ADJUSTABLE_MESSAGE)
  })
})

describe('scaleDeclaredValue — valor simples continua na unidade do autor', () => {
  it('rem continua rem (não vira px)', () => {
    const r = scaleDeclaredValue('2rem', 1.02)
    expect(r).toEqual({ ok: true, value: '2.04rem' })
  })

  it('px continua px', () => {
    const r = scaleDeclaredValue('24px', 1.02)
    expect(r).toEqual({ ok: true, value: '24.48px' })
  })

  it('% continua %', () => {
    const r = scaleDeclaredValue('100%', 1.1)
    expect(r).toEqual({ ok: true, value: '110%' })
  })
})

describe('scaleDeclaredValue — calc()/min()/max()/var() ficam bloqueados nesta rodada', () => {
  it('var(--lava-size) não é transformado', () => {
    const r = scaleDeclaredValue('var(--lava-size)', 1.02)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe(VALUE_NOT_ADJUSTABLE_MESSAGE)
  })

  it('calc(1rem + 2px) não é transformado', () => {
    const r = scaleDeclaredValue('calc(1rem + 2px)', 1.02)
    expect(r.ok).toBe(false)
  })

  it('min(4vw, 2rem) não é transformado', () => {
    const r = scaleDeclaredValue('min(4vw, 2rem)', 1.02)
    expect(r.ok).toBe(false)
  })

  it('max(4vw, 2rem) não é transformado', () => {
    const r = scaleDeclaredValue('max(4vw, 2rem)', 1.02)
    expect(r.ok).toBe(false)
  })

  it('e se tiver mais de uma var() dentro de calc()? continua bloqueado, não quebra', () => {
    const r = scaleDeclaredValue('calc(var(--a) + var(--b))', 1.02)
    expect(r.ok).toBe(false)
  })
})

describe('arredondamento — no máximo 3 casas, sem zero à direita e sem lixo de ponto flutuante', () => {
  it('não produz 2.6600000000000001rem nem qualquer cauda de ponto flutuante', () => {
    const r = scaleDeclaredValue('2.6rem', 1.023076923)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value).not.toMatch(/0{4,}/)
      expect(r.value).toMatch(/^\d+(\.\d{1,3})?rem$/)
    }
  })

  it('zero à direita é removido (2.660rem -> 2.66rem)', () => {
    const r = scaleDeclaredValue('2rem', 1.33)
    // 2 * 1.33 = 2.66 exato — a saída não pode carregar zero sobrando
    expect(r).toEqual({ ok: true, value: '2.66rem' })
  })

  it('resultado inteiro não carrega ".0" (2rem * 1.5 -> 3rem, não 3.0rem)', () => {
    const r = scaleDeclaredValue('2rem', 1.5)
    expect(r).toEqual({ ok: true, value: '3rem' })
  })
})

describe('isStepAdjustable', () => {
  it('true para clamp() e valor simples', () => {
    expect(isStepAdjustable('clamp(2.6rem, 7vw, 5.4rem)')).toBe(true)
    expect(isStepAdjustable('24px')).toBe(true)
  })

  it('false para calc()/var()', () => {
    expect(isStepAdjustable('var(--x)')).toBe(false)
    expect(isStepAdjustable('calc(1rem + 2px)')).toBe(false)
  })
})

describe('stepDeclaredValue — passo ADITIVO respeita a unidade do autor (painel de tipografia/espaçamento)', () => {
  it('rem soma em rem, não vira px', () => {
    expect(stepDeclaredValue('2rem', 0.5)).toEqual({ ok: true, value: '2.5rem' })
  })

  it('px soma em px', () => {
    expect(stepDeclaredValue('16px', 4)).toEqual({ ok: true, value: '20px' })
  })

  it('em soma em em (letter-spacing)', () => {
    expect(stepDeclaredValue('0.02em', 0.005)).toEqual({ ok: true, value: '0.025em' })
  })

  it('% soma em %', () => {
    expect(stepDeclaredValue('80%', 10)).toEqual({ ok: true, value: '90%' })
  })

  it('valor sem unidade (line-height, opacity) soma sem inventar unidade', () => {
    expect(stepDeclaredValue('1.4', 0.05)).toEqual({ ok: true, value: '1.45' })
    expect(stepDeclaredValue('0.8', 0.05)).toEqual({ ok: true, value: '0.85' })
  })

  it('passo negativo subtrai (botão "−")', () => {
    expect(stepDeclaredValue('20px', -4)).toEqual({ ok: true, value: '16px' })
  })

  it('não produz zero à direita nem cauda de ponto flutuante', () => {
    const r = stepDeclaredValue('1.4', 0.1)
    expect(r).toEqual({ ok: true, value: '1.5' })
  })

  it('clamp() é bloqueado — um passo aditivo sobre os três argumentos não tem leitura óbvia', () => {
    const r = stepDeclaredValue('clamp(2.6rem, 7vw, 5.4rem)', 0.1)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe(VALUE_NOT_ADJUSTABLE_MESSAGE)
  })

  it('calc()/var()/min()/max() ficam bloqueados, igual ao passo multiplicativo', () => {
    for (const v of ['var(--x)', 'calc(1rem + 2px)', 'min(4vw, 2rem)', 'max(4vw, 2rem)']) {
      const r = stepDeclaredValue(v, 1)
      expect(r.ok, v).toBe(false)
    }
  })

  it('FALSIFICABILIDADE: se o passo aditivo escalasse por FATOR em vez de somar, 2rem+0.5 daria 2rem (fator 1 não muda nada) — a asserção acima já provaria isso; aqui garantimos que dois passos SEGUIDOS acumulam corretamente', () => {
    const r1 = stepDeclaredValue('2rem', 0.5)
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    const r2 = stepDeclaredValue(r1.value, 0.5)
    expect(r2).toEqual({ ok: true, value: '3rem' })
  })
})
