import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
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

/**
 * O sha do conteúdo — a MESMA função que a trava de `writeAtomic` usa.
 * Exportada (em vez de reimplementada em serve.ts) porque o desfazer precisa
 * derivar o sha esperado do próprio passo: duas implementações do mesmo hash
 * poderiam divergir, e é justamente a igualdade entre elas que segura o
 * trabalho de outro agente.
 */
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

/**
 * Remove o temporário sem deixar uma falha de limpeza mascarar o erro
 * original que está subindo (endurecimento pedido na revisão: um `unlinkSync`
 * que falhe aqui não pode substituir a causa real do erro).
 */
const cleanupTmp = (tmp: string): void => {
  try {
    if (existsSync(tmp)) unlinkSync(tmp)
  } catch {
    /* ignorado de propósito — a exceção original prevalece */
  }
}

/**
 * Grava o conteúdo se e somente se:
 *  1. o arquivo no disco ainda tem o sha esperado — conferido DUAS vezes: na
 *     entrada, e de novo imediatamente antes do rename. A segunda conferência
 *     reduz a janela TOCTOU (alguém, ex. o Claude Code, escrevendo no mesmo
 *     arquivo entre a entrada e a gravação) ao mínimo possível sem lock de
 *     arquivo: o intervalo entre duas chamadas síncronas consecutivas; e
 *  2. o CSS do conteúdo novo reparseia sem erro.
 * A escrita é atômica: temporário com nome único + rename.
 */
export function writeAtomic(file: string, content: string, expectedSha: string): { sha: string } {
  const atual = readFileSync(file, 'utf8')
  if (sha256(atual) !== expectedSha) throw new ShaConflictError()

  try {
    postcss.parse(index(content).css)
  } catch (e) {
    throw new CssRegressionError(e instanceof Error ? e.message : String(e))
  }

  // Sufixo único (pid + bytes aleatórios): duas instâncias do ZARK Pincel
  // escrevendo o mesmo arquivo não colidem no mesmo caminho temporário.
  const tmp = `${file}.zk-tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmp, content, 'utf8')

    // Reconferência imediatamente antes do rename — ver nota acima sobre a
    // janela TOCTOU.
    const aindaAtual = readFileSync(file, 'utf8')
    if (sha256(aindaAtual) !== expectedSha) throw new ShaConflictError()

    renameSync(tmp, file)
  } catch (e) {
    cleanupTmp(tmp)
    throw e
  }

  return { sha: sha256(content) }
}
