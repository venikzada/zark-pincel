import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { load, index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, countTargets, execute, type PatchRequest } from '../../src/server/policy.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))
const reparse = (html: string) => {
  const c = index(html)
  expect(() => postcss.parse(c.css)).not.toThrow()
  return c
}

describe('countTargets', () => {
  const ctx = load(fixture('minimo.html'))

  it('conta quantos elementos o seletor atinge', () => {
    expect(countTargets(ctx, '.titulo')).toBe(1)
    expect(countTargets(ctx, '.chip')).toBe(2)
    expect(countTargets(ctx, '.card')).toBe(2)
    expect(countTargets(ctx, '.inexistente')).toBe(0)
  })
})

describe('decide', () => {
  const ctx = load(fixture('minimo.html'))
  const req = (p: Partial<PatchRequest>): PatchRequest => ({
    selector: '.titulo', prop: 'font-size', value: '34px',
    media: null, targetSelector: '.titulo', ...p,
  })

  it('nível 1 quando a declaração já existe na regra', () => {
    const d = decide(ctx, req({}))
    expect(d.level).toBe(1)
    expect(d.kind).toBe('set-value')
    expect(d.targets).toBe(1)
  })

  it('nível 2 quando a regra existe mas a propriedade não', () => {
    const d = decide(ctx, req({ prop: 'text-wrap', value: 'balance' }))
    expect(d.level).toBe(2)
    expect(d.kind).toBe('add-decl')
  })

  it('nível 3 quando a regra não existe naquele @media', () => {
    const d = decide(ctx, req({ selector: '.chip', targetSelector: '.chip', media: '(max-width: 600px)', prop: 'font-size' }))
    expect(d.level).toBe(3)
    expect(d.kind).toBe('create-rule')
  })

  it('reporta a contagem de alvos para o cliente decidir', () => {
    const d = decide(ctx, req({ selector: '.card', targetSelector: '.card', prop: 'opacity', value: '0.5' }))
    expect(d.targets).toBe(2)
  })

  it('nível 4 só quando não há seletor utilizável', () => {
    const d = decide(ctx, req({ selector: '', targetSelector: '' }))
    expect(d.kind).toBe('inline')
    if (d.kind === 'inline') {
      expect(d.level).toBe(4)
      expect(d.reason).toBeTruthy()
    }
  })
})

describe('execute — o pipeline completo', () => {
  it('nível 1: troca o valor', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()
    expect(out).toContain('font-size: 34px;')
    reparse(out)
  })

  it('nível 2 dentro de @media: o valor do desktop fica INTACTO', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = {
      selector: '.titulo', prop: 'font-size', value: '24px',
      media: '(max-width: 600px)', targetSelector: '.titulo',
    }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()

    // esta é a garantia central do produto
    expect(out).toContain('font-size: clamp(2rem, 5vw, 4rem);')
    const bloco = out.slice(out.indexOf('@media (max-width: 600px)'))
    expect(bloco).toContain('font-size: 24px')
    reparse(out)
  })

  it('nível 3 dentro de @media: cria a regra sem contaminar a regra da raiz', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = {
      selector: '.chip', prop: 'font-size', value: '12px',
      media: '(max-width: 600px)', targetSelector: '.chip',
    }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()

    const bloco = out.slice(out.indexOf('@media (max-width: 600px)'))
    expect(bloco).toContain('.chip')
    expect(bloco).toContain('font-size: 12px')

    // a regra .chip da raiz continua intacta — criar regra dentro do @media
    // não pode contaminar a regra de mesmo seletor fora dele
    expect(out).toContain('.chip { display: inline-block; padding: 4px 8px }')

    reparse(out)
  })

  it('nunca escreve !important', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = { selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo' }
    execute(ed, ctx, req, decide(ctx, req))
    expect(ed.toString()).not.toContain('!important')
  })
})
