// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { PASSO_BASE, fatorDoPasso, deltaDaTecla, estaDigitando, acaoDeDesfazer, alvoDoEvento } from '../../src/client/keyboard.js'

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

describe('acaoDeDesfazer', () => {
  const ev = (o: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>) =>
    ({ key: 'z', ctrlKey: false, metaKey: false, shiftKey: false, ...o })

  it('Ctrl+Z e Cmd+Z desfazem', () => {
    expect(acaoDeDesfazer(ev({ ctrlKey: true }))).toBe('undo')
    expect(acaoDeDesfazer(ev({ metaKey: true }))).toBe('undo')
  })

  it('Ctrl+Shift+Z, Cmd+Shift+Z e Ctrl+Y refazem', () => {
    expect(acaoDeDesfazer(ev({ ctrlKey: true, shiftKey: true }))).toBe('redo')
    expect(acaoDeDesfazer(ev({ metaKey: true, shiftKey: true }))).toBe('redo')
    expect(acaoDeDesfazer(ev({ key: 'y', ctrlKey: true }))).toBe('redo')
  })

  it('Z maiúsculo conta igual — o navegador manda "Z" quando Shift está pressionado', () => {
    expect(acaoDeDesfazer(ev({ key: 'Z', ctrlKey: true, shiftKey: true }))).toBe('redo')
    expect(acaoDeDesfazer(ev({ key: 'Y', ctrlKey: true }))).toBe('redo')
  })

  it('sem modificador não é desfazer — digitar "z" numa página não pode desfazer nada', () => {
    expect(acaoDeDesfazer(ev({}))).toBeNull()
    expect(acaoDeDesfazer(ev({ shiftKey: true }))).toBeNull()
  })

  it('outras teclas com Ctrl não são desfazer', () => {
    expect(acaoDeDesfazer(ev({ key: 'a', ctrlKey: true }))).toBeNull()
    expect(acaoDeDesfazer(ev({ key: 's', ctrlKey: true }))).toBeNull()
    expect(acaoDeDesfazer(ev({ key: 'ArrowUp', ctrlKey: true }))).toBeNull()
  })
})

describe('alvoDoEvento — atravessa a shadow root', () => {
  it('devolve o PRIMEIRO nó do composedPath, não o alvo retargetado', () => {
    // Isto é o que o navegador de verdade entrega: `target` já foi
    // retargetado pro host (uma div comum), e só `composedPath()[0]` tem a
    // textarea que realmente recebeu a tecla.
    const host = document.createElement('div')
    const campo = document.createElement('textarea')
    expect(alvoDoEvento({ target: host, composedPath: () => [campo, host, document] })).toBe(campo)
  })

  it('o alvo assim obtido é o que faz estaDigitando acertar dentro do shadow DOM', () => {
    const host = document.createElement('div')
    const campo = document.createElement('textarea')
    // com o alvo retargetado, a guarda erraria — é exatamente o defeito
    expect(estaDigitando(host)).toBe(false)
    expect(estaDigitando(alvoDoEvento({ target: host, composedPath: () => [campo, host] }))).toBe(true)
  })

  it('sem composedPath (ou com caminho vazio) cai de volta no target — nunca troca um alvo por null', () => {
    const campo = document.createElement('input')
    expect(alvoDoEvento({ target: campo })).toBe(campo)
    expect(alvoDoEvento({ target: campo, composedPath: () => [] })).toBe(campo)
  })
})
