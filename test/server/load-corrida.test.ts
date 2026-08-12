import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A corrida que este arquivo exercita é a do caso de uso DECLARADO da
 * ferramenta: um agente de IA reescrevendo os arquivos do projeto enquanto o
 * editor está aberto. A folha existe quando `descobrirFontes` a encontra (o
 * `existsSync`/`realpathSync`/`statSync` passam) e SOME antes de
 * `construirFontes` chegar a lê-la.
 *
 * Não dá para provocar essa janela de fora — ela vive dentro de uma única
 * chamada de `load()`. Então o `node:fs` é envolvido só para APAGAR DE
 * VERDADE o arquivo no instante exato entre as duas fases: quem lança o
 * ENOENT é o `readFileSync` real, sobre um arquivo que realmente não existe
 * mais. Nada do comportamento de `load()`/`descobrirFontes` é simulado.
 *
 * Fica em arquivo PRÓPRIO porque `vi.mock` vale para o módulo inteiro: o
 * resto da suíte de `load` não pode herdar este `node:fs`.
 */
const alvo = vi.hoisted(() => ({ naLeitura: '', noStat: '' }))

vi.mock('node:fs', async () => {
  const real = await vi.importActual<typeof import('node:fs')>('node:fs')
  const lerDeVerdade = real.readFileSync
  const realpathDeVerdade = real.realpathSync
  return {
    ...real,
    default: real,
    readFileSync: (
      caminho: Parameters<typeof lerDeVerdade>[0],
      opcoes?: Parameters<typeof lerDeVerdade>[1],
    ) => {
      if (alvo.naLeitura !== '' && caminho === alvo.naLeitura) {
        // O sumiço acontece AQUI: descoberta já passou, leitura ainda não.
        real.unlinkSync(alvo.naLeitura)
        alvo.naLeitura = ''
      }
      return lerDeVerdade(caminho, opcoes)
    },
    // Janela AINDA MAIS estreita, dentro da própria descoberta: o
    // `existsSync` e o `realpathSync` já passaram e o `statSync` ainda não.
    realpathSync: (
      caminho: Parameters<typeof realpathDeVerdade>[0],
      opcoes?: Parameters<typeof realpathDeVerdade>[1],
    ) => {
      const resolvido = realpathDeVerdade(caminho, opcoes)
      if (alvo.noStat !== '' && caminho === alvo.noStat) {
        real.unlinkSync(alvo.noStat)
        alvo.noStat = ''
      }
      return resolvido
    },
  }
})

// `vi.mock` é içado acima dos imports, então `load` já enxerga o `node:fs` acima.
import { load } from '../../src/server/load.js'

describe('folha que some ENTRE a descoberta e a leitura', () => {
  it('o documento abre, e a folha que sumiu vira ignorada com motivo ilegivel', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-corrida-'))
    try {
      const css = join(dir, 'some.css')
      writeFileSync(css, '.b { color: blue }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="some.css">
<style>.a { color: red }</style>
</head><body></body></html>`, 'utf8')

      // o caminho REAL (a pasta temporária pode estar atrás de symlink, como
      // /tmp -> /private/tmp no macOS) é o que `construirFontes` vai abrir
      alvo.naLeitura = realpathSync(css)

      const ctx = load(arquivoHtml)

      // sumiu de verdade — a corrida aconteceu
      expect(existsSync(css)).toBe(false)
      expect(ctx.fontes).toHaveLength(1)
      expect(ctx.fontes[0]?.tipo).toBe('inline')
      expect(ctx.fontes[0]!.css).toBe('.a { color: red }')
      expect(ctx.ignoradas).toEqual([{ href: 'some.css', motivo: 'ilegivel' }])
    } finally {
      alvo.naLeitura = ''
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('folha que some DENTRO da descoberta, entre o realpath e o stat: o documento abre e ela vira inexistente', () => {
    const dir = mkdtempSync(join(tmpdir(), 'load-corrida-stat-'))
    try {
      const css = join(dir, 'some.css')
      writeFileSync(css, '.b { color: blue }', 'utf8')
      const arquivoHtml = join(dir, 'index.html')
      writeFileSync(arquivoHtml, `<html><head>
<link rel="stylesheet" href="some.css">
<style>.a { color: red }</style>
</head><body></body></html>`, 'utf8')

      // `descobrirFontes` resolve o href contra a pasta do HTML SEM realpath —
      // é esse caminho que chega no `realpathSync` dela.
      alvo.noStat = css

      const ctx = load(arquivoHtml)

      expect(existsSync(css)).toBe(false)
      expect(ctx.fontes).toHaveLength(1)
      expect(ctx.fontes[0]!.css).toBe('.a { color: red }')
      expect(ctx.ignoradas).toEqual([{ href: 'some.css', motivo: 'inexistente' }])
    } finally {
      alvo.noStat = ''
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
