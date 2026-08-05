import { describe, it, expect, beforeEach, vi } from 'vitest'
import { montarOverlay } from '../../src/client/overlay.js'

/**
 * Monta o overlay num shadow root de verdade (happy-dom) com um `enviar`
 * espionado — o mesmo padrão dos outros testes de cliente. Devolve o handle
 * e a lista de mensagens enviadas ao "servidor".
 */
function montar() {
  document.body.innerHTML = '<h1 class="titulo">Oi</h1>'
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  const enviadas: unknown[] = []
  const overlay = montarOverlay(root, m => { enviadas.push(m) })
  return { root, overlay, enviadas }
}

const teclar = (init: KeyboardEventInit): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('desfazer no cliente', () => {
  it('Ctrl+Z manda {type:"undo"} pro servidor', () => {
    const { enviadas } = montar()
    teclar({ key: 'z', ctrlKey: true })
    expect(enviadas).toContainEqual({ type: 'undo' })
  })

  it('Ctrl+Shift+Z manda {type:"redo"}', () => {
    const { enviadas } = montar()
    teclar({ key: 'Z', ctrlKey: true, shiftKey: true })
    expect(enviadas).toContainEqual({ type: 'redo' })
  })

  it('não manda nada quando o alvo é um campo de texto — o Ctrl+Z é do campo', () => {
    const { enviadas } = montar()
    const campo = document.createElement('input')
    document.body.append(campo)
    campo.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))
    expect(enviadas).not.toContainEqual({ type: 'undo' })
  })

  it('undo-vazio e undo-recusado aparecem na tela em vez de sumirem em silêncio', () => {
    const { root, overlay } = montar()
    overlay.handleResponse({ type: 'undo-vazio', motivo: 'nada para desfazer' })
    expect(root.textContent).toContain('nada para desfazer')

    overlay.handleResponse({ type: 'undo-recusado', motivo: 'o arquivo mudou fora da ferramenta' })
    expect(root.textContent).toContain('mudou fora da ferramenta')
  })

  it('undo-ok recarrega a página — a tela só pode voltar a bater com o arquivo recarregando', () => {
    const { overlay } = montar()
    const reload = vi.fn()
    // happy-dom não deixa reatribuir location.reload direto; substitui o objeto todo
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    })

    overlay.handleResponse({ type: 'undo-ok', sha: 'abc', descricao: 'font-size em .titulo', podeDesfazer: false, podeRefazer: true })
    expect(reload).toHaveBeenCalledOnce()
  })
})
