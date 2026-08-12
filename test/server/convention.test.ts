import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load, index } from '../../src/server/load.js'
import { detectConvention, findRule, findMedia, parseMediaQuery } from '../../src/server/convention.js'

const fixture = (n: string) => fileURLToPath(new URL(`../fixtures/${n}`, import.meta.url))

describe('convenção de breakpoint', () => {
  it('detecta desktop-first no fixture mínimo', () => {
    const info = detectConvention(load(fixture('minimo.html')))
    expect(info.convention).toBe('desktop-first')
    expect(info.max).toBe(2)
    expect(info.min).toBe(0)
    expect(info.bps.map(b => b.px)).toEqual([900, 600])
  })

  it('detecta desktop-first no arquivo real', () => {
    const info = detectConvention(load(fixture('landing.html')))
    expect(info.convention).toBe('desktop-first')
    expect(info.bps.some(b => b.px === 760 && b.kind === 'max')).toBe(true)
  })

  it('ignora @media não dimensional', () => {
    const info = detectConvention(load(fixture('landing.html')))
    // landing.html tem exatamente 2 @media: (max-width: 760px) e
    // (prefers-reduced-motion: reduce) — só o primeiro é dimensional.
    // `b.px` é sempre finito por construção (Number(regex) ou nunca entra
    // no array), então `every(Number.isFinite)` era tautológico e não
    // provava que o não-dimensional foi de fato excluído.
    expect(info.bps).toHaveLength(1)
    expect(info.bps.some(b => b.px === 760 && b.kind === 'max')).toBe(true)
  })

  it('parseMediaQuery lê min e max, e rejeita o resto', () => {
    expect(parseMediaQuery('(max-width: 760px)')).toEqual({ kind: 'max', px: 760 })
    expect(parseMediaQuery('(min-width: 48rem)')).toBeNull()   // só px por enquanto
    expect(parseMediaQuery('(prefers-reduced-motion: reduce)')).toBeNull()
  })

  it('parseMediaQuery exige fronteira depois do número — "900pxzzz" não é 900px válido (promovido)', () => {
    expect(parseMediaQuery('(max-width: 900pxzzz)')).toBeNull()
    expect(parseMediaQuery('(min-width: 600pxzzz)')).toBeNull()
    // com espaço antes do fechamento continua válido
    expect(parseMediaQuery('(max-width: 900px )')).toEqual({ kind: 'max', px: 900 })
  })
})

describe('localização de regras', () => {
  const ctx = load(fixture('minimo.html'))

  it('findRule acha regra do escopo raiz', () => {
    expect(findRule(ctx, '.titulo')?.selector).toBe('.titulo')
  })

  it('findRule distingue regra dentro de @media', () => {
    const raiz = findRule(ctx, '.titulo', null)
    const dentro = findRule(ctx, '.titulo', '(max-width: 900px)')
    expect(raiz).not.toBe(null)
    expect(dentro).not.toBe(null)
    expect(raiz).not.toBe(dentro)
    expect(dentro!.parent!.type).toBe('atrule')
  })

  it('findMedia acha o bloco pelo params', () => {
    expect(findMedia(ctx.fontes[0]!, '(max-width: 600px)')?.params).toBe('(max-width: 600px)')
    expect(findMedia(ctx.fontes[0]!, '(max-width: 999px)')).toBeNull()
  })
})

describe('findRule ignora regra dentro de @supports/@keyframes/@layer (I1)', () => {
  const html = `<!DOCTYPE html>
<html>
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

  it('acha a regra da RAIZ, não a de dentro do @supports/@layer', () => {
    const ctx = index(html)
    const achada = findRule(ctx, '.card')
    expect(achada).not.toBeNull()
    // a regra certa é a da raiz (font-size: 20px), não a de @supports (10px)
    // nem a de @layer (30px) — as duas são casamento de seletor, mas
    // não-editáveis por estarem dentro de outra at-rule
    const declFontSize = achada!.nodes.find(n => n.type === 'decl' && n.prop === 'font-size')
    expect(declFontSize && 'value' in declFontSize ? declFontSize.value : null).toBe('20px')
  })

  it('devolve null quando o seletor SÓ existe dentro de @supports/@keyframes/@layer', () => {
    const soDentro = `<!DOCTYPE html>
<html>
<head>
  <style>
    @supports (display: grid) { .only-supports { color: red; } }
    @keyframes girar { 0% { opacity: 0; } 100% { opacity: 1; } }
  </style>
</head>
<body></body>
</html>`
    const ctx = index(soDentro)
    expect(findRule(ctx, '.only-supports')).toBeNull()
    expect(findRule(ctx, '0%')).toBeNull()
  })
})

describe('leitura sobre N fontes (M5 parte 2)', () => {
  it('.card nas DUAS folhas — findRule devolve o da folha de ORDEM MAIOR (quem vence a cascata)', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>.card { padding: 8px; }</style>
  <style>.card { padding: 16px; }</style>
</head>
<body><div class="card">a</div></body>
</html>`
    const ctx = index(html)
    const achada = findRule(ctx, '.card')
    expect(achada).not.toBeNull()

    // é a declaração da SEGUNDA folha (16px), não a da primeira (8px) —
    // devolver a primeira era o defeito adiado desde o M1.
    const decl = achada!.nodes.find(n => n.type === 'decl' && n.prop === 'padding')
    expect(decl && 'value' in decl ? decl.value : null).toBe('16px')

    // confirma que a regra achada pertence mesmo à fonte de ordem 1, não à 0
    const fonteDaAchada = ctx.fontes.find(f => f.root === achada!.root())
    expect(fonteDaAchada?.ordem).toBe(1)
  })

  it('.card só na folha EXTERNA (a fonte inline não tem .card) — findRule acha lá', () => {
    const dir = mkdtempSync(join(tmpdir(), 'convention-'))
    try {
      const css = join(dir, 'components.css')
      const html = join(dir, 'index.html')
      writeFileSync(css, '.card { padding: 16px; }\n', 'utf8')
      writeFileSync(html, `<html><head>
<link rel="stylesheet" href="components.css">
<style>.titulo { font-size: 20px; }</style>
</head><body><div class="card"><h1 class="titulo">Oi</h1></div></body></html>
`, 'utf8')
      const ctx = load(html)

      const achada = findRule(ctx, '.card')
      expect(achada).not.toBeNull()
      const fonteDaAchada = ctx.fontes.find(f => f.root === achada!.root())
      expect(fonteDaAchada?.tipo).toBe('arquivo')
      // `realpathSync`: no macOS /tmp é symlink pra /private/tmp — a fonte
      // guarda o caminho REAL (é nele que a gravação faz `rename`), então a
      // comparação também precisa passar pelo real, não pelo caminho cru.
      expect(fonteDaAchada?.arquivo).toBe(realpathSync(css))

      // a fonte inline (.titulo) não tem `.card` — confirma que a busca não
      // parou cedo demais nem inventou uma correspondência que não existe
      expect(findRule(ctx, '.titulo')).not.toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('detectConvention soma os @media das DUAS folhas, não só da fonte de compatibilidade', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>@media (max-width: 900px) { .a { color: red; } }</style>
  <style>
    @media (max-width: 600px) { .b { color: blue; } }
    @media (max-width: 400px) { .c { color: green; } }
  </style>
</head>
<body></body>
</html>`
    const ctx = index(html)
    const info = detectConvention(ctx)

    // 3 @media no total, espalhados pelas DUAS folhas — se detectConvention
    // só olhasse a fonte de compatibilidade (a primeira <style>), veria 1
    // max-width, não 3, e a convenção do PROJETO ficaria errada.
    expect(info.max).toBe(3)
    expect(info.min).toBe(0)
    expect(info.convention).toBe('desktop-first')
    expect(info.bps).toHaveLength(3)
    expect(info.bps.map(b => b.px).sort((a, b) => a - b)).toEqual([400, 600, 900])
  })

  it('findMedia(fonte, params) busca só dentro da fonte informada — @media na folha 0 não aparece pela folha 1', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>@media (max-width: 900px) { .a { color: red; } }</style>
  <style>@media (max-width: 600px) { .b { color: blue; } }</style>
</head>
<body></body>
</html>`
    const ctx = index(html)
    const [fonte0, fonte1] = ctx.fontes

    expect(findMedia(fonte0!, '(max-width: 900px)')).not.toBeNull()
    expect(findMedia(fonte0!, '(max-width: 600px)')).toBeNull()   // está na OUTRA folha
    expect(findMedia(fonte1!, '(max-width: 600px)')).not.toBeNull()
    expect(findMedia(fonte1!, '(max-width: 900px)')).toBeNull()
  })

  /**
   * CRÍTICO (review): `Breakpoint.node` traz offsets relativos ao texto da
   * fonte de onde ele veio — quem usa um `Breakpoint` como âncora de
   * escrita (`ensureMedia` em apply.ts) precisa saber de qual fonte ele é,
   * senão soma a base do arquivo ERRADO ao offset e corrompe a marcação
   * (reproduzido pelo controlador: uma `}` nascendo dentro de um atributo
   * HTML). Este teste prova que `detectConvention` carimba cada
   * `Breakpoint` com a fonte CERTA, não só que os conta.
   */
  it('detectConvention com @media nas DUAS folhas — cada Breakpoint aponta para a fonte CERTA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'convention-bp-fonte-'))
    try {
      const css = join(dir, 'components.css')
      const html = join(dir, 'index.html')
      writeFileSync(css, '@media (max-width: 500px) { .card { padding: 8px; } }\n', 'utf8')
      writeFileSync(html, `<html><head>
<link rel="stylesheet" href="components.css">
<style>@media (max-width: 900px) { .titulo { font-size: 18px; } }</style>
</head><body><div class="card"><h1 class="titulo">Oi</h1></div></body></html>
`, 'utf8')
      const ctx = load(html)
      const info = detectConvention(ctx)

      const bp900 = info.bps.find(b => b.px === 900)
      const bp500 = info.bps.find(b => b.px === 500)
      expect(bp900).toBeDefined()
      expect(bp500).toBeDefined()

      const fonteInline = ctx.fontes.find(f => f.tipo === 'inline')!
      const fonteExterna = ctx.fontes.find(f => f.tipo === 'arquivo')!

      // comparação de IDENTIDADE — o mesmo objeto FonteCss de ctx.fontes,
      // não só um campo que bata por coincidência
      expect(bp900?.fonte).toBe(fonteInline)
      expect(bp500?.fonte).toBe(fonteExterna)
      expect(bp900?.fonte).not.toBe(bp500?.fonte)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * Important (review): duas fontes já estavam cobertas; falta o caso com
   * TRÊS, provando que a cascata não para na segunda por acidente de
   * implementação (ex.: um `if`/`else` binário disfarçado de loop).
   */
  it('TRÊS fontes com a MESMA regra — findRule devolve a da TERCEIRA (a que vence a cascata)', () => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <style>.card { padding: 8px; }</style>
  <style>.card { padding: 16px; }</style>
  <style>.card { padding: 24px; }</style>
</head>
<body><div class="card">a</div></body>
</html>`
    const ctx = index(html)
    expect(ctx.fontes).toHaveLength(3)

    const achada = findRule(ctx, '.card')
    expect(achada).not.toBeNull()
    const decl = achada!.nodes.find(n => n.type === 'decl' && n.prop === 'padding')
    expect(decl && 'value' in decl ? decl.value : null).toBe('24px')

    const fonteDaAchada = ctx.fontes.find(f => f.root === achada!.root())
    expect(fonteDaAchada?.ordem).toBe(2)
  })
})
