/**
 * O nível 3 ficava IMPOSSÍVEL quando a última folha do documento não podia
 * ancorar a regra nova. `decide` devolvia nível 3 olhando só "existe folha?",
 * e `execute` estourava depois:
 *
 *   | última folha   | antes                                              |
 *   |----------------|----------------------------------------------------|
 *   | com regra base | grava                                              |
 *   | só `@media`    | erro "não há regra base no arquivo para ancorar…"  |
 *   | vazia          | erro "container vazio não é suportado no M1"       |
 *
 * `tokens.css` + `components.css` + `responsive.css` é layout normal, e um
 * `custom.css` VAZIO é justamente o arquivo onde o usuário mais espera que a
 * regra nova caia. A correção degrada: tenta a folha anterior em ordem de
 * documento e, se nenhuma servir, cai no nível 4 com o motivo declarado — o
 * mesmo caminho que a spec §5.4 já manda no caso vizinho.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, execute, type PatchRequest } from '../../src/server/policy.js'

let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })

const COMPONENTS = '.card {\n  padding: 24px;\n}\n\n@media (max-width: 760px) {\n  .card {\n    padding: 12px;\n  }\n}\n'

/**
 * Um projeto de N folhas, na ordem dada. A ÚLTIMA é a que o critério de
 * "ordem maior" escolheria primeiro.
 */
function projeto(folhas: Array<{ nome: string; css: string }>): {
  html: string
  arquivo: (nome: string) => string
} {
  dir = mkdtempSync(join(tmpdir(), 'degrade-'))
  for (const f of folhas) writeFileSync(join(dir, f.nome), f.css, 'utf8')
  const links = folhas.map(f => `<link rel="stylesheet" href="${f.nome}">`).join('\n')
  const html = join(dir, 'index.html')
  writeFileSync(html, `<html><head>\n${links}\n</head><body><div class="card"><p>oi</p></div></body></html>\n`, 'utf8')
  return { html: realpathSync(html), arquivo: (nome: string) => realpathSync(join(dir, nome)) }
}

const pedido = (over: Partial<Extract<PatchRequest, { kind: 'style' }>> = {}): PatchRequest => ({
  kind: 'style', selector: '.card p', prop: 'color', value: 'green',
  media: null, targetSelector: '.card p', zkId: 1, ...over,
})

describe('nível 3 — degradê quando a última folha não pode ancorar', () => {
  it('última folha VAZIA: a regra nasce na anterior, e a vazia continua vazia', () => {
    const { html, arquivo } = projeto([
      { nome: 'components.css', css: COMPONENTS },
      { nome: 'custom.css', css: '' },
    ])
    const ctx = load(html)
    const req = pedido()

    const d = decide(ctx, req)
    expect(d.level).toBe(3)

    const ed = new Editor(ctx)
    execute(ed, ctx, req, d)
    const alterados = ed.arquivosAlterados()

    expect([...alterados.keys()]).toEqual([arquivo('components.css')])
    expect(alterados.get(arquivo('components.css'))).toContain('.card p { color: green; }')
    // e a folha vazia não foi tocada — byte a byte
    expect(readFileSync(arquivo('custom.css'), 'utf8')).toBe('')
  })

  it('última folha só com @media: idem — a regra base nasce na anterior', () => {
    const { html, arquivo } = projeto([
      { nome: 'components.css', css: COMPONENTS },
      { nome: 'responsive.css', css: '@media (max-width: 480px) {\n  .card { padding: 4px; }\n}\n' },
    ])
    const ctx = load(html)
    const req = pedido()

    const d = decide(ctx, req)
    expect(d.level).toBe(3)

    const ed = new Editor(ctx)
    execute(ed, ctx, req, d)

    const alterados = ed.arquivosAlterados()
    expect([...alterados.keys()]).toEqual([arquivo('components.css')])
    // regra base entra ANTES do @media da própria folha, como sempre
    const saida = alterados.get(arquivo('components.css'))!
    expect(saida.indexOf('.card p')).toBeLessThan(saida.indexOf('@media'))
  })

  it('três folhas, as DUAS últimas imprestáveis: desce até a que serve', () => {
    const { html, arquivo } = projeto([
      { nome: 'tokens.css', css: ':root { --x: 1px; }\n' },
      { nome: 'components.css', css: COMPONENTS },
      { nome: 'responsive.css', css: '@media (max-width: 480px) {\n  .card { padding: 4px; }\n}\n' },
      { nome: 'custom.css', css: '\n\n' },
    ])
    const ctx = load(html)
    const req = pedido()
    const ed = new Editor(ctx)
    execute(ed, ctx, req, decide(ctx, req))

    expect([...ed.arquivosAlterados().keys()]).toEqual([arquivo('components.css')])
  })

  it('a única folha é vazia: nível 4 com motivo que NOMEIA o arquivo e não fala em "M1"', () => {
    const { html } = projeto([{ nome: 'custom.css', css: '' }])
    const ctx = load(html)

    const d = decide(ctx, pedido())

    expect(d.level).toBe(4)
    if (d.kind === 'inline') {
      expect(d.reason).toContain('custom.css')
      expect(d.reason).toContain('está vazia')
      expect(d.reason).not.toContain('M1')
      expect(d.reason).not.toContain('container')
    }
  })

  it('a única folha só tem @media: nível 4, com o motivo próprio desse caso', () => {
    const { html } = projeto([
      { nome: 'responsive.css', css: '@media (max-width: 480px) {\n  .card { padding: 4px; }\n}\n' },
    ])
    const ctx = load(html)

    const d = decide(ctx, pedido())

    expect(d.level).toBe(4)
    if (d.kind === 'inline') {
      expect(d.reason).toContain('responsive.css')
      expect(d.reason).toContain('@media')
      expect(d.reason).not.toContain('M1')
    }
  })

  it('e a mensagem do nível 4 chega inteira a quem grava, sem citar milestone', () => {
    const { html } = projeto([{ nome: 'custom.css', css: '' }])
    const ctx = load(html)
    const req = pedido()
    const d = decide(ctx, req)

    expect(() => execute(new Editor(ctx), ctx, req, d)).toThrow(/custom\.css/)
    expect(() => execute(new Editor(ctx), ctx, req, d)).not.toThrow(/M1/)
  })

  it('degradê com @media: o bloco novo nasce na folha anterior que tem âncora', () => {
    const { html, arquivo } = projeto([
      { nome: 'components.css', css: COMPONENTS },
      { nome: 'custom.css', css: '' },
    ])
    const ctx = load(html)
    const req = pedido({ media: '(max-width: 480px)' })

    const d = decide(ctx, req)
    expect(d.level).toBe(3)

    const ed = new Editor(ctx)
    execute(ed, ctx, req, d)

    const saida = ed.arquivosAlterados().get(arquivo('components.css'))!
    expect(saida).toContain('@media (max-width: 480px)')
    expect(saida.indexOf('@media (max-width: 480px)')).toBeGreaterThan(saida.indexOf('@media (max-width: 760px)'))
  })

  /**
   * O degradê tem limite: escrever numa folha ANTERIOR só vale enquanto a
   * regra criada continuar governando. Uma regra dentro de `@media` não ganha
   * especificidade — se uma folha POSTERIOR declara a MESMA PROPRIEDADE para o
   * mesmo seletor na raiz, é ela que vence, e a nossa regra não mudaria nada
   * na tela. Aí o honesto é o nível 4, não um `ok` invisível.
   *
   * O limite é por PROPRIEDADE, e os dois testes abaixo são exatamente o par
   * que prova isso — um de cada lado da fronteira.
   *
   * A VERSÃO ANTERIOR DESTE TESTE CONGELAVA UMA RECUSA FALSA: ela pedia
   * `font-size` enquanto `custom.css` declarava só `color`, e afirmava nível 4
   * como se fosse o certo. Ninguém disputava o `font-size` — a regra criada em
   * `components.css` governaria a ≤480px sem problema algum, e a ferramenta
   * respondia "não consigo gravar" onde daria. Um teste que encoda o
   * comportamento errado o mantém errado para sempre, com a suíte verde; por
   * isso a expectativa foi corrigida em vez de o teste ser apagado.
   */
  it('degrada normalmente quando a folha POSTERIOR declara OUTRA propriedade — ninguém disputa', () => {
    const { html, arquivo } = projeto([
      { nome: 'components.css', css: COMPONENTS },
      { nome: 'custom.css', css: '.card p { color: red; }\n' },
    ])
    const ctx = load(html)
    const req = pedido({ media: '(max-width: 480px)', prop: 'font-size', value: '12px' })

    const d = decide(ctx, req)
    expect(d.level).toBe(3)

    const ed = new Editor(ctx)
    execute(ed, ctx, req, d)

    const alterados = ed.arquivosAlterados()
    expect([...alterados.keys()]).toEqual([arquivo('components.css')])
    const saida = alterados.get(arquivo('components.css'))!
    expect(saida).toContain('@media (max-width: 480px)')
    expect(saida).toContain('font-size: 12px')
    // e `custom.css` continua byte a byte o original
    expect(readFileSync(arquivo('custom.css'), 'utf8')).toBe('.card p { color: red; }\n')
  })

  it('não degrada para dentro de @media quando a folha POSTERIOR declara a MESMA propriedade na raiz', () => {
    const { html } = projeto([
      { nome: 'components.css', css: COMPONENTS },
      { nome: 'custom.css', css: '.card p { font-size: 14px; }\n' },
    ])
    const ctx = load(html)
    // `custom.css` não tem @media nenhum (não ancora bloco novo), e
    // `components.css` perderia para o `font-size` de `.card p` que custom.css
    // declara fora de @media — a gravação ali seria invisível na tela.
    const d = decide(ctx, pedido({ media: '(max-width: 480px)', prop: 'font-size', value: '12px' }))

    expect(d.level).toBe(4)
    if (d.kind === 'inline') {
      expect(d.reason).toContain('perderia')
      expect(d.reason).toContain('font-size')
    }
  })
})
