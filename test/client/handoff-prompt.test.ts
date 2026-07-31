// @vitest-environment happy-dom
//
// A saída do handoff na TELA (pedido do dono depois de testar): antes a barra
// só mostrava a linha curta de referência ao JSON; agora mostra o PROMPT
// completo num campo somente-leitura, com botão de copiar — e mantém a linha
// curta como segunda opção.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { bootstrap } from '../../src/client/bootstrap.js'
import type { StampedRule } from '../../src/server/stamp.js'

interface SocketFalso {
  send(dado: string): void
  onMessage(cb: (dado: string) => void): void
  onClose(cb: () => void): void
}

const PROMPT = `# Pedido de edição cirúrgica — ZARK Pincel

## O QUE O USUÁRIO PEDIU
> deixa o card mais respirado

## ONDE MEXER
- arquivo: index.html
- linha: 87 (onde a tag de abertura do elemento começa)
- seletor CSS: .card

## HTML DO ELEMENTO, COMO ESTÁ NO ARQUIVO
<div class="card">Entrega & retirada</div>`

let desmontar: (() => void) | null = null
afterEach(() => {
  desmontar?.()
  desmontar = null
  vi.restoreAllMocks()
})

function montar(): { root: ShadowRoot; entregar: (msg: unknown) => void } {
  document.body.innerHTML = '<h1 data-zk-id="1" id="t">Título</h1>'
  const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string }
  w.__ZK_RULES = []
  w.__ZK_SHA = 'sha-teste'

  const socket: SocketFalso = { send: () => {}, onMessage: () => {}, onClose: () => {} }
  const { host, root, overlay } = bootstrap({ criarSocket: () => socket })
  desmontar = () => { overlay.destroy(); host.remove() }
  return { root, entregar: msg => overlay.handleResponse(msg) }
}

const RESPOSTA = {
  type: 'handoff-ok',
  linha: 'deixa o card mais respirado [](.zark-pincel/pedidos/div_card.json)',
  arquivo: '.zark-pincel/pedidos/div_card.json',
  prompt: PROMPT,
}

describe('a barra mostra o prompt', () => {
  it('depois do pedido, o prompt completo aparece num campo somente-leitura e selecionável', () => {
    const { root, entregar } = montar()
    entregar(RESPOSTA)

    const campo = root.getElementById('zk-prompt') as HTMLTextAreaElement | null
    expect(campo, 'o campo do prompt deveria estar na tela').not.toBeNull()
    expect(campo!.readOnly).toBe(true)
    expect(campo!.value).toBe(PROMPT)
  })

  it('o HTML do arquivo aparece como TEXTO, não vira marcação da barra', () => {
    const { root, entregar } = montar()
    entregar(RESPOSTA)

    const campo = root.getElementById('zk-prompt') as HTMLTextAreaElement
    // o `<div class="card">` do arquivo do usuário está no valor do campo...
    expect(campo.value).toContain('<div class="card">Entrega & retirada</div>')
    // ...e não criou um <div> de verdade dentro da barra
    expect(root.querySelectorAll('.card').length).toBe(0)
  })

  it('a linha curta de referência continua na tela como SEGUNDA opção (menos token pra quem usa Claude Code na pasta)', () => {
    const { root, entregar } = montar()
    entregar(RESPOSTA)

    const referencia = root.querySelector('.zk-ia-ln')
    expect(referencia?.textContent).toBe(RESPOSTA.linha)
  })

  it('nada é copiado sozinho: sem clique, a área de transferência não é tocada', () => {
    const escrever = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: escrever }, configurable: true })

    const { entregar } = montar()
    entregar(RESPOSTA)
    expect(escrever).not.toHaveBeenCalled()
  })
})

describe('o botão "Copiar prompt"', () => {
  it('chama a área de transferência com EXATAMENTE o texto exibido', () => {
    const escrever = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: escrever }, configurable: true })

    const { root, entregar } = montar()
    entregar(RESPOSTA)

    const campo = root.getElementById('zk-prompt') as HTMLTextAreaElement
    const botao = root.getElementById('zk-copiar-prompt') as HTMLButtonElement
    expect(botao, 'o botão de copiar deveria existir').not.toBeNull()

    botao.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))

    expect(escrever).toHaveBeenCalledTimes(1)
    expect(escrever).toHaveBeenCalledWith(campo.value)
    expect(escrever.mock.calls[0]![0]).toBe(PROMPT)
  })

  it('quando copiar falha, o botão conta — nunca finge sucesso', async () => {
    const escrever = vi.fn().mockRejectedValue(new Error('sem permissão'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: escrever }, configurable: true })

    const { root, entregar } = montar()
    entregar(RESPOSTA)
    const botao = root.getElementById('zk-copiar-prompt') as HTMLButtonElement
    botao.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))

    await new Promise(r => setTimeout(r, 0))
    expect(botao.textContent).toContain('não consegui copiar')
  })

  it('sem área de transferência disponível (contexto não seguro), o clique não derruba a barra e o prompt continua na tela', () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })

    const { root, entregar } = montar()
    entregar(RESPOSTA)
    const botao = root.getElementById('zk-copiar-prompt') as HTMLButtonElement
    expect(() => botao.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))).not.toThrow()
    expect((root.getElementById('zk-prompt') as HTMLTextAreaElement).value).toBe(PROMPT)
  })
})

describe('guarda de tipo da resposta', () => {
  it('handoff-ok SEM prompt é ignorada — a barra não desenha um campo vazio fingindo que deu certo', () => {
    const { root, entregar } = montar()
    entregar({ type: 'handoff-ok', linha: 'x []()', arquivo: 'y.json' })
    expect(root.getElementById('zk-prompt')).toBeNull()
  })
})
