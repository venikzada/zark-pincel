import { describe, it, expect } from 'vitest'
import { index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, execute, type PatchRequest } from '../../src/server/policy.js'

const doc = () =>
  index(`<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body><p class="a">antes</p></body></html>`)

describe('política com operação de texto', () => {
  it('decide roteia texto para a operação própria', () => {
    const ctx = doc()
    const r: PatchRequest = { kind: 'text', zkId: 0, texto: 'depois' }
    const d = decide(ctx, r)
    expect(d.kind).toBe('set-text')
  })

  it('execute grava o texto', () => {
    const ctx = doc()
    const ed = new Editor(ctx)
    const r: PatchRequest = { kind: 'text', zkId: 0, texto: 'depois' }
    execute(ed, ctx, r, decide(ctx, r))
    expect(ed.toString()).toContain('<p class="a">depois</p>')
  })

  it('operação de texto não conta alvos nem pede confirmação', () => {
    const ctx = doc()
    const d = decide(ctx, { kind: 'text', zkId: 0, texto: 'x' })
    expect(d.targets).toBe(1)
  })

  it('estilo continua funcionando como antes', () => {
    const ctx = doc()
    const r: PatchRequest = {
      kind: 'style', selector: '.a', prop: 'color', value: 'blue',
      media: null, targetSelector: '.a', zkId: 0,
    }
    expect(decide(ctx, r).kind).toBe('set-value')
  })

  // e se tiver mais de um pedido de texto na mesma sessão? — cada um aponta
  // pro seu próprio zkId, e a política não confunde um com outro
  it('dois pedidos de texto seguidos, para elementos diferentes, gravam cada um no seu lugar', () => {
    const ctx = index(
      `<!DOCTYPE html><html><head><style>.a{color:red}</style></head><body><p>um</p><p>dois</p></body></html>`,
    )
    const ed = new Editor(ctx)
    execute(ed, ctx, { kind: 'text', zkId: 0, texto: 'UM' }, decide(ctx, { kind: 'text', zkId: 0, texto: 'UM' }))
    execute(ed, ctx, { kind: 'text', zkId: 1, texto: 'DOIS' }, decide(ctx, { kind: 'text', zkId: 1, texto: 'DOIS' }))
    const out = ed.toString()
    expect(out).toContain('<p>UM</p>')
    expect(out).toContain('<p>DOIS</p>')
  })

  it('decisão de texto com pedido de estilo é rejeitada em vez de gravar algo incoerente', () => {
    const ctx = doc()
    const decisaoDeTexto = decide(ctx, { kind: 'text', zkId: 0, texto: 'x' })
    const pedidoDeEstilo: PatchRequest = {
      kind: 'style', selector: '.a', prop: 'color', value: 'blue', media: null, targetSelector: '.a', zkId: 0,
    }
    expect(() => execute(new Editor(ctx), ctx, pedidoDeEstilo, decisaoDeTexto)).toThrow(/incompatível/)
  })
})
