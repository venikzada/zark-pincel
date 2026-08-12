import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

/**
 * A corrida que este arquivo caracteriza é a que sobra DEPOIS da passada 1
 * de `writeAllAtomic`: a passada 1 confere o sha de TODOS os arquivos antes
 * de qualquer gravação, mas entre essa conferência e o `rename` de um
 * arquivo específico (passada 3) ainda existe uma janela — de milissegundos,
 * não da chamada inteira. O caso de uso DECLARADO da ferramenta é justamente
 * um agente de IA escrevendo na mesma pasta enquanto o editor está aberto:
 * exatamente o que cabe nessa janela.
 *
 * Não dá para provocar essa janela de fora: ela vive dentro de uma única
 * chamada SÍNCRONA a `writeAllAtomic`, sem nenhum ponto de suspensão. Por
 * isso `node:fs` é envolvido — mas só para decidir o INSTANTE em que o
 * "outro processo" escreve, não para simular o resultado dessa escrita: o
 * `writeFileSync` que muda o segundo arquivo é uma chamada REAL de
 * `node:fs`, disparada como efeito colateral do `writeFileSync` real que
 * `writeAllAtomic` já fazia (o do arquivo TEMPORÁRIO do primeiro item). Tudo
 * o que acontece depois disso — a reconferência de sha do segundo arquivo, o
 * `ShaConflictError` que ela lança, a lista de `arquivosGravados` que carrega
 * — é o código de produção de `write.ts` rodando sem alteração nenhuma. O
 * único código simulado é o GATILHO (o "quando"); o efeito e a reação são
 * comportamento real.
 *
 * Fica em arquivo PRÓPRIO porque `vi.mock` vale para o módulo inteiro: o
 * resto da suíte de `write` não pode herdar este `node:fs`.
 */
const alvo = vi.hoisted(() => ({ gatilho: '', arquivoMutado: '', conteudoDoOutroProcesso: '' }))

vi.mock('node:fs', async () => {
  const real = await vi.importActual<typeof import('node:fs')>('node:fs')
  const escreverDeVerdade = real.writeFileSync
  return {
    ...real,
    default: real,
    writeFileSync: (
      caminho: Parameters<typeof escreverDeVerdade>[0],
      dados: Parameters<typeof escreverDeVerdade>[1],
      opcoes?: Parameters<typeof escreverDeVerdade>[2],
    ) => {
      // Gancho mais estreito possível: dispara só quando `writeAllAtomic`
      // escreve o TEMPORÁRIO do PRIMEIRO arquivo do lote (`alvo.gatilho`,
      // nome sempre `${arquivo}.zk-tmp-...`) — o instante exato em que, na
      // vida real, um outro processo poderia estar escrevendo o SEGUNDO
      // arquivo (`alvo.arquivoMutado`, um caminho DIFERENTE do gatilho).
      if (alvo.gatilho !== '' && typeof caminho === 'string' && caminho.startsWith(`${alvo.gatilho}.zk-tmp-`)) {
        real.writeFileSync(alvo.arquivoMutado, alvo.conteudoDoOutroProcesso, 'utf8')
        alvo.gatilho = '' // só uma vez
      }
      return escreverDeVerdade(caminho, dados, opcoes)
    },
  }
})

// `vi.mock` é içado acima dos imports, então `writeAllAtomic` já enxerga o `node:fs` acima.
import { writeAllAtomic, ShaConflictError } from '../../src/server/write.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

describe('writeAllAtomic — quando a passada 3 (não a passada 1) falha no meio', () => {
  it('o primeiro arquivo é gravado de verdade antes de o segundo perder a corrida — e o erro carrega quem já foi gravado', () => {
    const dir = mkdtempSync(join(tmpdir(), 'write-corrida-'))
    try {
      const primeiro = join(dir, 'a.css')
      const segundo = join(dir, 'b.css')
      const conteudoOriginalPrimeiro = '.a { color: red; }\n'
      const conteudoOriginalSegundo = '.b { color: blue; }\n'
      writeFileSync(primeiro, conteudoOriginalPrimeiro, 'utf8')
      writeFileSync(segundo, conteudoOriginalSegundo, 'utf8')

      // "Outro processo" muda `segundo` no instante em que `writeAllAtomic`
      // grava o temporário de `primeiro` — ou seja, DEPOIS da passada 1 (que
      // já validou o sha de `segundo` contra o conteúdo original) e ANTES da
      // reconferência que a passada 3 faz para `segundo`.
      alvo.gatilho = primeiro
      alvo.arquivoMutado = segundo
      alvo.conteudoDoOutroProcesso = '.b { color: mudou-por-fora; }\n'

      let erro: unknown
      try {
        writeAllAtomic([
          { arquivo: primeiro, conteudo: '.a { color: green; }\n', shaEsperado: sha(conteudoOriginalPrimeiro), ehHtml: false },
          { arquivo: segundo, conteudo: '.b { color: green; }\n', shaEsperado: sha(conteudoOriginalSegundo), ehHtml: false },
        ])
      } catch (e) {
        erro = e
      }

      // O comportamento REAL, sem enfeite: `primeiro` FOI gravado — a
      // "atomicidade" de writeAllAtomic é sobre o CONJUNTO confirmado na
      // passada 1, não sobre proteção contra uma escrita externa depois
      // dela. Este teste registra isso, não finge que não acontece.
      expect(readFileSync(primeiro, 'utf8')).toBe('.a { color: green; }\n')
      // `segundo` ficou exatamente como o "outro processo" deixou —
      // writeAllAtomic recusou e não tocou nele.
      expect(readFileSync(segundo, 'utf8')).toBe('.b { color: mudou-por-fora; }\n')

      expect(erro).toBeInstanceOf(ShaConflictError)
      expect((erro as ShaConflictError).arquivosGravados).toEqual([primeiro])
      expect((erro as Error).message).toContain(primeiro)
    } finally {
      alvo.gatilho = ''
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
