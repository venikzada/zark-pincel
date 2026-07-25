import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeAtomic, ShaConflictError, CssRegressionError } from '../../src/server/write.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

const VALIDO = `<!DOCTYPE html><html><head><style>.a { color: red; }</style></head><body><p class="a">x</p></body></html>`
const QUEBRADO = `<!DOCTYPE html><html><head><style>.a { color: red; ;; } }</style></head><body></body></html>`

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-'))
  file = join(dir, 'index.html')
  writeFileSync(file, VALIDO)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('writeAtomic', () => {
  it('grava quando o sha confere e devolve o sha novo', () => {
    const novo = VALIDO.replace('color: red', 'color: blue')
    const r = writeAtomic(file, novo, sha(VALIDO))
    expect(readFileSync(file, 'utf8')).toBe(novo)
    expect(r.sha).toBe(sha(novo))
  })

  it('recusa com 409 quando o arquivo mudou no disco', () => {
    writeFileSync(file, VALIDO.replace('red', 'green'))   // alguém mexeu (Claude Code)
    expect(() => writeAtomic(file, VALIDO.replace('red', 'blue'), sha(VALIDO)))
      .toThrow(ShaConflictError)
  })

  it('não deixa o arquivo corrompido quando o sha não bate', () => {
    const antes = readFileSync(file, 'utf8')
    writeFileSync(file, VALIDO.replace('red', 'green'))
    try { writeAtomic(file, 'lixo', sha(antes)) } catch { /* esperado */ }
    expect(readFileSync(file, 'utf8')).toBe(VALIDO.replace('red', 'green'))
  })

  it('recusa conteúdo cujo CSS não reparseia', () => {
    expect(() => writeAtomic(file, QUEBRADO, sha(VALIDO))).toThrow(CssRegressionError)
    expect(readFileSync(file, 'utf8')).toBe(VALIDO)     // original intacto
  })

  it('não deixa arquivo temporário para trás', () => {
    writeAtomic(file, VALIDO.replace('red', 'blue'), sha(VALIDO))
    expect(readdirSync(dir)).toEqual(['index.html'])
  })

  it('não deixa arquivo temporário para trás quando recusa por sha divergente', () => {
    writeFileSync(file, VALIDO.replace('red', 'green'))
    try { writeAtomic(file, VALIDO.replace('red', 'blue'), sha(VALIDO)) } catch { /* esperado */ }
    expect(readdirSync(dir)).toEqual(['index.html'])
  })

  it('não deixa arquivo temporário para trás quando recusa por CSS quebrado', () => {
    try { writeAtomic(file, QUEBRADO, sha(VALIDO)) } catch { /* esperado */ }
    expect(readdirSync(dir)).toEqual(['index.html'])
  })

  // Achado da revisão (Important): a guarda de sha precisa ser reconferida
  // imediatamente antes do rename, para reduzir a janela TOCTOU entre a
  // conferência de entrada e a escrita. Isso já foi implementado em
  // writeAtomic (ver src/server/write.ts). Provar isso em teste exige injetar
  // uma escrita externa NO MEIO da chamada síncrona a writeAtomic — e como a
  // função é inteiramente síncrona, a única forma de interceptar esse meio é
  // fazer spy/mock de uma das funções de 'node:fs' que ela chama internamente
  // (ex. writeFileSync) para, como efeito colateral, mutar o arquivo real
  // antes de deixar a chamada original prosseguir. Não há como interceptar o
  // meio da execução sem isso — não existe ponto de suspensão em uma função
  // 100% síncrona de thread único. Por instrução explícita do revisor
  // ("prefiro um teste ausente e declarado a um teste que finge testar"),
  // este teste fica declarado como pendente em vez de implementado com mock
  // de fs sem autorização prévia.
  it.todo(
    'recusa (409) quando o arquivo muda no disco DEPOIS do sha inicial mas ANTES do rename — requer mock de node:fs para interceptar o meio de uma chamada síncrona; não implementado nesta rodada, ver task-8-report.md'
  )
})
