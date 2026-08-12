import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import { load, index, type DocContext } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, countTargets, execute, folhaParaRegraNova, type PatchRequest } from '../../src/server/policy.js'

/** Só a variante de estilo do PatchRequest — os literais deste arquivo nunca testam texto. */
type EstiloPatchRequest = Extract<PatchRequest, { kind: 'style' }>

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))
const reparse = (html: string) => {
  const c = index(html)
  expect(() => postcss.parse(c.fontes[0]!.css)).not.toThrow()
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

  it('seletor sintaticamente inválido devolve 0 em vez de lançar', () => {
    expect(() => countTargets(ctx, ':::inválido[')).not.toThrow()
    expect(countTargets(ctx, ':::inválido[')).toBe(0)
  })
})

describe('decide', () => {
  const ctx = load(fixture('minimo.html'))
  const req = (p: Partial<EstiloPatchRequest>): PatchRequest => ({
    kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px',
    media: null, targetSelector: '.titulo', zkId: 0, ...p,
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
      expect(d.targets).toBe(0)
    }
  })

  it('nível 4 também quando não há NENHUMA folha para receber a regra nova, com o motivo declarado', () => {
    // Contexto montado à mão de propósito: `load()`/`index()` recusam um
    // documento sem nenhuma folha editável, então este estado não chega aqui
    // pelo caminho normal hoje. A política declara o caminho mesmo assim —
    // o nível 3 precisa de uma folha, e "não tem nenhuma" tem que virar
    // fallback com motivo, nunca escrita em algum lugar por conveniência.
    const html = '<html><body><p class="solto">oi</p></body></html>'
    const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
    const semFolha: DocContext = { html, doc, sha: '', arquivoHtml: '', fontes: [], ignoradas: [], vigiadas: [] }

    const d = decide(semFolha, req({ selector: '.solto', targetSelector: '.solto' }))

    expect(d.level).toBe(4)
    expect(d.kind).toBe('inline')
    if (d.kind === 'inline') expect(d.reason).toMatch(/folha editável/)
    expect(folhaParaRegraNova(semFolha)).toBeNull()
  })

  it('com N folhas, a que recebe regra nova é sempre a de ORDEM MAIOR', () => {
    // minimo.html tem uma fonte só — a de ordem 0 é também a última
    expect(folhaParaRegraNova(ctx)).toBe(ctx.fontes[0])

    const duas = index('<html><head><style>.a{color:red}</style><style>.b{color:blue}</style></head><body></body></html>')
    expect(duas.fontes).toHaveLength(2)
    expect(folhaParaRegraNova(duas)).toBe(duas.fontes[1])
  })

  /**
   * SVG exportado do Figma/Illustrator carrega o próprio `<style>`, e ele
   * costuma ser o ÚLTIMO do documento — ou seja, venceria o critério de
   * "última fonte em ordem" e a regra nova nasceria DENTRO DO GRÁFICO, onde
   * ela não governa nada da página. Responderia `ok`, mudaria o arquivo, e a
   * tela não mudaria.
   */
  const COM_SVG = `<html><head><style>.a{color:red}</style></head><body>
<svg viewBox="0 0 10 10"><style>.cls-1{fill:#000}</style><path class="cls-1" d="M0 0"/></svg>
<p class="solto">oi</p>
</body></html>`

  it('o `<style>` de dentro de um `<svg>` é lido, mas NÃO recebe regra nova — mesmo sendo o último do documento', () => {
    const ctx = index(COM_SVG)

    expect(ctx.fontes).toHaveLength(2)
    expect(ctx.fontes[0]!.dentroDeSvg).toBe(false)
    expect(ctx.fontes[1]!.dentroDeSvg).toBe(true)
    // a de ORDEM MAIOR é a do svg — e mesmo assim quem recebe é a do <head>
    expect(ctx.fontes[1]!.ordem).toBeGreaterThan(ctx.fontes[0]!.ordem)
    expect(folhaParaRegraNova(ctx)).toBe(ctx.fontes[0])
  })

  it('nível 3 num documento com `<style>` no <head> e `<style>` dentro de `<svg>`: a regra nasce no do <head>', () => {
    const ctx = index(COM_SVG)
    const ed = new Editor(ctx)
    const pedido: PatchRequest = {
      kind: 'style', selector: '.solto', prop: 'color', value: 'blue',
      media: null, targetSelector: '.solto', zkId: 0,
    }
    const d = decide(ctx, pedido)
    expect(d.level).toBe(3)

    execute(ed, ctx, pedido, d)
    const out = ed.toString()

    // a regra existe, uma vez só, e ANTES do `<svg>` — dentro do bloco do <head>
    expect(out).toContain('.solto {')
    expect(out.indexOf('.solto {')).toBeLessThan(out.indexOf('<svg'))
    // o CSS do desenho ficou byte a byte como estava
    expect(out).toContain('<style>.cls-1{fill:#000}</style>')
    reparse(out)
  })
})

describe('execute — o pipeline completo', () => {
  it('nível 1: troca o valor', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = { kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0 }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()
    expect(out).toContain('font-size: 34px;')
    reparse(out)
  })

  it('nível 2 dentro de @media: o valor do desktop fica INTACTO', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = {
      kind: 'style', selector: '.titulo', prop: 'font-size', value: '24px',
      media: '(max-width: 600px)', targetSelector: '.titulo', zkId: 0,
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
      kind: 'style', selector: '.chip', prop: 'font-size', value: '12px',
      media: '(max-width: 600px)', targetSelector: '.chip', zkId: 1,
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
    const req: PatchRequest = { kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0 }
    execute(ed, ctx, req, decide(ctx, req))
    expect(ed.toString()).not.toContain('!important')
  })

  it('rejeita !important lançando, em vez de silenciosamente gravar', () => {
    const ctx = load(fixture('minimo.html'))
    expect(() => {
      const req: PatchRequest = {
        kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px !important',
        media: null, targetSelector: '.titulo', zkId: 0,
      }
      execute(new Editor(ctx), ctx, req, decide(ctx, req))
    }).toThrow(/proibido pela política/)
  })

  it('nível 3 num @media que ainda não existe: ensureMedia cria o bloco na posição certa', () => {
    const ctx = load(fixture('minimo.html'))
    const ed = new Editor(ctx)
    const req: PatchRequest = {
      kind: 'style', selector: '.titulo', prop: 'font-size', value: '18px',
      media: '(max-width: 480px)', targetSelector: '.titulo', zkId: 0,
    }
    execute(ed, ctx, req, decide(ctx, req))
    const out = ed.toString()

    expect(out).toContain('@media (max-width: 480px)')
    const bloco480 = out.slice(out.indexOf('@media (max-width: 480px)'))
    expect(bloco480).toContain('.titulo')
    expect(bloco480).toContain('font-size: 18px')

    // desktop-first: blocos em ordem decrescente de largura — 900, depois 600, depois o novo 480
    const i900 = out.indexOf('@media (max-width: 900px)')
    const i600 = out.indexOf('@media (max-width: 600px)')
    const i480 = out.indexOf('@media (max-width: 480px)')
    expect(i900).toBeGreaterThanOrEqual(0)
    expect(i600).toBeGreaterThan(i900)
    expect(i480).toBeGreaterThan(i600)

    reparse(out)
  })

  it('media query não dimensional é recusada — nunca recebe escrita automática', () => {
    const ctx = load(fixture('minimo.html'))
    const req: PatchRequest = {
      kind: 'style', selector: '.titulo', prop: 'font-size', value: '18px',
      media: '(prefers-color-scheme: dark)', targetSelector: '.titulo', zkId: 0,
    }
    const d = decide(ctx, req)
    expect(d.level).toBe(3)
    expect(() => execute(new Editor(ctx), ctx, req, d)).toThrow(/não dimensional/)
  })
})

describe('execute — barreira de saneamento de prop/value na fronteira (I3)', () => {
  const ctx = load(fixture('minimo.html'))
  const reqBase = (over: Partial<EstiloPatchRequest>): PatchRequest => ({
    kind: 'style', selector: '.titulo', prop: 'font-size', value: '34px', media: null, targetSelector: '.titulo', zkId: 0, ...over,
  })

  it('rejeita value com ; escondendo uma segunda declaração', () => {
    const req = reqBase({ value: '34px; position: absolute' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  it('rejeita !important em qualquer capitalização (case-insensitive em CSS)', () => {
    const req = reqBase({ prop: 'line-height', value: '1.2 !IMPORTANT' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  it('rejeita prop com caractere de fronteira CSS', () => {
    const req = reqBase({ prop: 'font-size; color', value: '10px' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  it('rejeita value tentando fechar/abrir um bloco novo com { e }', () => {
    const req = reqBase({ value: '10px } .x { color: red' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  // e se tiver mais de um vetor por campo? — cobre prop E value, cada um com
  // seu próprio caractere proibido, para não deixar um dos dois sem barreira
  it('rejeita quando o caractere proibido está em prop, mesmo com value limpo', () => {
    const req = reqBase({ prop: '{ color', value: 'red' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  it('valores LEGÍTIMOS com parênteses e vírgulas continuam passando — o validador não pode virar bloqueio burro', () => {
    const legitimos = ['clamp(2rem, 5vw, 4rem)', 'rgb(1, 2, 3)', 'var(--lava)']
    for (const value of legitimos) {
      const req = reqBase({ value })
      expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).not.toThrow()
    }
  })

  // achado 2 da revisão: selector vem da MESMA superfície de WebSocket que
  // prop/value e é interpolado cru em addRuleTo (`${selector} { ${body} }`)
  // — a mesma exposição, sem barreira nenhuma.
  it('rejeita selector com ; escondendo uma declaração extra', () => {
    const req = reqBase({ selector: '.titulo; evil', prop: 'text-wrap', value: 'balance' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  it('rejeita selector tentando fechar/abrir um bloco novo com { e }', () => {
    const req = reqBase({ selector: '.titulo } .x { color: red', prop: 'text-wrap', value: 'balance' })
    expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).toThrow(/proibido pela política/)
  })

  it('selectores LEGÍTIMOS do acervo real continuam passando — combinador, pseudo-classe, atributo e lista', () => {
    const legitimos = ['.hero h1', '.card:nth-child(2)', 'a[href^="#"]', '.a, .b']
    for (const selector of legitimos) {
      const req = reqBase({ selector, targetSelector: selector, prop: 'font-size', value: '10px' })
      expect(() => execute(new Editor(ctx), ctx, req, decide(ctx, req))).not.toThrow()
    }
  })
})
