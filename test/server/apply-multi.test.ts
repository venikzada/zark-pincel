import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load, fonteDaRegra, type DocContext } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { writeAllAtomic, ShaConflictError, CssRegressionError } from '../../src/server/write.js'
import { findRule } from '../../src/server/convention.js'
import { decide, execute, folhaParaRegraNova, type PatchRequest } from '../../src/server/policy.js'
import { stamp } from '../../src/server/stamp.js'
import type { Rule } from 'postcss'

let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })

/**
 * Projeto com DUAS folhas que declaram seletores DIFERENTES: a externa
 * (`components.css`, ordem 0) declara `.card`, e o `<style>` do HTML (ordem 1)
 * declara `.titulo`.
 *
 * O docstring anterior dizia "ambos declarando `.card`", o que é FALSO — e foi
 * lendo essa frase que o caso "mesmo seletor nas duas folhas" pareceu coberto
 * pela suíte. Ele não estava; ver `projetoMesmoSeletor`, logo abaixo, que é a
 * fixture que de fato o cobre.
 */
function projeto(): { html: string; css: string } {
  dir = mkdtempSync(join(tmpdir(), 'multi-'))
  const css = join(dir, 'components.css')
  const html = join(dir, 'index.html')
  writeFileSync(css, '.card { padding: 8px; }\n', 'utf8')
  writeFileSync(html, `<html><head>
<link rel="stylesheet" href="components.css">
<style>.titulo { font-size: 20px; }</style>
</head><body><div class="card"><h1 class="titulo">Oi</h1></div></body></html>
`, 'utf8')
  // `load()` resolve cada `fonte.arquivo` com `realpathSync` (mesma
  // convenção de `css-sources.test.ts`) — necessário porque o `tmpdir()` do
  // macOS (`/var/...`) é ele mesmo um symlink para `/private/var/...`.
  // Sem isso, comparar `alterados.keys()` com o caminho cru de `mkdtempSync`
  // falharia por uma diferença de symlink, não por um bug de verdade.
  return { html: realpathSync(html), css: realpathSync(css) }
}

/**
 * O projeto que a suíte NÃO tinha: o MESMO seletor declarado nas duas folhas
 * — `tokens.css` (ordem 0) com o valor base e `components.css` (ordem 1)
 * sobrescrevendo. É o layout normal de um projeto com design system em
 * arquivo separado, e é sobre ele que vale o critério da spec §5.6 nº 3: a
 * gravação cai na folha que GOVERNA (a de ordem maior), e a outra não é
 * tocada.
 */
function projetoMesmoSeletor(): { html: string; tokens: string; components: string } {
  dir = mkdtempSync(join(tmpdir(), 'mesmo-seletor-'))
  const tokens = join(dir, 'tokens.css')
  const components = join(dir, 'components.css')
  const html = join(dir, 'index.html')
  writeFileSync(tokens, '.card {\n  font-size: 8px;\n}\n', 'utf8')
  writeFileSync(components, '.card {\n  font-size: 12px;\n}\n', 'utf8')
  writeFileSync(html, `<html><head>
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="components.css">
</head><body><div class="card">Oi</div></body></html>
`, 'utf8')
  return { html: realpathSync(html), tokens: realpathSync(tokens), components: realpathSync(components) }
}

/** A regra `seletor` dentro da fonte de índice `i`. */
const regraDa = (ctx: ReturnType<typeof load>, i: number, seletor: string): Rule => {
  let achada: Rule | null = null
  ctx.fontes[i]!.root.walkRules(r => { if (r.selector === seletor) achada = r })
  if (!achada) throw new Error(`regra ${seletor} não existe na fonte ${i}`)
  return achada
}

describe('Editor sobre N arquivos', () => {
  it('editar regra da folha EXTERNA marca só o .css — o HTML não entra no conjunto', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 0, '.card'), 'padding', '16px')
    const alterados = ed.arquivosAlterados()

    expect([...alterados.keys()]).toEqual([css])
    expect(alterados.get(css)).toContain('padding: 16px')
    expect(alterados.has(html)).toBe(false)
  })

  it('editar regra do <style> marca só o HTML', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 1, '.titulo'), 'font-size', '30px')
    const alterados = ed.arquivosAlterados()

    expect([...alterados.keys()]).toEqual([html])
    expect(alterados.get(html)).toContain('font-size: 30px')
    expect(alterados.has(css)).toBe(false)
  })

  it('plural: uma edição que toca AS DUAS folhas devolve os dois arquivos, cada um com a sua mudança', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 0, '.card'), 'padding', '16px')
    ed.setDeclValue(regraDa(ctx, 1, '.titulo'), 'font-size', '30px')
    const alterados = ed.arquivosAlterados()

    expect(alterados.size).toBe(2)
    expect(alterados.get(css)).toContain('padding: 16px')
    expect(alterados.get(css)).not.toContain('font-size')
    expect(alterados.get(html)).toContain('font-size: 30px')
    expect(alterados.get(html)).not.toContain('padding: 16px')
  })

  it('DOIS <style> no mesmo HTML compartilham o mesmo texto base — nenhuma edição se perde', () => {
    dir = mkdtempSync(join(tmpdir(), 'dois-style-'))
    const htmlCru = join(dir, 'index.html')
    writeFileSync(htmlCru, `<html><head>
<style>.a { color: red; }</style>
<style>.b { color: blue; }</style>
</head><body></body></html>
`, 'utf8')
    const html = realpathSync(htmlCru)
    const ctx = load(html)
    const ed = new Editor(ctx)

    ed.setDeclValue(regraDa(ctx, 0, '.a'), 'color', 'green')
    ed.setDeclValue(regraDa(ctx, 1, '.b'), 'color', 'purple')
    const saida = ed.arquivosAlterados().get(html) ?? ''

    // As DUAS têm que sobreviver. Um MagicString por FONTE perderia a primeira.
    expect(saida).toContain('color: green')
    expect(saida).toContain('color: purple')
  })

  it('regra órfã (de um root que não é de nenhuma fonte) é RECUSADA, não gravada às cegas', () => {
    const { html } = projeto()
    const ctx = load(html)
    const ed = new Editor(ctx)
    const outroCtx = load(html)   // roots diferentes, mesmo conteúdo

    expect(() => ed.setDeclValue(regraDa(outroCtx, 0, '.card'), 'padding', '16px'))
      .toThrow(/não pertence a nenhuma folha/)
  })
})

describe('writeAllAtomic — todos ou nenhum', () => {
  it('grava os dois arquivos e devolve o sha novo de cada um', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const fonteCss = ctx.fontes[0]!
    const fonteHtml = ctx.fontes[1]!

    const shas = writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: fonteCss.sha, ehHtml: false },
      { arquivo: html, conteudo: ctx.html.replace('20px', '30px'), shaEsperado: fonteHtml.sha, ehHtml: true },
    ])

    expect(shas.size).toBe(2)
    expect(readFileSync(css, 'utf8')).toContain('16px')
    expect(readFileSync(html, 'utf8')).toContain('30px')
    expect(shas.get(css)).not.toBe(fonteCss.sha)
  })

  it('sha divergente no SEGUNDO arquivo: o PRIMEIRO não pode ter sido tocado', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const cssAntes = readFileSync(css, 'utf8')
    const htmlAntes = readFileSync(html, 'utf8')

    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha, ehHtml: false },
      { arquivo: html, conteudo: 'qualquer coisa', shaEsperado: 'sha-que-nao-bate', ehHtml: true },
    ])).toThrow(ShaConflictError)

    // meia edição aplicada é pior que edição nenhuma
    expect(readFileSync(css, 'utf8')).toBe(cssAntes)
    expect(readFileSync(html, 'utf8')).toBe(htmlAntes)
  })

  it('sha divergente no TERCEIRO arquivo (de três): os dois primeiros continuam intactos', () => {
    // Todos os testes acima usam dois arquivos — "mais de um" hoje sempre
    // significou exatamente dois. Este prova que a garantia é "todos",
    // não "os dois primeiros": um terceiro arquivo (nem HTML nem a folha
    // já usada nos outros testes) com sha divergente também barra a
    // gravação dos outros dois, que já tinham passado na conferência.
    const { html, css } = projeto()
    const ctx = load(html)
    const outraCss = join(dir, 'outra.css')
    writeFileSync(outraCss, '.x { color: red; }\n', 'utf8')

    const cssAntes = readFileSync(css, 'utf8')
    const htmlAntes = readFileSync(html, 'utf8')
    const outraAntes = readFileSync(outraCss, 'utf8')

    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha, ehHtml: false },
      { arquivo: html, conteudo: ctx.html.replace('20px', '30px'), shaEsperado: ctx.fontes[1]!.sha, ehHtml: true },
      { arquivo: outraCss, conteudo: '.x { color: blue; }\n', shaEsperado: 'sha-que-nao-bate', ehHtml: false },
    ])).toThrow(ShaConflictError)

    // os dois primeiros já tinham passado na conferência de sha — mesmo
    // assim, nenhum dos três pode ter sido tocado.
    expect(readFileSync(css, 'utf8')).toBe(cssAntes)
    expect(readFileSync(html, 'utf8')).toBe(htmlAntes)
    expect(readFileSync(outraCss, 'utf8')).toBe(outraAntes)
  })

  it('CSS inválido em UMA das folhas impede a gravação das DUAS', () => {
    const { html, css } = projeto()
    const ctx = load(html)
    const cssAntes = readFileSync(css, 'utf8')

    // Matcher explícito: um `.toThrow()` seco aceita QUALQUER exceção —
    // inclusive um `TypeError` de refatoração — e passaria dizendo que a
    // proteção de CSS inválido funciona quando ela nem chegou a rodar.
    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha, ehHtml: false },
      { arquivo: html, conteudo: ctx.html.replace('.titulo {', '.titulo {{{'), shaEsperado: ctx.fontes[1]!.sha, ehHtml: true },
    ])).toThrow(CssRegressionError)

    expect(readFileSync(css, 'utf8')).toBe(cssAntes)
  })

  it('um .css PURO é validado como CSS — não passa por index(), que exigiria <style>', () => {
    const { css } = projeto()
    const ctx = load(join(dir, 'index.html'))

    // Se a validação ainda usasse index(conteudo).css, isto lançaria
    // "Nenhum CSS editável" para um conteúdo que é CSS perfeitamente válido.
    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha, ehHtml: false },
    ])).not.toThrow()
    expect(readFileSync(css, 'utf8')).toContain('16px')
  })
})

/**
 * O critério da spec §5.6 nº 3 sobre a fixture que faltava: o MESMO seletor
 * declarado nas DUAS folhas. Até este arquivo ganhar `projetoMesmoSeletor`,
 * nenhum teste da suíte punha `.card` nas duas pontas — o docstring de
 * `projeto()` afirmava que sim, e era falso.
 */
describe('§5.6 nº 3 — mesmo seletor nas duas folhas: a gravação cai na de ORDEM MAIOR', () => {
  it('a edição vai para components.css (ordem 1); tokens.css fica byte a byte intacto', () => {
    const { html, tokens, components } = projetoMesmoSeletor()
    const tokensAntes = readFileSync(tokens, 'utf8')
    const ctx = load(html)

    // a regra que GOVERNA é a da folha de ordem maior
    const regra = findRule(ctx, '.card', null)!
    expect(fonteDaRegra(ctx, regra)!.arquivo).toBe(components)

    const req: PatchRequest = {
      kind: 'style', selector: '.card', prop: 'font-size', value: '16px',
      media: null, targetSelector: '.card', zkId: 0,
    }
    const d = decide(ctx, req)
    expect(d.level).toBe(1)

    const ed = new Editor(ctx)
    execute(ed, ctx, req, d)
    const alterados = ed.arquivosAlterados()

    // só um arquivo entra no conjunto: o que governa
    expect([...alterados.keys()]).toEqual([components])

    writeAllAtomic([...alterados].map(([arquivo, conteudo]) => ({
      arquivo, conteudo,
      shaEsperado: ctx.fontes.find(f => f.arquivo === arquivo)!.sha,
      ehHtml: false,
    })))

    expect(readFileSync(components, 'utf8')).toContain('font-size: 16px')
    expect(readFileSync(tokens, 'utf8')).toBe(tokensAntes)   // byte a byte
  })

  it('as DUAS entradas chegam carimbadas ao cliente, cada uma com a sua folha', () => {
    const { html } = projetoMesmoSeletor()
    const ctx = load(html)

    const s = stamp(ctx, '/* noop */')
    expect(s.rules.map(r => `${r.selector}|fonte=${r.fonte}|${r.values?.['font-size']}`))
      .toEqual(['.card|fonte=0|8px', '.card|fonte=1|12px'])
  })
})

/**
 * `ordem` era indistinguível do ÍNDICE do array em toda a suíte: a descoberta
 * empurra as fontes na ordem do documento e carimba `ordem: fontes.length`, de
 * modo que `fontes[i].ordem === i` sempre. Apagar os `sort` por `ordem` de
 * convention.ts, stamp.ts e policy.ts deixava a suíte inteira verde.
 *
 * Não há entrada pública que produza um array fora de ordem — `load()` sempre
 * devolve ordenado. O que existe é o CONTRATO: `ordem` é a posição na cascata,
 * e a posição no array não promete nada (é por isso que aquelas três funções
 * ordenam antes de decidir). Este teste exercita as duas permutações do MESMO
 * contexto real: com o array na ordem natural e com ele invertido, a resposta
 * tem que ser a mesma — a que `ordem` manda.
 */
describe('`ordem` decide a cascata — não a posição no array de fontes', () => {
  const permutacoes = (ctx: DocContext): Array<[string, DocContext]> => [
    ['array na ordem natural', ctx],
    ['array invertido', { ...ctx, fontes: [...ctx.fontes].reverse() }],
  ]

  it('findRule devolve a regra da folha de ordem MAIOR nas duas permutações', () => {
    const { html, components } = projetoMesmoSeletor()
    const ctx = load(html)

    for (const [rotulo, c] of permutacoes(ctx)) {
      const regra = findRule(c, '.card', null)!
      expect(fonteDaRegra(c, regra)!.arquivo, rotulo).toBe(components)
      expect(regra.nodes.map(n => n.toString()).join(''), rotulo).toContain('12px')
    }
  })

  it('stamp emite as regras em ordem CRESCENTE de `ordem` nas duas permutações', () => {
    const { html } = projetoMesmoSeletor()
    const ctx = load(html)

    for (const [rotulo, c] of permutacoes(ctx)) {
      expect(stamp(c, '/* noop */').rules.map(r => r.fonte), rotulo).toEqual([0, 1])
    }
  })

  it('a folha que recebe regra nova é a de ordem MAIOR nas duas permutações', () => {
    const { html, components } = projetoMesmoSeletor()
    const ctx = load(html)

    for (const [rotulo, c] of permutacoes(ctx)) {
      expect(folhaParaRegraNova(c)!.arquivo, rotulo).toBe(components)
    }
  })
})
