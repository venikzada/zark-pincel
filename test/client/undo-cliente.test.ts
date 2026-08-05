import { describe, it, expect, beforeEach, vi } from 'vitest'
import { montarOverlay } from '../../src/client/overlay.js'
import type { StampedRule } from '../../src/server/stamp.js'

/**
 * Monta o overlay num shadow root de verdade (happy-dom) com um `enviar`
 * espionado — o mesmo padrão dos outros testes de cliente. Devolve o handle
 * e a lista de mensagens enviadas ao "servidor".
 */
function montar() {
  document.body.innerHTML = '<h1 class="titulo" id="t" data-zk-id="1">Oi</h1>'
  const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string; __ZK_ARQUIVO: string }
  w.__ZK_RULES = [{ selector: '#t', media: null, props: ['font-size'], values: { 'font-size': '20px' } }]
  w.__ZK_SHA = 'sha-teste'
  w.__ZK_ARQUIVO = 'index.html'

  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  const enviadas: unknown[] = []
  const overlay = montarOverlay(root, m => { enviadas.push(m) })
  return { root, overlay, enviadas }
}

/** Seleciona o h1 como o usuário selecionaria: clicando nele. */
function selecionarOTitulo(): void {
  const alvo = document.getElementById('t')!
  document.elementFromPoint = () => alvo
  alvo.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
}

const teclar = (init: KeyboardEventInit): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  sessionStorage.clear()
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

  it('undo-recusado NÃO apaga o painel de quem tinha um elemento selecionado', () => {
    const { root, overlay } = montar()
    selecionarOTitulo()
    expect(root.getElementById('mais'), 'a seleção deveria ter montado os controles').not.toBeNull()

    overlay.handleResponse({ type: 'undo-recusado', motivo: 'o arquivo mudou fora da ferramenta' })

    expect(root.textContent).toContain('mudou fora da ferramenta')
    expect(root.getElementById('mais'), 'o painel da seleção sumiu junto com o aviso').not.toBeNull()
  })
})

/**
 * A confirmação precisa ATRAVESSAR o `location.reload()` que todo `undo-ok`
 * dispara — senão o usuário aperta Ctrl+Z, a página pisca, e ele não sabe o
 * que foi desfeito nem que Ctrl+Shift+Z refaz (spec §4.2 e §4.4).
 */
describe('a barra confirma o desfazer depois do reload', () => {
  const desfazerComReloadFalso = (overlay: ReturnType<typeof montar>['overlay'], acao: 'undo' | 'redo'): void => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload: vi.fn() },
    })
    teclar({ key: acao === 'redo' ? 'Z' : 'z', ctrlKey: true, shiftKey: acao === 'redo' })
    overlay.handleResponse({
      type: 'undo-ok', sha: 'abc', descricao: '.hero h1 font-size',
      podeDesfazer: false, podeRefazer: true,
    })
  }

  it('desfazer: a faixa remontada diz o que foi desfeito e que Ctrl+Shift+Z refaz', () => {
    const primeira = montar()
    desfazerComReloadFalso(primeira.overlay, 'undo')
    primeira.overlay.destroy()

    // "remontar" é o que o reload faz de verdade: um montarOverlay novo
    const { root } = montar()
    const faixa = root.querySelector('.zk-estado') as HTMLElement
    expect(faixa.textContent).toContain('desfeito: .hero h1 font-size')
    expect(faixa.textContent).toContain('Ctrl+Shift+Z refaz')
  })

  it('refazer diz "refeito", não "desfeito" — a resposta do servidor é a mesma pras duas ações', () => {
    const primeira = montar()
    desfazerComReloadFalso(primeira.overlay, 'redo')
    primeira.overlay.destroy()

    const { root } = montar()
    const faixa = root.querySelector('.zk-estado') as HTMLElement
    expect(faixa.textContent).toContain('refeito: .hero h1 font-size')
    expect(faixa.textContent).toContain('Ctrl+Z desfaz')
  })

  it('o aviso é consumido: um recarregamento manual depois NÃO repete a mensagem', () => {
    const primeira = montar()
    desfazerComReloadFalso(primeira.overlay, 'undo')
    primeira.overlay.destroy()

    const segunda = montar()
    expect((segunda.root.querySelector('.zk-estado') as HTMLElement).textContent).toContain('desfeito:')
    segunda.overlay.destroy()

    const terceira = montar()
    expect((terceira.root.querySelector('.zk-estado') as HTMLElement).textContent).not.toContain('desfeito:')
  })

  it('uma gravação nova apaga o aviso — recibo velho não fica na tela como se fosse de agora', () => {
    const primeira = montar()
    desfazerComReloadFalso(primeira.overlay, 'undo')
    primeira.overlay.destroy()

    const { root, overlay } = montar()
    const faixa = root.querySelector('.zk-estado') as HTMLElement
    expect(faixa.textContent).toContain('desfeito:')

    overlay.handleResponse({ type: 'ok', sha: 'sha-2', level: 1, targets: 1, podeDesfazer: true })
    expect(faixa.textContent).not.toContain('desfeito:')
  })
})

describe('a faixa anuncia o Ctrl+Z quando há o que desfazer', () => {
  it('o `podeDesfazer` do `ok` é CONSUMIDO — sem ele o atalho existiria sem ninguém saber', () => {
    const { root, overlay } = montar()
    const faixa = root.querySelector('.zk-estado') as HTMLElement
    expect(faixa.textContent).not.toContain('Ctrl+Z desfaz')

    overlay.handleResponse({ type: 'ok', sha: 'sha-2', level: 1, targets: 1, podeDesfazer: true })
    expect(faixa.textContent).toContain('Ctrl+Z desfaz')
  })
})
