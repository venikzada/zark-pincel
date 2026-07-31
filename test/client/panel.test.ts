// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import { montarPainel, TIPOGRAFIA, ESPACAMENTO, type ContextoDoPainel } from '../../src/client/panel/index.js'
import type { StampedRule } from '../../src/server/stamp.js'
import type { PatchRequest } from '../../src/server/policy.js'

/** Monta um ContextoDoPainel de teste, com um `enviar` que acumula os pedidos. */
function montarContexto(el: Element, rules: StampedRule[], overrides: Partial<ContextoDoPainel> = {}): {
  ctx: ContextoDoPainel
  enviados: PatchRequest[]
} {
  const enviados: PatchRequest[] = []
  const ctx: ContextoDoPainel = {
    el, rules, mediaAtual: null, zkId: 0, seletorPadrao: '.alvo',
    enviar: r => enviados.push(r),
    enviarHandoff: () => {},
    ...overrides,
  }
  return { ctx, enviados }
}

beforeEach(() => {
  document.body.innerHTML = ''
  for (const nome of ['--lava', '--bg']) document.documentElement.style.removeProperty(nome)
})

describe('TIPOGRAFIA/ESPACAMENTO — dados, não cadeia de if', () => {
  it('TIPOGRAFIA tem os seis controles do plano, na ordem esperada', () => {
    expect(TIPOGRAFIA.map(c => c.prop)).toEqual([
      'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align', 'text-transform',
    ])
  })
  it('ESPACAMENTO tem os seis controles do plano', () => {
    expect(ESPACAMENTO.map(c => c.prop)).toEqual([
      'margin-top', 'margin-bottom', 'padding', 'gap', 'opacity', 'border-radius',
    ])
  })
})

describe('cada controle emite o PatchRequest com a prop certa (cobre o caso plural)', () => {
  it('margin-top: clicar em "+" emite prop margin-top, não outra propriedade', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    el.style.marginTop = '10px'
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['margin-top'], values: { 'margin-top': '10px' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    const barra = montarPainel(root, ctx)
    root.append(barra)

    const linha = root.querySelector('[data-prop="margin-top"]')!
    ;(linha.querySelector('.zk-mais') as HTMLElement).click()

    expect(enviados).toHaveLength(1)
    expect(enviados[0]).toMatchObject({ kind: 'style', prop: 'margin-top', value: '14px' })
  })

  it('gap: clicar em "+" emite prop gap — não confunde com margin-top (o defeito típico é um controle que só funciona pra UMA propriedade)', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['gap'], values: { gap: '8px' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    ;(root.querySelector('[data-prop="gap"] .zk-mais') as HTMLElement).click()

    expect(enviados).toHaveLength(1)
    expect(enviados[0]).toMatchObject({ prop: 'gap', value: '12px' })
  })

  it('opacity: passo sem unidade — não pode virar "0.55px" nem nada parecido', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['opacity'], values: { opacity: '0.5' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))
    ;(root.querySelector('[data-prop="opacity"] .zk-mais') as HTMLElement).click()

    expect(enviados[0]).toMatchObject({ prop: 'opacity', value: '0.55' })
  })

  it('line-height: passo de 0.05', () => {
    document.body.innerHTML = `<p class="alvo" id="p">x</p>`
    const el = document.getElementById('p')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['line-height'], values: { 'line-height': '1.4' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))
    ;(root.querySelector('[data-prop="line-height"] .zk-mais') as HTMLElement).click()

    expect(enviados[0]).toMatchObject({ prop: 'line-height', value: '1.45' })
  })

  it('letter-spacing: passo em em, mesmo controle não some a unidade', () => {
    document.body.innerHTML = `<p class="alvo" id="p">x</p>`
    const el = document.getElementById('p')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['letter-spacing'], values: { 'letter-spacing': '0.02em' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))
    ;(root.querySelector('[data-prop="letter-spacing"] .zk-mais') as HTMLElement).click()

    expect(enviados[0]).toMatchObject({ prop: 'letter-spacing', value: '0.025em' })
  })

  it('font-weight: controle de opções emite o valor escolhido, prop font-weight', () => {
    document.body.innerHTML = `<p class="alvo" id="p">x</p>`
    const el = document.getElementById('p')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['font-weight'], values: { 'font-weight': '400' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))
    const select = root.querySelector('[data-prop="font-weight"] select') as HTMLSelectElement
    select.value = '700'
    select.dispatchEvent(new Event('change'))

    expect(enviados).toHaveLength(1)
    expect(enviados[0]).toMatchObject({ prop: 'font-weight', value: '700' })
  })

  it('text-align: controle de opções — não confunde com text-transform (mesma família "opcoes")', () => {
    document.body.innerHTML = `<p class="alvo" id="p">x</p>`
    const el = document.getElementById('p')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['text-align'], values: { 'text-align': 'left' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))
    const select = root.querySelector('[data-prop="text-align"] select') as HTMLSelectElement
    select.value = 'center'
    select.dispatchEvent(new Event('change'))

    expect(enviados[0]).toMatchObject({ prop: 'text-align', value: 'center' })
  })

  it('cor: escolher --lava emite prop color com var(--lava), nunca hex', () => {
    document.documentElement.style.setProperty('--lava', '#F56F10')
    document.body.innerHTML = `<h1 class="alvo" id="h">x</h1>`
    const el = document.getElementById('h')!
    const rules: StampedRule[] = [
      { selector: ':root', media: null, props: ['--lava'] },
      { selector: '.alvo', media: null, props: ['color'], values: { color: 'red' } },
    ]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const amostra = root.querySelector('[data-prop="color"] [data-var="--lava"]') as HTMLElement
    amostra.click()

    expect(enviados).toHaveLength(1)
    expect(enviados[0]).toMatchObject({ prop: 'color', value: 'var(--lava)' })
  })

  it('background-color: cor de fundo não se confunde com "color" (props diferentes, mesmo grupo)', () => {
    document.documentElement.style.setProperty('--bg', '#0c0b0a')
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: ':root', media: null, props: ['--bg'] }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const amostra = root.querySelector('[data-prop="background-color"] [data-var="--bg"]') as HTMLElement
    amostra.click()

    expect(enviados[0]).toMatchObject({ prop: 'background-color', value: 'var(--bg)' })
  })
})

describe('passo respeita a unidade do autor', () => {
  // O passo (4, na definição de ESPACAMENTO) é somado na notação em que o
  // autor ESCREVEU o valor — nunca convertido para px. Declarado em rem, o
  // resultado continua em rem — mas o NÚMERO somado é reescalado pra fazer
  // sentido na unidade (0.25rem, não 4rem cru): 1rem + passo(4px) vira
  // 1.25rem (equivalente a +4px numa raiz de 16px), nunca 5rem (16px virando
  // 80px). CORRIGIDO — a asserção '1rem' -> '5rem' encodava o DEFEITO 2
  // (o passo aditivo ignorando a escala da unidade); ver
  // .superpowers/sdd/m2/barra-ajustes-report.md.
  it.each([
    ['16px', '20px'],
    ['1rem', '1.25rem'],
  ])('padding declarado em %s vira %s (nunca converte unidade)', (declarado, esperado) => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['padding'], values: { padding: declarado } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))
    ;(root.querySelector('[data-prop="padding"] .zk-mais') as HTMLElement).click()

    expect(enviados[0]?.kind === 'style' && enviados[0].value).toBe(esperado)
  })
})

describe('calc() e var() avisam e não enviam patch', () => {
  it('margin-top em var(--x): aviso aparece, nenhum botão de passo é clicável (não existe)', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['margin-top'], values: { 'margin-top': 'var(--espaco)' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const linha = root.querySelector('[data-prop="margin-top"]')!
    expect(linha.querySelector('.zk-mais')).toBeNull()
    expect(linha.querySelector('.aviso')).not.toBeNull()
    expect(enviados).toHaveLength(0)
  })

  it('gap em calc(1rem + 2px): mesmo aviso, mesma ausência de botão', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['gap'], values: { gap: 'calc(1rem + 2px)' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const linha = root.querySelector('[data-prop="gap"]')!
    expect(linha.querySelector('.zk-mais')).toBeNull()
    expect(linha.querySelector('.aviso')?.textContent).toMatch(/ajuste pelo código|IA/i)
    expect(enviados).toHaveLength(0)
  })
})

describe('ergonomia — grupos colapsáveis, só o relevante abre sozinho', () => {
  it('elemento de texto (h1): grupo Tipografia começa aberto, Espaçamento fechado', () => {
    document.body.innerHTML = `<h1 class="alvo" id="h">x</h1>`
    const el = document.getElementById('h')!
    const { ctx } = montarContexto(el, [])

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const grupos = [...root.querySelectorAll('details')]
    const tipografia = grupos.find(g => g.querySelector('summary')?.textContent === 'Tipografia')
    const espacamento = grupos.find(g => g.querySelector('summary')?.textContent === 'Espaçamento')
    expect(tipografia?.open).toBe(true)
    expect(espacamento?.open).toBe(false)
  })

  it('elemento container (div): grupo Espaçamento começa aberto, Tipografia fechado', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const { ctx } = montarContexto(el, [])

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const grupos = [...root.querySelectorAll('details')]
    const tipografia = grupos.find(g => g.querySelector('summary')?.textContent === 'Tipografia')
    const espacamento = grupos.find(g => g.querySelector('summary')?.textContent === 'Espaçamento')
    expect(espacamento?.open).toBe(true)
    expect(tipografia?.open).toBe(false)
  })

  it('grupo Cor nunca abre sozinho (fica a um clique, não empurra o layout por padrão)', () => {
    document.body.innerHTML = `<h1 class="alvo" id="h">x</h1>`
    const el = document.getElementById('h')!
    const { ctx } = montarContexto(el, [])

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const cor = [...root.querySelectorAll('details')].find(g => g.querySelector('summary')?.textContent === 'Cor')
    expect(cor?.open).toBe(false)
  })

  // Ergonomia adicional (avaliação do relatório .superpowers/sdd/m2/barra-ajustes-report.md):
  // mudar uma cor custava 3 cliques (selecionar, abrir Cor, clicar na
  // amostra) porque o grupo sempre nascia fechado de novo a cada seleção.
  // Este teste roda POR ÚLTIMO neste arquivo de propósito — `estadoLembradoDoGrupo`
  // é estado de MÓDULO (a barra é reconstruída do zero a cada seleção, sem
  // isto o grupo esqueceria), então mexer nele aqui não pode interferir nos
  // testes anteriores (que checam o estado inicial limpo, heurístico).
  it('lembra que o usuário abriu o grupo Cor manualmente — a PRÓXIMA seleção já nasce com ele aberto', () => {
    document.body.innerHTML = `<h1 class="a" id="h1">x</h1><div class="b" id="d2">y</div>`

    const elH1 = document.getElementById('h1')!
    const { ctx: ctx1 } = montarContexto(elH1, [])
    const root1 = document.createElement('div').attachShadow({ mode: 'open' })
    root1.append(montarPainel(root1, ctx1))

    const cor1 = [...root1.querySelectorAll('details')].find(g => g.querySelector('summary')?.textContent === 'Cor')!
    expect(cor1.open, 'começa fechado, como sempre').toBe(false)

    // usuário clica no <summary> pra abrir — o navegador alterna `.open` e
    // dispara 'toggle' nativamente; aqui simulamos os dois passos.
    cor1.open = true
    cor1.dispatchEvent(new Event('toggle'))

    // NOVA seleção, elemento DIFERENTE — sem o usuário precisar clicar em
    // "Cor" de novo, ela já nasce aberta.
    const elDiv = document.getElementById('d2')!
    const { ctx: ctx2 } = montarContexto(elDiv, [])
    const root2 = document.createElement('div').attachShadow({ mode: 'open' })
    root2.append(montarPainel(root2, ctx2))

    const cor2 = [...root2.querySelectorAll('details')].find(g => g.querySelector('summary')?.textContent === 'Cor')!
    expect(cor2.open, 'a barra deveria lembrar que o usuário abriu Cor manualmente').toBe(true)
  })
})

describe('slider (M2) — grava só ao soltar, nunca a cada arrasto', () => {
  // A GARANTIA CENTRAL do slider: arrastar dispara dezenas de 'input' (um por
  // frame de movimento do ponteiro) — se cada um virasse um patch, um único
  // arraste geraria dezenas de commits git. Este teste simula um arrasto
  // realista (três 'input' seguidos) e prova que ZERO patches saem até o
  // 'change' (soltar o mouse/dedo) — e que exatamente UM patch sai então.
  it('três eventos "input" seguidos de um "change": zero patches durante o arrasto, exatamente um ao soltar', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['margin-top'], values: { 'margin-top': '10px' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const slider = root.querySelector('[data-prop="margin-top"] .zk-slider') as HTMLInputElement
    expect(slider, 'margin-top declarou faixa em spacing.ts — o slider precisa existir').not.toBeNull()

    for (const posicao of ['20', '25', '30']) {
      slider.value = posicao
      slider.dispatchEvent(new Event('input'))
    }
    // Durante o arrasto: preview local (o valor aparece), mas NENHUM patch saiu.
    expect(enviados, 'nenhum patch deve sair enquanto o usuário ainda está arrastando').toHaveLength(0)
    const valorAtual = root.querySelector('[data-prop="margin-top"] .zk-valor')!
    expect(valorAtual.textContent).toBe('30px')   // preview já reflete a última posição

    slider.dispatchEvent(new Event('change'))
    expect(enviados, 'soltar (change) grava exatamente UM patch, não um por "input"').toHaveLength(1)
    expect(enviados[0]).toMatchObject({ kind: 'style', prop: 'margin-top', value: '30px' })
  })

  it('mover o slider sem nunca soltar (só "input") não grava patch nenhum', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['gap'], values: { gap: '8px' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const slider = root.querySelector('[data-prop="gap"] .zk-slider') as HTMLInputElement
    for (let i = 0; i < 12; i++) {
      slider.value = String(10 + i)
      slider.dispatchEvent(new Event('input'))
    }
    expect(enviados).toHaveLength(0)
  })
})

describe('slider (M2) — respeita a notação do autor', () => {
  it('valor declarado em rem: soltar o slider preserva "rem", nunca converte pra px', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    // 1rem, calibrado contra a mesma tabela de escala que o passo aditivo já
    // usa (ESCALA_POR_UNIDADE): 1rem equivale a 16 "px de referência" —
    // mesmo cálculo que faz '1rem' + passo(4px) virar '1.25rem' no teste de
    // "passo respeita a unidade do autor", acima.
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['margin-top'], values: { 'margin-top': '1rem' } }]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const slider = root.querySelector('[data-prop="margin-top"] .zk-slider') as HTMLInputElement
    slider.value = '20'   // +4px-equivalente = +0.25rem
    slider.dispatchEvent(new Event('change'))

    expect(enviados).toHaveLength(1)
    expect(enviados[0]).toMatchObject({ prop: 'margin-top', value: '1.25rem' })
  })

  it('valor declarado em clamp(): soltar o slider preserva "clamp(...)" com os três argumentos, nunca achata pra um número só', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    // Computado "resolvido" fake (happy-dom não calcula clamp/vw de verdade —
    // o mesmo truque que aceitacao-chrome.test.ts precisa de um Chrome real
    // pra evitar; aqui simulamos via estilo inline, como o resto da suíte
    // happy-dom já faz para "computado").
    el.style.marginTop = '20px'
    const rules: StampedRule[] = [
      { selector: '.alvo', media: null, props: ['margin-top'], values: { 'margin-top': 'clamp(10px, 5vw, 30px)' } },
    ]
    const { ctx, enviados } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const linha = root.querySelector('[data-prop="margin-top"]')!
    // clamp não tem passo aditivo com leitura óbvia — sem botões A−/A+, só o slider.
    expect(linha.querySelector('.zk-menos')).toBeNull()
    expect(linha.querySelector('.zk-mais')).toBeNull()
    expect(linha.querySelector('.aviso')).toBeNull()   // clamp não é "bloqueado": tem o slider

    const slider = linha.querySelector('.zk-slider') as HTMLInputElement
    expect(slider).not.toBeNull()

    slider.value = '40'   // dobra o computado (20 -> 40): fator 2
    slider.dispatchEvent(new Event('change'))

    expect(enviados).toHaveLength(1)
    expect(enviados[0]).toMatchObject({ prop: 'margin-top', value: 'clamp(20px, 10vw, 60px)' })
  })

  it('calc()/var(): continua bloqueado — nenhum slider aparece (não tem "escala" nem "passo" com leitura segura)', () => {
    document.body.innerHTML = `<div class="alvo" id="d">x</div>`
    const el = document.getElementById('d')!
    const rules: StampedRule[] = [{ selector: '.alvo', media: null, props: ['margin-top'], values: { 'margin-top': 'calc(1rem + 2px)' } }]
    const { ctx } = montarContexto(el, rules)

    const root = document.createElement('div').attachShadow({ mode: 'open' })
    root.append(montarPainel(root, ctx))

    const linha = root.querySelector('[data-prop="margin-top"]')!
    expect(linha.querySelector('.zk-slider')).toBeNull()
    expect(linha.querySelector('.aviso')).not.toBeNull()
  })
})
