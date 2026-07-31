// @vitest-environment happy-dom
//
// A faixa de estado (pedido do dono: "quero ter certeza que ficou salvo no
// meu HTML"). A ferramenta já grava a cada edição — um botão "salvar" seria
// mentira, não haveria nada pendente. O que faltava era EVIDÊNCIA VISÍVEL:
// qual arquivo, quando foi a última gravação, quantas edições saíram, e o
// diff de verdade a um clique.
import { describe, it, expect, afterEach } from 'vitest'
import { bootstrap } from '../../src/client/bootstrap.js'
import { CLASSE_RECOLHIDA } from '../../src/client/overlay.js'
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

function montar(): { root: ShadowRoot; faixa: HTMLElement; enviados: unknown[]; entregar: (m: unknown) => void } {
  document.body.innerHTML = '<h1 data-zk-id="1" id="t">Título</h1>'
  // Zera o `elementFromPoint` que um teste anterior deste arquivo tenha
  // deixado apontando pra um host já removido: o listener de captura do
  // overlay em `document` classificaria o clique como "clique na página",
  // chamaria stopPropagation() e o botão da faixa nunca receberia o evento.
  document.elementFromPoint = () => null
  const w = window as unknown as { __ZK_RULES: StampedRule[]; __ZK_SHA: string; __ZK_ARQUIVO: string }
  w.__ZK_RULES = [{ selector: '#t', media: null, props: ['font-size'], values: { 'font-size': '20px' } }]
  w.__ZK_SHA = 'sha-teste'
  w.__ZK_ARQUIVO = 'index.html'

  const enviados: unknown[] = []
  const socket: SocketFalso = {
    send: dado => enviados.push(JSON.parse(dado)),
    onMessage: () => {},
    onClose: () => {},
  }

  const { host, root, overlay } = bootstrap({ criarSocket: () => socket })
  desmontar = () => { overlay.destroy(); host.remove() }

  return { root, faixa: root.querySelector('.zk-estado') as HTMLElement, enviados, entregar: m => overlay.handleResponse(m) }
}

const OK = (extra: Record<string, unknown> = {}) =>
  ({ type: 'ok', sha: 'sha-2', level: 1, targets: 1, ...extra })

describe('a faixa de estado é permanente', () => {
  it('mostra o nome do arquivo DESDE O INÍCIO, antes de qualquer edição', () => {
    const { faixa } = montar()
    expect(faixa.textContent).toContain('index.html')
    expect(faixa.textContent).toContain('nenhuma edição ainda')
  })

  it('fica no rodapé da barra, FORA do corpo que rola — nunca sai da vista', () => {
    const { root, faixa } = montar()
    const painel = root.querySelector('.painel') as HTMLElement
    const corpo = root.querySelector('.zk-conteudo') as HTMLElement
    expect(faixa.parentElement).toBe(painel)
    expect(corpo.contains(faixa)).toBe(false)
  })

  it('some quando a barra é recolhida pra aba estreita, e volta ao reabrir', () => {
    const { root, faixa } = montar()
    const painel = root.querySelector('.painel') as HTMLElement
    const host = (painel.getRootNode() as ShadowRoot).host

    document.elementFromPoint = () => host
    root.getElementById('zk-recolher')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
    expect(painel.classList.contains(CLASSE_RECOLHIDA)).toBe(true)
    expect(getComputedStyle(faixa).display).toBe('none')

    root.getElementById('zk-recolher')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
    expect(getComputedStyle(faixa).display).not.toBe('none')
  })
})

describe('o recibo de cada gravação', () => {
  it('depois de um `ok`, a faixa diz salvo, com o arquivo e a hora', () => {
    const { faixa, entregar } = montar()
    entregar(OK())

    expect(faixa.textContent).toContain('✓ salvo')
    expect(faixa.textContent).toContain('index.html')
    expect(faixa.textContent).toMatch(/\d{2}:\d{2}/)
  })

  it('conta as edições da sessão — singular e plural', () => {
    const { faixa, entregar } = montar()

    entregar(OK())
    expect(faixa.textContent).toContain('1 edição')

    entregar(OK({ sha: 'sha-3' }))
    expect(faixa.textContent).toContain('2 edições')

    entregar(OK({ sha: 'sha-4' }))
    expect(faixa.textContent).toContain('3 edições')
  })

  it('o contador SOBREVIVE a trocar de seleção — o resto da barra é reconstruído, a faixa não', () => {
    const { root, faixa, entregar } = montar()
    entregar(OK())
    entregar(OK({ sha: 'sha-3' }))

    // seleciona um elemento (reconstrói cabeçalho e corpo do zero)
    const alvo = document.getElementById('t')!
    document.elementFromPoint = () => alvo
    alvo.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
    expect(root.getElementById('mais'), 'a seleção deveria ter reconstruído o corpo').not.toBeNull()

    expect(faixa.textContent).toContain('2 edições')
  })

  it('o aviso do git aparece na faixa quando o servidor manda um', () => {
    const { faixa, entregar } = montar()
    entregar(OK({ avisoGit: 'edição salva, mas o commit do git falhou: sem identidade configurada' }))
    expect(faixa.textContent).toContain('o commit do git falhou')
  })
})

describe('"Ver alterações"', () => {
  it('o botão existe e pede o diff ao servidor', () => {
    const { root, enviados } = montar()
    const botao = root.getElementById('zk-ver-alteracoes') as HTMLButtonElement
    expect(botao, 'o botão "Ver alterações" deveria existir na faixa').not.toBeNull()

    botao.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
    expect(enviados).toContainEqual({ type: 'diff' })
  })

  it('o diff que volta aparece num campo rolável e somente-leitura', () => {
    const { root, entregar } = montar()
    const diff = [
      'diff --git a/index.html b/index.html',
      '@@ -7,7 +7,7 @@',
      '-      font-size: clamp(2rem, 5vw, 4rem);',
      '+      font-size: 34px;',
    ].join('\n')

    entregar({ type: 'diff-ok', git: true, texto: diff })

    const campo = root.getElementById('zk-diff') as HTMLTextAreaElement | null
    expect(campo, 'o campo do diff deveria estar na tela').not.toBeNull()
    expect(campo!.readOnly).toBe(true)
    expect(campo!.value).toBe(diff)
    expect(getComputedStyle(campo!).overflow).toBe('auto')
  })

  it('o diff continua na tela depois de trocar de seleção — a faixa não é reconstruída pelo render da seleção', () => {
    const { root, entregar } = montar()
    entregar({ type: 'diff-ok', git: true, texto: '+ uma linha' })

    const alvo = document.getElementById('t')!
    document.elementFromPoint = () => alvo
    alvo.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))

    expect((root.getElementById('zk-diff') as HTMLTextAreaElement).value).toBe('+ uma linha')
  })

  it('com o git desligado, mostra a explicação que o servidor mandou', () => {
    const { root, entregar } = montar()
    entregar({
      type: 'diff-ok', git: false,
      texto: 'o git está desligado nesta sessão, então não há histórico pra comparar — rode `git init`.',
    })

    const campo = root.getElementById('zk-diff') as HTMLTextAreaElement
    expect(campo.value).toContain('git está desligado')
    expect(campo.value).toContain('git init')
  })

  it('resposta `diff-ok` malformada é ignorada — a barra não desenha um campo vazio fingindo que deu certo', () => {
    const { root, entregar } = montar()
    entregar({ type: 'diff-ok', git: 'sim', texto: 42 })
    expect(root.getElementById('zk-diff')).toBeNull()
  })
})
