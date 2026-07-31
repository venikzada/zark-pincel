// Build de distribuição do ZARK Pincel.
//
// Produz um único `dist/cli.js` executável (ESM, Node 20+) contendo NOSSO
// código (CLI + servidor) e, embutido como texto, o bundle do overlay já
// pronto para o navegador.
//
// Duas decisões que valem explicação:
//
// 1. As dependências de runtime (parse5, postcss, magic-string, css-select,
//    ws, chokidar, parse5-htmlparser2-tree-adapter) ficam EXTERNAS. Elas são
//    `dependencies` do pacote — o npm instala, o Node resolve. Empacotá-las
//    dentro do nosso bundle só duplicaria código já instalado e nos obrigaria
//    a republicar a cada correção de segurança delas.
//
// 2. O overlay é empacotado AQUI, no build, e vai embutido como string no
//    `dist/cli.js`. Em desenvolvimento, `src/server/bundle.ts` roda o esbuild
//    em tempo de execução a partir de `src/client/` — o que num pacote
//    publicado não funcionaria (não enviamos `src/`) e exigiria carregar o
//    esbuild (uma devDependency, ~10 MB de binário) só para subir a barra.
//    A alternativa seria enviar `src/client/` no tarball e manter o esbuild
//    como dependência de runtime: pacote maior, arranque mais lento e uma
//    dependência pesada a mais na máquina da equipe. Por isso: embutido.
//
// O recorte do ponto (2) é feito por um plugin do esbuild que substitui o
// módulo `src/server/bundle.ts` por um equivalente que devolve o texto já
// pronto. Nenhum arquivo de código-fonte precisa saber que existe um build.

import { build, transform } from 'esbuild'
import { mkdirSync, writeFileSync, rmSync, chmodSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const raiz = dirname(dirname(fileURLToPath(import.meta.url)))
const dist = join(raiz, 'dist')
const temp = join(dist, '.build')

/** Dependências de runtime: declaradas em `dependencies`, resolvidas pelo Node. */
const externas = Object.keys(
  JSON.parse(readFileSync(join(raiz, 'package.json'), 'utf8')).dependencies ?? {},
)

rmSync(dist, { recursive: true, force: true })
mkdirSync(temp, { recursive: true })

// ── 1. overlay ────────────────────────────────────────────────────────────
// Reaproveita a MESMA `bundleOverlay` que o modo de desenvolvimento usa, em
// vez de repetir aqui as opções de empacotamento do overlay. Assim não existe
// o risco de o pacote publicado ser empacotado com opções diferentes das que
// os testes exercitam. O TypeScript é transpilado para um arquivo temporário
// DENTRO do repo para que o Node resolva `esbuild` pelo node_modules local.
const fonteBundle = readFileSync(join(raiz, 'src', 'server', 'bundle.ts'), 'utf8')
const { code } = await transform(fonteBundle, { loader: 'ts', format: 'esm' })
const atalhoBundle = join(temp, 'bundle.mjs')
writeFileSync(atalhoBundle, code)

const { bundleOverlay } = await import(pathToFileURL(atalhoBundle).href)
const overlay = await bundleOverlay(join(raiz, 'src', 'client', 'bootstrap.ts'))

// Também gravado como arquivo à parte: não é o que o CLI carrega (ele leva o
// texto embutido), mas serve de artefato inspecionável do que foi publicado.
writeFileSync(join(dist, 'overlay.js'), overlay)

/**
 * Troca `src/server/bundle.ts` (que chama o esbuild em runtime, lendo
 * `src/client/`) pelo texto do overlay já empacotado acima.
 */
const overlayEmbutido = {
  name: 'overlay-embutido',
  setup(construtor) {
    construtor.onResolve({ filter: /server\/bundle\.js$/ }, () => ({
      path: 'zk:overlay',
      namespace: 'zk-overlay',
    }))
    construtor.onLoad({ filter: /.*/, namespace: 'zk-overlay' }, () => ({
      contents:
        `const OVERLAY = ${JSON.stringify(overlay)}\n` +
        `export async function bundleOverlay() { return OVERLAY }\n`,
      loader: 'js',
    }))
  },
}

// ── 2. CLI + servidor ─────────────────────────────────────────────────────
const saida = join(dist, 'cli.js')
await build({
  entryPoints: [join(raiz, 'src', 'cli.ts')],
  outfile: saida,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  external: externas,
  plugins: [overlayEmbutido],
  // Sem `banner` com shebang aqui: o esbuild PRESERVA o shebang de `src/cli.ts`
  // no topo da saída, e um segundo `#!` (na linha 2) seria erro de sintaxe.
  logLevel: 'warning',
})

chmodSync(saida, 0o755)
rmSync(temp, { recursive: true, force: true })

const kb = (n) => `${(n / 1024).toFixed(1)} kB`
console.log(`✓ dist/overlay.js  ${kb(Buffer.byteLength(overlay))}`)
console.log(`✓ dist/cli.js      ${kb(readFileSync(saida).length)}  (executável)`)
