import { describe, it, expect } from 'vitest'
import postcss from 'postcss'
import { fileURLToPath } from 'node:url'
import { load } from '../../src/server/load.js'
import { textOf, indentOf, isOneLine, declValueRange, needsSemicolon } from '../../src/server/css-offsets.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('semântica de offset do postcss (teste de caracterização)', () => {
  const css = `.a {\n  color: red;\n  font-size: 12px;\n}\n.b { margin: 0; padding: 1px }\n`
  const root = postcss.parse(css)

  it('end.offset é EXCLUSIVO — slice(start, end) devolve o nó exato', () => {
    const decl = (root.first as postcss.Rule).first!
    expect(css.slice(decl.source!.start!.offset, decl.source!.end!.offset)).toBe('color: red;')
  })

  it('a regra inteira também sai exata', () => {
    expect(css.slice((root.first as postcss.Rule).source!.start!.offset, (root.first as postcss.Rule).source!.end!.offset))
      .toBe('.a {\n  color: red;\n  font-size: 12px;\n}')
  })

  it('a última declaração pode vir sem ponto e vírgula', () => {
    const b = root.nodes[1] as never as { nodes: postcss.Declaration[] }
    const last = b.nodes.at(-1)!
    expect(css.slice(last.source!.start!.offset, last.source!.end!.offset)).toBe('padding: 1px')
  })
})

describe('helpers de offset', () => {
  const ctx = load(fixture('minimo.html'))
  // `minimo.html` só tem um <style> — a fonte inline única é a fonte de
  // compatibilidade, mas os helpers agora operam sobre `FonteCss`, não sobre
  // `DocContext`: é assim que uma regra de uma folha EXTERNA também seria
  // localizada corretamente (task de escrita em N arquivos).
  const fonte = ctx.fontes[0]!
  const rule = (sel: string) => {
    let found: postcss.Rule | null = null
    fonte.root.walkRules(r => { if (!found && r.selector === sel) found = r })
    if (!found) throw new Error(`regra ${sel} não encontrada`)
    return found as postcss.Rule
  }

  it('isOneLine distingue regra de uma linha de multilinha', () => {
    expect(isOneLine(fonte, rule('.chip'))).toBe(true)
    expect(isOneLine(fonte, rule('.titulo'))).toBe(false)
  })

  it('indentOf devolve a indentação do vizinho', () => {
    const decl = rule('.titulo').nodes[1] as postcss.Declaration
    expect(indentOf(decl)).toBe('      ')
  })

  it('declValueRange aponta exatamente para o valor, em offset absoluto do arquivo da fonte', () => {
    const decl = rule('.titulo').nodes.find(
      n => n.type === 'decl' && n.prop === 'font-size',
    ) as postcss.Declaration
    const [s, e] = declValueRange(fonte, decl)
    expect(fonte.textoDoArquivo.slice(s, e)).toBe('clamp(2rem, 5vw, 4rem)')
  })

  it('needsSemicolon detecta a última declaração sem ;', () => {
    const chip = rule('.chip')
    const last = chip.nodes.at(-1) as postcss.Declaration
    expect(needsSemicolon(fonte, last)).toBe(true)

    const titulo = rule('.titulo')
    expect(needsSemicolon(fonte, titulo.nodes.at(-1) as postcss.Declaration)).toBe(false)
  })

  it('textOf devolve o texto exato do nó', () => {
    expect(textOf(fonte, rule('.chip'))).toBe('.chip { display: inline-block; padding: 4px 8px }')
  })
})
