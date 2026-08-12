import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const git = (dir: string, args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/**
 * true quando `dir` está DENTRO de uma árvore de trabalho git — não
 * confunde com "existe uma pasta .git ALI DENTRO". Layout comuníssimo: repo
 * em `~/projeto/.git`, arquivo em `~/projeto/site/index.html`. A checagem
 * antiga (`existsSync(dir + '/.git')`) não via o repo dali, oferecia
 * `git init` DENTRO da subpasta e criava um repositório aninhado — a rede
 * de segurança no lugar errado (I5).
 */
export function isRepo(dir: string): boolean {
  try {
    return git(dir, ['rev-parse', '--is-inside-work-tree']).trim() === 'true'
  } catch {
    return false
  }
}

/** Raiz da árvore de trabalho (topo do repo) que contém `dir`, ou null se não houver. */
function repoRoot(dir: string): string | null {
  try {
    return git(dir, ['rev-parse', '--show-toplevel']).trim()
  } catch {
    return null
  }
}

/**
 * SHA do HEAD do repo que contém `dir` — a MARCA D'ÁGUA de onde a sessão do
 * pincel começou. `null` quando não há repo ou quando o repo ainda não tem
 * nenhum commit (repo recém-criado, `HEAD` não resolve).
 */
export function headSha(dir: string): string | null {
  try {
    return git(dir, ['rev-parse', 'HEAD']).trim()
  } catch {
    return null
  }
}

/**
 * Diff dos ARQUIVOS desde `base` (o commit em que a sessão começou) até o
 * estado atual da árvore de trabalho. É a evidência concreta de que as
 * edições foram pro disco — e por que precisa de `base` em vez de um
 * `git diff` seco: com o git ligado, cada edição já vira um commit, então o
 * diff da árvore contra o índice é SEMPRE vazio e não provaria nada.
 *
 * ARQUIVOS no plural (não só o HTML): desde que a gravação passou a cair na
 * folha certa, uma edição pode não encostar no HTML — ela vive inteira no
 * `components.css`. Perguntar o diff só do HTML respondia "nenhuma alteração"
 * logo depois de uma edição que ESTÁ no disco, que é exatamente a mentira que
 * este botão existe pra desmentir. `git diff` aceita vários pathspecs, então
 * o diff sai UM só, com todos os arquivos da sessão.
 *
 * Com `base` nulo (repo sem commit nenhum), cai no diff da árvore de
 * trabalho — é o máximo que existe pra comparar ali, e o texto vazio é
 * resposta honesta, não erro.
 *
 * Mesma canonicalização de caminho de `commitEdit` (I5): `dir` pode ser uma
 * subpasta do repo.
 */
export function diffSince(dir: string, arquivos: string[], base: string | null): string {
  // Sem pathspec nenhum, `git diff` mostraria o repo INTEIRO — o oposto da
  // pergunta que o botão faz. Lista vazia é diff vazio.
  if (arquivos.length === 0) return ''

  const dirReal = realpathSync(dir)
  const raiz = repoRoot(dirReal) ?? dirReal
  const relativosARaiz = arquivos.map(a => relative(raiz, resolve(dirReal, a)))
  const args = base
    ? ['diff', base, '--', ...relativosARaiz]
    : ['diff', '--', ...relativosARaiz]
  return git(raiz, args)
}

/** Só deve ser chamado depois de o usuário confirmar. Ver Task 11. */
export function initRepo(dir: string): void {
  git(dir, ['init'])
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.name=ZARK Pincel', '-c', 'user.email=pincel@zark.local',
            'commit', '-m', 'chore: estado antes do ZARK Pincel'])
}

/**
 * Faz UM commit da edição, ainda que ela tenha tocado vários arquivos (a
 * regra em `components.css` e a classe no `index.html` são a MESMA edição —
 * dois commits contariam uma história que não aconteceu, e desfazer um deles
 * deixaria o projeto num estado que ninguém pediu). Devolve null se não havia
 * nada para commitar.
 * Usa identidade própria via -c para não depender da config global do usuário.
 *
 * `dir` pode ser uma SUBPASTA do repo (arquivo em `~/projeto/site/index.html`,
 * repo em `~/projeto/.git`) — os comandos git rodam na RAIZ da árvore de
 * trabalho (--show-toplevel), com o caminho de cada arquivo recalculado
 * relativo a ela, em vez de assumir que `dir` é a raiz (I5).
 */
export function commitEdit(dir: string, arquivos: string[], message: string): { sha: string } | null {
  // `git rev-parse --show-toplevel` resolve links simbólicos (ex.: /tmp no
  // macOS aponta para /private/tmp); sem canonicalizar `dir` do mesmo jeito,
  // `relative(raiz, ...)` compara uma raiz resolvida com um caminho que não
  // é, e produz um relativo cheio de "../" que sai da árvore de trabalho.
  if (arquivos.length === 0) return null

  const dirReal = realpathSync(dir)
  const raiz = repoRoot(dirReal) ?? dirReal
  const relativos = arquivos.map(a => relative(raiz, resolve(dirReal, a)))

  git(raiz, ['add', '--', ...relativos])

  const pendente = git(raiz, ['status', '--porcelain', '--', ...relativos]).trim()
  if (!pendente) return null

  git(raiz, ['-c', 'user.name=ZARK Pincel', '-c', 'user.email=pincel@zark.local',
             'commit', '-m', message, '--', ...relativos])

  return { sha: git(raiz, ['rev-parse', 'HEAD']).trim() }
}
