// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import { variaveisDeCor, ehCor, montarPegaCor } from '../../src/client/panel/color.js'
import type { StampedRule } from '../../src/server/stamp.js'

const REGRAS: StampedRule[] = [
  { selector: ':root', media: null, props: ['--lava', '--bg', '--espaco'] },
  { selector: '.a', media: null, props: ['color'] },
]

beforeEach(() => {
  // limpa qualquer variável deixada por um teste anterior
  for (const nome of ['--lava', '--bg', '--espaco', '--ink']) {
    document.documentElement.style.removeProperty(nome)
  }
})

describe('ehCor', () => {
  it('reconhece as notações que aparecem em CSS real', () => {
    for (const v of ['#F56F10', '#fff', 'rgb(1,2,3)', 'rgba(1,2,3,.5)', 'hsl(1 2% 3%)', 'red', 'var(--lava)']) {
      expect(ehCor(v), v).toBe(true)
    }
  })
  it('rejeita o que não é cor', () => {
    for (const v of ['24px', '1.5', 'sans-serif', 'clamp(1rem, 2vw, 3rem)']) {
      expect(ehCor(v), v).toBe(false)
    }
  })
  // e se tiver mais de uma notação de função de cor? cobre as duas famílias
  // (legada rgb/hsl e moderna oklch/lab), não só rgb
  it('reconhece as notações modernas também (oklch/lab/hwb), não só rgb/hsl', () => {
    for (const v of ['hwb(20 30% 0%)', 'lab(50% 40 20)', 'oklch(0.7 0.15 30)']) {
      expect(ehCor(v), v).toBe(true)
    }
  })
})

describe('variaveisDeCor', () => {
  it('lista as variáveis do arquivo cujo valor é cor', () => {
    document.documentElement.style.setProperty('--lava', '#F56F10')
    document.documentElement.style.setProperty('--bg', '#0c0b0a')
    document.documentElement.style.setProperty('--espaco', '24px')

    const vars = variaveisDeCor(REGRAS)
    const nomes = vars.map(v => v.nome)

    expect(nomes).toContain('--lava')
    expect(nomes).toContain('--bg')
    expect(nomes).not.toContain('--espaco')   // não é cor
  })

  it('devolve lista vazia sem estourar quando não há :root', () => {
    expect(() => variaveisDeCor([{ selector: '.x', media: null, props: ['color'] }])).not.toThrow()
    expect(variaveisDeCor([{ selector: '.x', media: null, props: ['color'] }])).toEqual([])
  })

  // e se tiver MAIS de uma variável de cor? a lista inteira precisa vir, não só a primeira
  it('lista TODAS as variáveis de cor do arquivo, não só a primeira encontrada', () => {
    document.documentElement.style.setProperty('--lava', '#F56F10')
    document.documentElement.style.setProperty('--bg', '#0c0b0a')
    document.documentElement.style.setProperty('--ink', '#f6f2ec')
    const regras: StampedRule[] = [
      { selector: ':root', media: null, props: ['--lava', '--bg', '--ink', '--espaco'] },
    ]
    const nomes = variaveisDeCor(regras).map(v => v.nome)
    expect(nomes.sort()).toEqual(['--bg', '--ink', '--lava'])
  })
})

describe('montarPegaCor — escolher uma variável emite var(--nome), NUNCA o hex resolvido', () => {
  it('a garantia central: clicar na amostra emite var(--nome)', () => {
    // este é o teste que protege o design system do cliente
    const emitido: string[] = []
    document.documentElement.style.setProperty('--lava', '#F56F10')
    const root = document.createElement('div').attachShadow({ mode: 'open' })
    const el = montarPegaCor(root, [{ nome: '--lava', valor: '#F56F10' }], 'red', v => emitido.push(v))
    root.append(el)

    const amostra = root.querySelector('[data-var="--lava"]') as HTMLElement
    amostra.click()

    expect(emitido).toEqual(['var(--lava)'])
    expect(emitido[0]).not.toContain('#F56F10')
  })

  // e se tiver mais de uma variável? clicar na SEGUNDA não pode emitir a primeira
  it('com várias amostras, clicar na segunda emite a variável certa — não a primeira por acidente', () => {
    const emitido: string[] = []
    const root = document.createElement('div').attachShadow({ mode: 'open' })
    const el = montarPegaCor(
      root,
      [{ nome: '--lava', valor: '#F56F10' }, { nome: '--bg', valor: '#0c0b0a' }],
      'red',
      v => emitido.push(v),
    )
    root.append(el)

    ;(root.querySelector('[data-var="--bg"]') as HTMLElement).click()
    expect(emitido).toEqual(['var(--bg)'])
  })

  it('marca a amostra correspondente como selecionada quando o valor atual já é essa variável', () => {
    const root = document.createElement('div').attachShadow({ mode: 'open' })
    const el = montarPegaCor(
      root,
      [{ nome: '--lava', valor: '#F56F10' }, { nome: '--bg', valor: '#0c0b0a' }],
      'var(--bg)',
      () => {},
    )
    root.append(el)

    expect(root.querySelector('[data-var="--bg"]')?.classList.contains('zk-amostra-selecionada')).toBe(true)
    expect(root.querySelector('[data-var="--lava"]')?.classList.contains('zk-amostra-selecionada')).toBe(false)
  })

  it('o input de escape existe, vem DEPOIS das amostras, e mudar o valor emite o hex — nunca converte var em hex sozinho', () => {
    const emitido: string[] = []
    const root = document.createElement('div').attachShadow({ mode: 'open' })
    const el = montarPegaCor(root, [{ nome: '--lava', valor: '#F56F10' }], 'red', v => emitido.push(v))
    root.append(el)

    const filhos = [...el.querySelectorAll('.zk-amostra, .zk-escape-cor')]
    expect(filhos.at(-1)?.className).toBe('zk-escape-cor')

    const input = root.querySelector('.zk-escape-cor') as HTMLInputElement
    input.value = '#123456'
    input.dispatchEvent(new Event('input'))

    expect(emitido).toEqual(['#123456'])
  })
})
