// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { PASSO_BASE, fatorDoPasso, deltaDaTecla, estaDigitando } from '../../src/client/keyboard.js'

describe('fatorDoPasso', () => {
  it('sem modificador: fator 1', () => {
    expect(fatorDoPasso({ shiftKey: false, altKey: false })).toBe(1)
  })
  it('shift: fator 10 (passo grande)', () => {
    expect(fatorDoPasso({ shiftKey: true, altKey: false })).toBe(10)
  })
  it('alt: fator 0.1 (passo fino)', () => {
    expect(fatorDoPasso({ shiftKey: false, altKey: true })).toBe(0.1)
  })
  it('shift + alt juntos: alt vence (o ajuste mais conservador)', () => {
    expect(fatorDoPasso({ shiftKey: true, altKey: true })).toBe(0.1)
  })
})

describe('deltaDaTecla', () => {
  it('ArrowUp: delta positivo', () => {
    expect(deltaDaTecla('ArrowUp', { shiftKey: false, altKey: false })).toBe(PASSO_BASE)
  })
  it('ArrowDown: delta negativo', () => {
    expect(deltaDaTecla('ArrowDown', { shiftKey: false, altKey: false })).toBe(-PASSO_BASE)
  })
  it('Shift + ArrowUp: 10x o passo', () => {
    expect(deltaDaTecla('ArrowUp', { shiftKey: true, altKey: false })).toBe(PASSO_BASE * 10)
  })
  it('Shift + ArrowDown: 10x o passo, negativo', () => {
    expect(deltaDaTecla('ArrowDown', { shiftKey: true, altKey: false })).toBe(-PASSO_BASE * 10)
  })
  it('Alt + ArrowUp: 1/10 do passo', () => {
    expect(deltaDaTecla('ArrowUp', { shiftKey: false, altKey: true })).toBeCloseTo(PASSO_BASE * 0.1)
  })
  it('outras teclas: null — não é seta de ajuste', () => {
    expect(deltaDaTecla('Enter', { shiftKey: false, altKey: false })).toBeNull()
    expect(deltaDaTecla('a', { shiftKey: false, altKey: false })).toBeNull()
    expect(deltaDaTecla('ArrowLeft', { shiftKey: false, altKey: false })).toBeNull()
  })
})

describe('estaDigitando', () => {
  it('null (sem seleção/alvo): false', () => {
    expect(estaDigitando(null)).toBe(false)
  })

  it('input: true', () => {
    document.body.innerHTML = `<input id="i">`
    expect(estaDigitando(document.getElementById('i'))).toBe(true)
  })

  it('textarea: true', () => {
    document.body.innerHTML = `<textarea id="t"></textarea>`
    expect(estaDigitando(document.getElementById('t'))).toBe(true)
  })

  it('elemento comum (não editável): false', () => {
    document.body.innerHTML = `<div id="d"></div>`
    expect(estaDigitando(document.getElementById('d'))).toBe(false)
  })

  it('o próprio elemento contenteditable: true', () => {
    document.body.innerHTML = `<p id="p" contenteditable="plaintext-only"></p>`
    expect(estaDigitando(document.getElementById('p'))).toBe(true)
  })

  it('descendente de um contenteditable (o alvo real de um keydown dentro do texto): true', () => {
    document.body.innerHTML = `<p id="p" contenteditable="plaintext-only"><span id="s">x</span></p>`
    expect(estaDigitando(document.getElementById('s'))).toBe(true)
  })

  it('contenteditable="false" explícito: false — o autor desligou de propósito', () => {
    document.body.innerHTML = `<div id="d" contenteditable="false"></div>`
    expect(estaDigitando(document.getElementById('d'))).toBe(false)
  })
})
