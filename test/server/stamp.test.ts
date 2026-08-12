import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load, index } from '../../src/server/load.js'
import { stamp } from '../../src/server/stamp.js'

const path = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('stamp', () => {
  /**
   * A faixa de estado da barra mostra QUAL arquivo está em edição desde o
   * primeiro instante, antes de qualquer edição — e ela só sabe disso porque
   * o documento servido carrega o nome. Só o basename: o caminho da máquina
   * do usuário não tem por que ir parar no HTML servido.
   */
  it('injeta __ZK_ARQUIVO com o nome do arquivo em edição', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */', 'index.html')

    expect(s.html).toContain('window.__ZK_ARQUIVO = "index.html";')
    expect(readFileSync(path('minimo.html'), 'utf8')).not.toContain('__ZK_ARQUIVO')   // nada disso toca o disco
  })

  it('injeta __ZK_IGNORADAS com a contagem POR MOTIVO das folhas que não dá pra enxergar', () => {
    const ctx = load(path('externo/index.html'))
    const s = stamp(ctx, '/* overlay */', 'index.html')

    // uma remota (o Google Fonts do fixture) e nenhuma de outro motivo
    expect(s.ignoradas).toEqual({ remota: 1 })
    expect(s.html).toContain('window.__ZK_IGNORADAS = {"remota":1};')
  })

  it('e se forem VÁRIAS invisíveis, de motivos diferentes? cada motivo vira sua própria contagem', () => {
    const html = [
      '<html><head>',
      '<link rel="stylesheet" href="https://cdn.exemplo/a.css">',
      '<link rel="stylesheet" href="https://cdn.exemplo/b.css">',
      '<link rel="stylesheet" href="sumiu.css">',
      '<style>.a { color: red }</style>',
      '</head><body></body></html>',
    ].join('\n')
    const dir = mkdtempSync(join(tmpdir(), 'stamp-ignoradas-'))
    try {
      const arquivo = join(dir, 'index.html')
      writeFileSync(arquivo, html, 'utf8')
      const s = stamp(load(arquivo), '/* overlay */', 'index.html')

      expect(s.ignoradas).toEqual({ remota: 2, inexistente: 1 })
      expect(s.html).toContain('"remota":2')
      expect(s.html).toContain('"inexistente":1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('documento sem nenhuma folha invisível: a contagem é um objeto VAZIO, nunca ausente', () => {
    const s = stamp(load(path('minimo.html')), '/* overlay */', 'index.html')

    expect(s.ignoradas).toEqual({})
    expect(s.html).toContain('window.__ZK_IGNORADAS = {};')
  })

  it('escapa "<" no nome do arquivo — um nome hostil não fecha a tag <script> mais cedo', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */', '</script><b>x.html')

    expect(s.html).not.toContain('__ZK_ARQUIVO = "</script>')
    expect(s.html).toContain('\\u003c/script>')
  })

  it('carimba data-zk-id em todo elemento do body', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    expect(s.html).toContain('data-zk-id="')
    expect(s.count).toBeGreaterThanOrEqual(5)   // h1 + 2 span + 2 div
    // ids são únicos e sequenciais
    const ids = [...s.html.matchAll(/data-zk-id="(\d+)"/g)].map(m => Number(m[1]))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('exporta as regras com seletor, media e propriedades', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    const titulo = s.rules.find(r => r.selector === '.titulo' && r.media === null)
    expect(titulo?.props).toContain('font-size')

    const noMedia = s.rules.find(r => r.selector === '.titulo' && r.media === '(max-width: 900px)')
    expect(noMedia?.props).toContain('letter-spacing')
  })

  it('exporta o valor CRU declarado por propriedade — não só o nome (base pro passo de ajuste escalar a notação)', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, '/* overlay */')

    const titulo = s.rules.find(r => r.selector === '.titulo' && r.media === null)
    // minimo.html: `.titulo { font-size: clamp(2rem, 5vw, 4rem); color: var(--lava); }`
    expect(titulo?.values?.['font-size']).toBe('clamp(2rem, 5vw, 4rem)')
    expect(titulo?.values?.['color']).toBe('var(--lava)')
  })

  it('e se a mesma propriedade for declarada mais de uma vez na regra? o valor exportado é o da ÚLTIMA (quem vence a cascata)', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>
    .titulo { font-size: 2rem; font-size: clamp(2rem, 5vw, 4rem); }
  </style>
</head>
<body>
  <div class="titulo">a</div>
</body>
</html>`
    const ctx = index(html)
    const s = stamp(ctx, '/* overlay */')
    const titulo = s.rules.find(r => r.selector === '.titulo')
    expect(titulo?.values?.['font-size']).toBe('clamp(2rem, 5vw, 4rem)')
  })

  it('injeta __ZK_RULES e o script do overlay', () => {
    const ctx = load(path('minimo.html'))
    const s = stamp(ctx, 'console.log("overlay aqui")')
    expect(s.html).toContain('window.__ZK_RULES')
    expect(s.html).toContain('window.__ZK_SHA')
    expect(s.html).toContain('console.log("overlay aqui")')
  })

  it('O CARIMBO NUNCA VAI AO DISCO — o arquivo original fica intacto', () => {
    const antes = readFileSync(path('minimo.html'), 'utf8')
    const ctx = load(path('minimo.html'))
    stamp(ctx, '/* overlay */')
    expect(readFileSync(path('minimo.html'), 'utf8')).toBe(antes)
    expect(antes).not.toContain('data-zk-id')
    expect(ctx.html).not.toContain('data-zk-id')
  })

  it('funciona no arquivo real', () => {
    const ctx = load(path('landing.html'))
    const s = stamp(ctx, '/* overlay */')
    expect(s.count).toBeGreaterThan(50)
    expect(s.rules.some(r => r.selector === '.hero h1')).toBe(true)
  })

  it('regra dentro de @supports/@keyframes/@layer NÃO aparece em __ZK_RULES (I1)', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>
    @supports (display: grid) {
      .card { font-size: 10px; }
    }
    @keyframes girar {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @layer base {
      .card { font-size: 30px; }
    }
    .card { font-size: 20px; }
  </style>
</head>
<body>
  <div class="card">a</div>
</body>
</html>`
    const ctx = index(html)
    const s = stamp(ctx, '/* overlay */')

    // só a regra da RAIZ aparece — a de @supports e a de @layer, mesmo
    // seletor, ficam de fora por completo
    const doCard = s.rules.filter(r => r.selector === '.card')
    expect(doCard).toHaveLength(1)
    expect(doCard[0]?.media).toBeNull()

    // seletores de porcentagem do @keyframes não são seletor CSS nenhum —
    // não podem vazar como se fossem regra da raiz
    expect(s.rules.some(r => r.selector === '0%')).toBe(false)
    expect(s.rules.some(r => r.selector === '100%')).toBe(false)
  })

  it('escapa </script no payload de __ZK_RULES para não fechar a tag mais cedo', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>
    [data-x="</script>"] { color: red; }
  </style>
</head>
<body>
  <div class="card">a</div>
</body>
</html>
`
    const ctx = index(html)
    const s = stamp(ctx, '/* overlay */')

    // isola o JSON injetado em window.__ZK_RULES (não o <style> original,
    // que legitimamente contém a sequência crua — ali ela não fecha nada)
    const inicio = s.html.indexOf('window.__ZK_RULES = ')
    const fim = s.html.indexOf(';\nwindow.__ZK_SHA', inicio)
    const trechoInjetado = s.html.slice(inicio, fim)

    // dentro do payload injetado, a sequência que fecharia a tag <script>
    // mais cedo não pode aparecer crua
    expect(trechoInjetado).not.toContain('</script')
    // o escape canônico precisa estar presente
    expect(trechoInjetado).toContain('\\u003c/script>')

    // o dado precisa sobreviver à viagem: reparseia a STRING INJETADA (o que o
    // navegador de fato consome), não `s.rules` — que é o array em memória de
    // ANTES do escape e não detectaria corrupção introduzida no escape.
    const m = /window\.__ZK_RULES = (.+);/.exec(s.html)
    expect(m, 'não achei a atribuição de __ZK_RULES no html servido').not.toBeNull()
    const regrasDoNavegador = JSON.parse(m![1]!) as { selector: string }[]
    expect(regrasDoNavegador.some(r => r.selector === '[data-x="</script>"]')).toBe(true)
  })

  describe('leitura sobre N fontes (M5 parte 2)', () => {
    it('__ZK_RULES traz as regras das DUAS folhas, e as da folha 1 vêm DEPOIS das da folha 0', () => {
      const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>.a { color: red; }</style>
  <style>.b { color: blue; }</style>
</head>
<body>
  <div class="a">x</div>
  <div class="b">y</div>
</body>
</html>`
      const ctx = index(html)
      const s = stamp(ctx, '/* overlay */')

      const ra = s.rules.find(r => r.selector === '.a')
      const rb = s.rules.find(r => r.selector === '.b')
      expect(ra).toBeDefined()
      expect(rb).toBeDefined()
      // carimba com o número da ORDEM da fonte de origem
      expect(ra?.fonte).toBe(0)
      expect(rb?.fonte).toBe(1)
      // e a posição no array também respeita a ordem das fontes: .a (folha 0)
      // aparece ANTES de .b (folha 1)
      expect(s.rules.indexOf(ra!)).toBeLessThan(s.rules.indexOf(rb!))
    })

    /**
     * Important (review): duas fontes já estavam cobertas; falta o caso com
     * TRÊS, provando que a ordem 0, 1, 2 se mantém e não é um acidente de
     * implementação binária.
     */
    it('TRÊS fontes — __ZK_RULES mantém a ordem 0, 1, 2', () => {
      const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>.a { color: red; }</style>
  <style>.b { color: blue; }</style>
  <style>.c { color: green; }</style>
</head>
<body>
  <div class="a">x</div>
  <div class="b">y</div>
  <div class="c">z</div>
</body>
</html>`
      const ctx = index(html)
      expect(ctx.fontes).toHaveLength(3)
      const s = stamp(ctx, '/* overlay */')

      const ra = s.rules.find(r => r.selector === '.a')
      const rb = s.rules.find(r => r.selector === '.b')
      const rc = s.rules.find(r => r.selector === '.c')
      expect(ra?.fonte).toBe(0)
      expect(rb?.fonte).toBe(1)
      expect(rc?.fonte).toBe(2)
      expect(s.rules.indexOf(ra!)).toBeLessThan(s.rules.indexOf(rb!))
      expect(s.rules.indexOf(rb!)).toBeLessThan(s.rules.indexOf(rc!))
    })

    it('regressão: documento de uma fonte só produz __ZK_RULES idêntico ao de antes — comparado com um literal', () => {
      const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>
    .titulo { font-size: 2rem; }
    .chip { color: red; }
  </style>
</head>
<body>
  <div class="titulo">a</div>
  <span class="chip">b</span>
</body>
</html>`
      const ctx = index(html)
      const s = stamp(ctx, '/* overlay */')

      expect(s.rules).toEqual([
        { selector: '.titulo', media: null, props: ['font-size'], values: { 'font-size': '2rem' }, fonte: 0 },
        { selector: '.chip', media: null, props: ['color'], values: { color: 'red' }, fonte: 0 },
      ])
    })
  })
})
