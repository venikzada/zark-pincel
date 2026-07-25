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
})
