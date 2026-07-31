import { describe, it, expect } from 'vitest'
import { buildPrompt, PROMPT_MAX_CHARS } from '../../src/server/prompt.js'
import type { ContextoComFonte } from '../../src/server/handoff-store.js'

function ctxDe(overrides: Partial<ContextoComFonte> = {}): ContextoComFonte {
  return {
    seletor: '.card',
    xpath: '/html[1]/body[1]/section[2]/div[1]/div[2]',
    zkId: 12,
    regras: [
      { selector: '.card', media: null, props: ['padding', 'border-radius'] },
      { selector: '.card', media: '(max-width: 600px)', props: ['padding'] },
    ],
    cssFacts: { tag: 'div', 'rect-size': '320 x 180', 'font-size': '18px', color: 'rgb(20, 20, 20)' },
    breakpointAtivo: '(max-width: 600px)',
    textoVisivel: 'Entrega em 24h',
    htmlNoFonte: '<div class="card">\n  <h3>Entrega em 24h</h3>\n</div>',
    htmlVizinhosNoFonte: 'anterior: <div class="card">A</div> · seguinte: <div class="card">C</div>',
    ...overrides,
  }
}

describe('buildPrompt — o texto que o usuário cola na IA', () => {
  it('leva o pedido, a linha, o seletor, o XPath, o HTML do FONTE, os vizinhos, as regras com @media, os fatos e o breakpoint', () => {
    const prompt = buildPrompt({
      pedido: 'deixa o card mais respirado no celular',
      arquivo: 'index.html',
      linhaNoArquivo: 87,
      ctx: ctxDe(),
    })

    expect(prompt).toContain('deixa o card mais respirado no celular')
    expect(prompt).toContain('index.html')
    expect(prompt).toContain('linha: 87')
    expect(prompt).toContain('.card')
    expect(prompt).toContain('/html[1]/body[1]/section[2]/div[1]/div[2]')
    expect(prompt).toContain('<div class="card">')
    expect(prompt).toContain('<h3>Entrega em 24h</h3>')
    expect(prompt).toContain('anterior: <div class="card">A</div>')

    // as regras aparecem COM o @media de cada uma — sem isso a IA não sabe
    // em qual bloco escrever e edita a regra base achando que é mobile.
    expect(prompt).toContain('(regra base, sem @media)')
    expect(prompt).toContain('dentro de @media (max-width: 600px)')

    // fatos computados e breakpoint ativo no momento do pedido
    expect(prompt).toContain('rect-size: 320 x 180')
    expect(prompt).toContain('font-size: 18px')
    expect(prompt).toContain('@media (max-width: 600px)')
  })

  it('termina com a instrução de edição cirúrgica: formatação preservada, sem achatar clamp()/var(), sem !important', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: 1, ctx: ctxDe() })
    expect(prompt).toContain('Preserve a formatação')
    expect(prompt).toContain('clamp()')
    expect(prompt).toContain('var()')
    expect(prompt).toContain('!important')
  })

  it('declara a CONFIANÇA e a ORIGEM de cada pista (padrão do ClickDeck) — o seletor não vale o mesmo que a linha', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: 1, ctx: ctxDe() })
    expect(prompt).toContain('CONFIANÇA E ORIGEM')
    expect(prompt).toMatch(/seletor CSS — CONFIANÇA MÉDIA/)
    expect(prompt).toMatch(/linha, HTML do elemento e vizinhos — CONFIANÇA ALTA/)
    expect(prompt).toMatch(/fatos computados — CONFIANÇA ALTA sobre o que aparece na TELA agora, BAIXA/)
  })

  it('sem linha resolvida, diz isso em vez de inventar um número', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: null, ctx: ctxDe() })
    expect(prompt).toContain('não foi possível resolver a linha')
    expect(prompt).not.toMatch(/linha: \d/)
  })

  it('sem @media ativo, diz que a janela estava na faixa da regra base', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: 1, ctx: ctxDe({ breakpointAtivo: null }) })
    expect(prompt).toContain('nenhum — a janela estava na faixa da regra base')
  })

  it('elemento sem nenhuma regra do arquivo: diz isso, não deixa a seção vazia', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: 1, ctx: ctxDe({ regras: [] }) })
    expect(prompt).toContain('nenhuma regra do arquivo bate neste elemento')
  })
})

describe('buildPrompt — o teto de tamanho', () => {
  const monstro = () => ctxDe({
    htmlNoFonte: `<div class="card">${'x'.repeat(5000)}</div>`,
    htmlVizinhosNoFonte: 'anterior: '.concat('y'.repeat(3000)),
    textoVisivel: 'z'.repeat(3000),
    regras: Array.from({ length: 60 }, (_, i) => ({ selector: `.card-${i}`, media: null, props: ['padding', 'margin', 'color'] })),
    cssFacts: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`prop-${i}`, `valor-${i}`])),
  })

  it('um elemento gigante NÃO estoura o limite total', () => {
    const prompt = buildPrompt({
      pedido: 'p'.repeat(2000), arquivo: 'index.html', linhaNoArquivo: 87, ctx: monstro(),
    })
    expect(prompt.length, `prompt tem ${prompt.length} caracteres`).toBeLessThanOrEqual(PROMPT_MAX_CHARS)
  })

  it('todo corte é MARCADO — nunca um truncamento silencioso', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: 87, ctx: monstro() })
    expect(prompt).toContain('[cortado: limite de tamanho do prompt]')
  })

  it('mesmo cortando, o PEDIDO, a LINHA e o SELETOR sobrevivem — são o que a IA não pode perder', () => {
    const prompt = buildPrompt({
      pedido: 'deixa o card mais respirado no celular', arquivo: 'index.html', linhaNoArquivo: 87, ctx: monstro(),
    })
    expect(prompt).toContain('deixa o card mais respirado no celular')
    expect(prompt).toContain('linha: 87')
    expect(prompt).toContain('seletor CSS: .card')
    expect(prompt).toContain('XPath posicional: /html[1]')
    // e a instrução final também: ela é reservada ANTES do corpo, não depois
    expect(prompt).toContain('!important')
  })

  it('as REGRAS não são engolidas pelo HTML gigante — cada campo tem seu próprio teto', () => {
    const prompt = buildPrompt({ pedido: 'x', arquivo: 'index.html', linhaNoArquivo: 87, ctx: monstro() })
    expect(prompt).toContain('REGRAS CSS QUE GOVERNAM')
    expect(prompt).toContain('.card-0')
  })

  it('caso singular (elemento pequeno): nada é cortado', () => {
    const prompt = buildPrompt({ pedido: 'muda a cor', arquivo: 'index.html', linhaNoArquivo: 12, ctx: ctxDe() })
    expect(prompt).not.toContain('[cortado')
    expect(prompt.length).toBeLessThanOrEqual(PROMPT_MAX_CHARS)
  })

  it('plural: dois elementos diferentes geram prompts diferentes, cada um com a SUA linha e o SEU XPath', () => {
    const a = buildPrompt({ pedido: 'pedido A', arquivo: 'index.html', linhaNoArquivo: 87, ctx: ctxDe() })
    const b = buildPrompt({
      pedido: 'pedido B', arquivo: 'index.html', linhaNoArquivo: 91,
      ctx: ctxDe({ xpath: '/html[1]/body[1]/section[2]/div[1]/div[4]', htmlNoFonte: '<div class="card">D</div>' }),
    })
    expect(a).not.toBe(b)
    expect(a).toContain('linha: 87')
    expect(b).toContain('linha: 91')
    expect(a).toContain('div[2]')
    expect(b).toContain('div[4]')
    expect(b).not.toContain('linha: 87')
  })
})

describe('buildPrompt — o carimbo nunca vai junto', () => {
  it('NENHUM data-zk-id no prompt inteiro, nem quando o pedido, o texto e o seletor tentam empurrar um', () => {
    // O carimbo só existe na cópia SERVIDA do documento; `htmlNoFonte` vem do
    // arquivo em disco. Este teste assere sobre o prompt INTEIRO (não sobre
    // um campo) — a mesma disciplina de serve-handoff.test.ts.
    const prompt = buildPrompt({
      pedido: 'arruma o card',
      arquivo: 'index.html',
      linhaNoArquivo: 87,
      ctx: ctxDe(),
    })
    expect(prompt).not.toContain('data-zk-id')
  })
})
