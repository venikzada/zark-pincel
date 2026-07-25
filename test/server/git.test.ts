import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isRepo, initRepo, commitEdit } from '../../src/server/git.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-git-'))
  writeFileSync(join(dir, 'index.html'), '<html><head><style>.a{color:red}</style></head><body></body></html>')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('git', () => {
  it('isRepo é falso antes e verdadeiro depois do init', () => {
    expect(isRepo(dir)).toBe(false)
    initRepo(dir)
    expect(isRepo(dir)).toBe(true)
  })

  it('commitEdit cria um commit com a mensagem dada', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- edição 1 -->')
    const r = commitEdit(dir, 'index.html', 'pincel: .a color')
    expect(r).not.toBeNull()

    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: .a color')
  })

  it('commitEdit devolve null quando não há mudança', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- x -->')
    expect(commitEdit(dir, 'index.html', 'primeiro')).not.toBeNull()
    expect(commitEdit(dir, 'index.html', 'segundo')).toBeNull()
  })

  it('commits sucessivos aparecem no histórico', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- a -->')
    commitEdit(dir, 'index.html', 'pincel: edição 1')
    appendFileSync(join(dir, 'index.html'), '\n<!-- b -->')
    commitEdit(dir, 'index.html', 'pincel: edição 2')

    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: edição 1')
    expect(log).toContain('pincel: edição 2')
  })

  it('commita apenas o arquivo editado, não outros modificados na pasta', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- alvo -->')
    writeFileSync(join(dir, 'outro.txt'), 'nao deveria entrar no commit')

    commitEdit(dir, 'index.html', 'pincel: só o alvo')

    const naoRastreado = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })
    expect(naoRastreado).toContain('outro.txt')   // continua fora do commit

    const arquivosDoCommit = execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, encoding: 'utf8' })
    expect(arquivosDoCommit).toContain('index.html')
    expect(arquivosDoCommit).not.toContain('outro.txt')
  })
})
