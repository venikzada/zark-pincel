import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { writeAllAtomic, ShaConflictError } from '../../src/server/write.js'
import type { Rule } from 'postcss'

let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })

/** Projeto com uma folha externa e um <style>, ambos declarando `.card`. */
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

    expect(() => writeAllAtomic([
      { arquivo: css, conteudo: '.card { padding: 16px; }\n', shaEsperado: ctx.fontes[0]!.sha, ehHtml: false },
      { arquivo: html, conteudo: ctx.html.replace('.titulo {', '.titulo {{{'), shaEsperado: ctx.fontes[1]!.sha, ehHtml: true },
    ])).toThrow()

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
