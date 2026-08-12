// @vitest-environment happy-dom
//
// A faixa fala a CAUSA CERTA de cada folha que o editor não enxerga.
//
// Antes, a barra somava todos os motivos e cravava "não é sua (remota ou fora
// da pasta)". Para `inexistente`/`ilegivel`/`auto-referencia` — que são o
// `.css` DO PRÓPRIO USUÁRIO sumido, truncado ou sem permissão — a frase era
// falsa, e mandava ele procurar num CDN em vez de na pasta dele.
import { describe, it, expect, afterEach } from 'vitest'
import { bootstrap } from '../../src/client/bootstrap.js'
import { frasesDeFolhasIgnoradas } from '../../src/client/overlay.js'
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

/** Monta a barra com a contagem/nomes de folhas ignoradas que o servidor teria carimbado. */
function montarComIgnoradas(
  ignoradas: Record<string, number>,
  arquivos: Record<string, string[]> = {},
): HTMLElement {
  document.body.innerHTML = '<h1 data-zk-id="1" id="t">Título</h1>'
  document.elementFromPoint = () => null

  const w = window as unknown as {
    __ZK_RULES: StampedRule[]
    __ZK_SHA: string
    __ZK_ARQUIVO: string
    __ZK_IGNORADAS: Record<string, number>
    __ZK_IGNORADAS_ARQUIVOS: Record<string, string[]>
  }
  w.__ZK_RULES = [{ selector: '#t', media: null, props: ['font-size'], values: { 'font-size': '20px' } }]
  w.__ZK_SHA = 'sha-teste'
  w.__ZK_ARQUIVO = 'index.html'
  w.__ZK_IGNORADAS = ignoradas
  w.__ZK_IGNORADAS_ARQUIVOS = arquivos

  const socket: SocketFalso = { send: () => {}, onMessage: () => {}, onClose: () => {} }
  const { host, root, overlay } = bootstrap({ criarSocket: () => socket })
  desmontar = () => { overlay.destroy(); host.remove() }

  return root.querySelector('.zk-estado') as HTMLElement
}

describe('a faixa separa "não é sua" de "é sua, mas não deu pra ler"', () => {
  it('uma folha remota E uma inexistente: as DUAS causas aparecem, cada uma com a frase certa', () => {
    const faixa = montarComIgnoradas(
      { remota: 1, inexistente: 1 },
      { remota: ['https://fonts.googleapis.com/css2?family=Inter'], inexistente: ['components.css'] },
    )
    const texto = faixa.textContent ?? ''

    // causa 1: a folha do CDN — não é dele, não há o que consertar
    expect(texto).toContain('1 folha de estilo não é sua (remota ou fora da pasta)')

    // causa 2: o `.css` DELE que não abriu — com o nome do arquivo, porque é
    // ali que ele precisa ir olhar
    expect(texto).toContain('1 folha de estilo sua não deu pra ler')
    expect(texto).toContain('components.css')
    expect(texto).toContain('confira se o arquivo existe e está legível')

    // e a mentira antiga não sobrou: a folha sumida NUNCA é contada como
    // "remota ou fora da pasta"
    expect(texto).not.toContain('2 folhas de estilo não são suas')
  })

  it('as duas frases são elementos DISTINTOS na faixa — não um texto só somando causas', () => {
    const faixa = montarComIgnoradas({ remota: 1, ilegivel: 1 }, { ilegivel: ['tokens.css'] })

    const naoSaoSuas = faixa.querySelector('#zk-folhas-invisiveis')
    const ilegiveis = faixa.querySelector('#zk-folhas-ilegiveis')
    expect(naoSaoSuas).not.toBeNull()
    expect(ilegiveis).not.toBeNull()
    expect(ilegiveis?.textContent).toContain('tokens.css')
    expect(naoSaoSuas?.textContent).not.toContain('tokens.css')
  })

  it('só folha remota: a faixa não inventa a segunda causa', () => {
    const faixa = montarComIgnoradas({ remota: 1 }, { remota: ['https://cdn.exemplo/x.css'] })

    expect(faixa.textContent).toContain('1 folha de estilo não é sua')
    expect(faixa.querySelector('#zk-folhas-ilegiveis')).toBeNull()
    // e a URL do CDN não toma a faixa
    expect(faixa.textContent).not.toContain('https://cdn.exemplo/x.css')
  })

  it('nenhuma folha ignorada: nenhuma das duas frases aparece', () => {
    const faixa = montarComIgnoradas({})

    expect(faixa.querySelector('#zk-folhas-invisiveis')).toBeNull()
    expect(faixa.querySelector('#zk-folhas-ilegiveis')).toBeNull()
  })
})

describe('frasesDeFolhasIgnoradas — a função pura por trás da faixa', () => {
  it('agrupa por CAUSA, não por motivo: remota + fora-da-pasta somam na mesma frase', () => {
    const frases = frasesDeFolhasIgnoradas({ remota: 1, 'fora-da-pasta': 1 }, {})

    expect(frases).toHaveLength(1)
    expect(frases[0]?.texto).toContain('2 folhas de estilo não são suas')
  })

  it('inexistente + ilegivel + auto-referencia somam na frase de "é sua, mas não deu pra ler", com os três nomes', () => {
    const frases = frasesDeFolhasIgnoradas(
      { inexistente: 1, ilegivel: 1, 'auto-referencia': 1 },
      { inexistente: ['a.css'], ilegivel: ['b.css'], 'auto-referencia': ['index.html'] },
    )

    expect(frases).toHaveLength(1)
    expect(frases[0]?.texto).toContain('3 folhas de estilo suas não deram pra ler')
    expect(frases[0]?.texto).toContain('a.css, b.css, index.html')
  })

  // A folha de impressão é do usuário, existe e é legível — só não vale pra
  // tela. As duas frases acima mentiriam sobre ela: não é remota nem
  // ilegível, e mandar o dono procurar defeito no arquivo seria mandá-lo
  // procurar o que não existe.
  it('folha que não vale pra tela (media=print) ganha frase PRÓPRIA, com o nome do arquivo', () => {
    const frases = frasesDeFolhasIgnoradas(
      { 'nao-e-para-tela': 1 },
      { 'nao-e-para-tela': ['print.css'] },
    )

    expect(frases).toHaveLength(1)
    expect(frases[0]?.id).toBe('zk-folhas-fora-da-tela')
    expect(frases[0]?.texto).toContain('não vale pra tela')
    expect(frases[0]?.texto).toContain('print.css')
    expect(frases[0]?.texto).not.toContain('não deu pra ler')
    expect(frases[0]?.texto).not.toContain('não é sua')
  })

  it('as três causas convivem: cada uma na sua frase, nenhuma somada com a outra', () => {
    const frases = frasesDeFolhasIgnoradas(
      { remota: 1, ilegivel: 1, 'nao-e-para-tela': 1 },
      { ilegivel: ['b.css'], 'nao-e-para-tela': ['print.css'] },
    )

    expect(frases.map(f => f.id)).toEqual(['zk-folhas-invisiveis', 'zk-folhas-ilegiveis', 'zk-folhas-fora-da-tela'])
  })

  it('sem nome de arquivo, a frase sai sem a lista em vez de inventar um arquivo', () => {
    const frases = frasesDeFolhasIgnoradas({ inexistente: 1 }, {})

    expect(frases[0]?.texto).toBe('1 folha de estilo sua não deu pra ler — confira se o arquivo existe e está legível')
  })

  it('motivo desconhecido não vira frase nenhuma — a barra nunca fala de uma causa que não sabe nomear', () => {
    expect(frasesDeFolhasIgnoradas({ 'motivo-que-nao-existe': 3 }, {})).toEqual([])
  })
})
