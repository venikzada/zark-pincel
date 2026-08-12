import { describe, it, expect } from 'vitest'
import postcss from 'postcss'
import { index } from '../../src/server/load.js'
import { Editor } from '../../src/server/apply.js'
import { decide, execute, type PatchRequest } from '../../src/server/policy.js'

/** Reparseia o resultado — falha em qualquer CSS quebrado. */
function reparse(html: string) {
  const ctx = index(html)
  expect(() => postcss.parse(ctx.fontes[0]!.css)).not.toThrow()
  return ctx
}

/** Landing com 4 `.section-title` — o mesmo cenário do briefing (usuário clica, aperta seta, vê o diálogo). */
const landing = () => `<!DOCTYPE html>
<html>
<head>
<style>
.section-title { font-size: clamp(1.9rem, 4vw, 3.1rem); }
</style>
</head>
<body>
<h2 class="section-title" id="problema">Um</h2>
<h2 class="section-title" id="diferencial">Dois</h2>
<h2 class="section-title" id="como-funciona">Três</h2>
<h2 class="section-title" id="modos">Quatro</h2>
</body>
</html>`

const req = (over: Partial<Extract<PatchRequest, { kind: 'style' }>>): PatchRequest => ({
  kind: 'style', selector: '.section-title', prop: 'font-size', value: '4rem',
  media: null, targetSelector: '.section-title', zkId: 0, ...over,
})

describe('decide/execute — "só este" (nível 5, escopo only-this)', () => {
  it('grava só no elemento zkId: cria a classe modificadora + a regra, e os OUTROS 3 ficam byte a byte intactos', () => {
    const ctx = index(landing())
    const ed = new Editor(ctx)
    const r = req({ zkId: 0 })
    const d = decide(ctx, r, 'only-this')

    expect(d.level).toBe(5)
    expect(d.kind).toBe('only-this')
    expect(d.targets).toBe(1)

    execute(ed, ctx, r, d)
    const out = ed.toString()

    expect(out).toContain('class="section-title section-title--zk0" id="problema"')
    expect(out).toContain('.section-title--zk0 { font-size: 4rem; }')

    // os outros 3 elementos ficam BYTE A BYTE intactos
    expect(out).toContain('<h2 class="section-title" id="diferencial">Dois</h2>')
    expect(out).toContain('<h2 class="section-title" id="como-funciona">Três</h2>')
    expect(out).toContain('<h2 class="section-title" id="modos">Quatro</h2>')

    // a regra original continua intacta — "só este" nunca reescreve a regra que os outros usam
    expect(out).toContain('.section-title { font-size: clamp(1.9rem, 4vw, 3.1rem); }')

    reparse(out)
  })

  it('a regra modificadora nova vem DEPOIS da regra original no arquivo (é o que garante que ela vence a cascata)', () => {
    const ctx = index(landing())
    const ed = new Editor(ctx)
    const r = req({ zkId: 2 })
    execute(ed, ctx, r, decide(ctx, r, 'only-this'))
    const out = ed.toString()

    const iOriginal = out.indexOf('.section-title {')
    const iModificadora = out.indexOf('.section-title--zk2')
    expect(iOriginal).toBeGreaterThanOrEqual(0)
    expect(iModificadora).toBeGreaterThan(iOriginal)
  })

  // caso plural (8 dos defeitos deste projeto vieram de testes que só
  // cobriam o mais simples): "só este" no SEGUNDO elemento afeta só o
  // segundo — não o primeiro, nem os outros dois.
  it('caso plural: "só este" no SEGUNDO elemento afeta só o segundo, não o primeiro', () => {
    const ctx = index(landing())
    const ed = new Editor(ctx)
    const r = req({ zkId: 1 })
    execute(ed, ctx, r, decide(ctx, r, 'only-this'))
    const out = ed.toString()

    expect(out).toContain('<h2 class="section-title" id="problema">Um</h2>')   // primeiro intacto
    expect(out).toContain('class="section-title section-title--zk1" id="diferencial"')
    expect(out).toContain('.section-title--zk1 { font-size: 4rem; }')
    expect(out).not.toContain('section-title--zk0')

    reparse(out)
  })

  it('reutiliza a classe modificadora já existente em vez de criar uma segunda (editar duas vezes o mesmo elemento)', () => {
    // simula a SEGUNDA edição "só este" no MESMO elemento: a classe e a
    // regra da primeira edição já estão no arquivo.
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
.section-title { font-size: clamp(1.9rem, 4vw, 3.1rem); }
.section-title--zk0 { font-size: 4rem; }
</style>
</head>
<body>
<h2 class="section-title section-title--zk0" id="problema">Um</h2>
<h2 class="section-title" id="diferencial">Dois</h2>
</body>
</html>`
    const ctx = index(html)
    const ed = new Editor(ctx)
    const r: PatchRequest = {
      kind: 'style', selector: '.section-title.section-title--zk0', prop: 'color', value: 'red',
      media: null, targetSelector: '.section-title.section-title--zk0', zkId: 0,
    }
    const d = decide(ctx, r, 'only-this')
    execute(ed, ctx, r, d)
    const out = ed.toString()

    // só UMA ocorrência da classe no elemento — não apareceu uma segunda
    const ocorrenciasDaClasseNoElemento = (out.match(/section-title--zk0/g) ?? []).length
    // uma no seletor CSS original + uma no atributo class do elemento + uma
    // na regra modificadora reaproveitada (que ganhou a nova declaração) —
    // NUNCA uma classe extra tipo --zk1 no mesmo elemento
    expect(out).not.toContain('section-title--zk1')
    expect(ocorrenciasDaClasseNoElemento).toBeGreaterThan(0)

    // a regra modificadora reaproveitada ganhou a declaração nova, mantendo a antiga
    const bloco = out.slice(out.indexOf('.section-title--zk0 {'))
    expect(bloco).toContain('font-size: 4rem')
    expect(bloco).toContain('color: red')

    // o atributo class do elemento continua com UMA classe modificadora só
    expect(out).toContain('class="section-title section-title--zk0"')

    reparse(out)
  })

  it('reparseia limpo depois da gravação', () => {
    const ctx = index(landing())
    const ed = new Editor(ctx)
    const r = req({ zkId: 3 })
    execute(ed, ctx, r, decide(ctx, r, 'only-this'))
    reparse(ed.toString())
  })
})
