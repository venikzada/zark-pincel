import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isRepo, initRepo, commitEdit, headSha, diffSince } from '../../src/server/git.js'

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
    const r = commitEdit(dir, ['index.html'], 'pincel: .a color')
    expect(r).not.toBeNull()

    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: .a color')
  })

  it('commitEdit devolve null quando não há mudança', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- x -->')
    expect(commitEdit(dir, ['index.html'], 'primeiro')).not.toBeNull()
    expect(commitEdit(dir, ['index.html'], 'segundo')).toBeNull()
  })

  it('commits sucessivos aparecem no histórico', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- a -->')
    commitEdit(dir, ['index.html'], 'pincel: edição 1')
    appendFileSync(join(dir, 'index.html'), '\n<!-- b -->')
    commitEdit(dir, ['index.html'], 'pincel: edição 2')

    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf8' })
    expect(log).toContain('pincel: edição 1')
    expect(log).toContain('pincel: edição 2')
  })

  it('pasta FILHA de um repo é reconhecida como repo — layout comuníssimo (repo em cima, arquivo numa subpasta) (I5)', () => {
    initRepo(dir)
    const subpasta = join(dir, 'site')
    mkdirSync(subpasta)
    writeFileSync(join(subpasta, 'index.html'), '<html></html>')

    // a subpasta NÃO tem .git dentro dela — mas está dentro da árvore de
    // trabalho do repo em `dir`, e isRepo precisa reconhecer isso
    expect(isRepo(subpasta)).toBe(true)
  })

  it('commitEdit funciona quando dir é uma subpasta do repo — commita relativo à RAIZ, não à subpasta (I5)', () => {
    initRepo(dir)
    const subpasta = join(dir, 'site')
    mkdirSync(subpasta)
    writeFileSync(join(subpasta, 'index.html'), '<html>a</html>')

    const r = commitEdit(subpasta, ['index.html'], 'pincel: edição na subpasta')
    expect(r).not.toBeNull()

    const arquivosDoCommit = execFileSync(
      'git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, encoding: 'utf8' },
    )
    // o caminho no commit é relativo à RAIZ do repo, não ao "dir" passado
    expect(arquivosDoCommit).toContain('site/index.html')
  })

  it('headSha devolve null fora de repo e null em repo sem commit; depois do init devolve o SHA do HEAD', () => {
    expect(headSha(dir)).toBeNull()
    initRepo(dir)
    const sha = headSha(dir)
    expect(sha).toMatch(/^[0-9a-f]{40}$/)
  })

  /**
   * O caso que motiva `diffSince` existir: com o pincel de git ligado, cada
   * edição JÁ virou commit — a árvore de trabalho está limpa e um `git diff`
   * seco devolve vazio. Comparar contra a marca d'água do início da sessão é
   * o que faz as edições aparecerem.
   */
  it('diffSince mostra as edições feitas DEPOIS da base, mesmo já commitadas', () => {
    initRepo(dir)
    const base = headSha(dir)

    appendFileSync(join(dir, 'index.html'), '\n<!-- edição da sessão -->')
    commitEdit(dir, ['index.html'], 'pincel: edição 1')

    // pré-condição: a árvore está limpa (a edição já foi commitada), então o
    // diff seco NÃO mostraria nada — é isso que a base resolve.
    expect(diffSince(dir, ['index.html'], null).trim()).toBe('')

    const diff = diffSince(dir, ['index.html'], base)
    expect(diff).toContain('+<!-- edição da sessão -->')
    expect(diff).toContain('index.html')
  })

  it('diffSince acumula DUAS edições desde a base, cada uma em seu commit', () => {
    initRepo(dir)
    const base = headSha(dir)

    appendFileSync(join(dir, 'index.html'), '\n<!-- primeira -->')
    commitEdit(dir, ['index.html'], 'pincel: 1')
    appendFileSync(join(dir, 'index.html'), '\n<!-- segunda -->')
    commitEdit(dir, ['index.html'], 'pincel: 2')

    const diff = diffSince(dir, ['index.html'], base)
    expect(diff).toContain('+<!-- primeira -->')
    expect(diff).toContain('+<!-- segunda -->')
  })

  it('diffSince é vazio quando nada mudou desde a base — resposta honesta, não erro', () => {
    initRepo(dir)
    expect(diffSince(dir, ['index.html'], headSha(dir)).trim()).toBe('')
  })

  it('commita apenas o arquivo editado, não outros modificados na pasta', () => {
    initRepo(dir)
    appendFileSync(join(dir, 'index.html'), '\n<!-- alvo -->')
    writeFileSync(join(dir, 'outro.txt'), 'nao deveria entrar no commit')

    commitEdit(dir, ['index.html'], 'pincel: só o alvo')

    const naoRastreado = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })
    expect(naoRastreado).toContain('outro.txt')   // continua fora do commit

    const arquivosDoCommit = execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, encoding: 'utf8' })
    expect(arquivosDoCommit).toContain('index.html')
    expect(arquivosDoCommit).not.toContain('outro.txt')
  })
})
