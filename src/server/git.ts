import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const git = (dir: string, args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

export function isRepo(dir: string): boolean {
  return existsSync(join(dir, '.git'))
}

/** Só deve ser chamado depois de o usuário confirmar. Ver Task 11. */
export function initRepo(dir: string): void {
  git(dir, ['init'])
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.name=ZARK Pincel', '-c', 'user.email=pincel@zark.local',
            'commit', '-m', 'chore: estado antes do ZARK Pincel'])
}

/**
 * Faz um commit da edição. Devolve null se não havia nada para commitar.
 * Usa identidade própria via -c para não depender da config global do usuário.
 */
export function commitEdit(dir: string, file: string, message: string): { sha: string } | null {
  git(dir, ['add', '--', file])

  const pendente = git(dir, ['status', '--porcelain', '--', file]).trim()
  if (!pendente) return null

  git(dir, ['-c', 'user.name=ZARK Pincel', '-c', 'user.email=pincel@zark.local',
            'commit', '-m', message, '--', file])

  return { sha: git(dir, ['rev-parse', 'HEAD']).trim() }
}
