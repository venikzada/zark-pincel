import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import postcss from 'postcss'
import { index } from './load.js'

export class ShaConflictError extends Error {
  readonly code = 409
  constructor(message = 'o arquivo mudou no disco desde que foi carregado') {
    super(message)
    this.name = 'ShaConflictError'
  }
}

export class CssRegressionError extends Error {
  constructor(cause: string) {
    super(`o CSS resultante não reparseia: ${cause}`)
    this.name = 'CssRegressionError'
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/**
 * Grava o conteúdo se e somente se:
 *  1. o arquivo no disco ainda tem o sha esperado (senão 409); e
 *  2. o CSS do conteúdo novo reparseia sem erro.
 * A escrita é atômica: temporário + rename.
 */
export function writeAtomic(file: string, content: string, expectedSha: string): { sha: string } {
  const atual = readFileSync(file, 'utf8')
  if (sha256(atual) !== expectedSha) throw new ShaConflictError()

  try {
    postcss.parse(index(content).css)
  } catch (e) {
    throw new CssRegressionError(e instanceof Error ? e.message : String(e))
  }

  const tmp = `${file}.zk-tmp`
  try {
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, file)
  } catch (e) {
    if (existsSync(tmp)) unlinkSync(tmp)
    throw e
  }

  return { sha: sha256(content) }
}
