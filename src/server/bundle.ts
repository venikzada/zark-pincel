import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ENTRADA_PADRAO = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'bootstrap.ts')

/**
 * Empacota o bootstrap do overlay (TypeScript, com imports relativos para
 * overlay.ts/cascade.ts) num único módulo ES pronto para rodar no navegador.
 * bootstrap.ts é o ENTRYPOINT real: é ele quem cria o host/shadow root, abre
 * o WebSocket e chama montarOverlay — overlay.ts sozinho só define funções,
 * nunca se monta. O navegador não executa TypeScript nem resolve import de
 * módulo local sozinho — o esbuild resolve e embute tudo num arquivo só, com
 * os tipos já apagados (checagem de tipo continua sendo papel do `tsc`, que
 * roda separado).
 */
export async function bundleOverlay(entry?: string): Promise<string> {
  const resultado = await build({
    entryPoints: [entry ?? ENTRADA_PADRAO],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    platform: 'browser',
    write: false,
    // Whitespace/sintaxe fora do bundle que vai pro navegador — não
    // identificadores: `minifyIdentifiers` fica de fora de propósito, pra
    // `montarOverlay`/`resolveGoverning` continuarem legíveis no bundle
    // (bundle.test.ts confere a presença literal desses nomes). O código
    // fonte comentado em PT-BR (parte do padrão do repo) infla bastante o
    // bundle sem isso — a barra de ferramentas do M2 cresceu o suficiente
    // pra estourar os 40 KiB sem esta economia.
    minifyWhitespace: true,
    minifySyntax: true,
  })

  const arquivo = resultado.outputFiles[0]
  if (!arquivo) {
    throw new Error('esbuild não gerou nenhum arquivo de saída para o overlay.')
  }
  return arquivo.text
}
