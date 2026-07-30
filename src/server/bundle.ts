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
    // Minificação completa (whitespace + sintaxe + identificadores). O
    // código fonte comentado em PT-BR (padrão do repo) infla bastante o
    // bundle sem isso. `minifyIdentifiers` renomeia toda função/variável
    // LOCAL (inclusive `montarOverlay`/`resolveGoverning`) — bundle.test.ts
    // não prova mais o empacotamento pelo nome literal, e sim rodando o
    // bundle de verdade num happy-dom e conferindo que ele monta/seleciona/
    // ajusta um elemento (prova por consequência, imune a renomeação).
    // Nomes de PROPRIEDADE (`__ZK_RULES`, `data-zk-id` como string, etc.)
    // não são afetados por `minifyIdentifiers` — só renomeia bindings.
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: true,
  })

  const arquivo = resultado.outputFiles[0]
  if (!arquivo) {
    throw new Error('esbuild não gerou nenhum arquivo de saída para o overlay.')
  }
  return arquivo.text
}
