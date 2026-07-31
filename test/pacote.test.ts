import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import {
  mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, copyFileSync,
  symlinkSync, statSync, chmodSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Provas do PACOTE publicável — não do código fonte.
 *
 * O que se testa aqui é que `npm run build` produz um `dist/cli.js` que roda
 * sozinho: sem `vite-node` (que é devDependency e não existe na máquina de
 * quem instala), sem `src/` por perto, e servindo o overlay que foi embutido
 * no build. Cada uma dessas três coisas já quebrou pacote de alguém.
 */

const raiz = fileURLToPath(new URL('..', import.meta.url))
const cli = join(raiz, 'dist', 'cli.js')
const overlayConstruido = join(raiz, 'dist', 'overlay.js')

beforeAll(() => {
  const r = spawnSync(process.execPath, [join(raiz, 'scripts', 'build.mjs')], {
    cwd: raiz, encoding: 'utf8',
  })
  expect(r.status, `build falhou:\n${r.stderr}`).toBe(0)
}, 60_000)

describe('pacote construído', () => {
  it('gera dist/cli.js executável e com shebang', () => {
    const conteudo = readFileSync(cli, 'utf8')
    expect(conteudo.startsWith('#!/usr/bin/env node\n')).toBe(true)
    // segundo `#!` (linha 2) seria erro de sintaxe — o esbuild já preserva o
    // shebang da entrada, então banner extra não pode ter sido somado.
    expect(conteudo.split('\n')[1]).not.toMatch(/^#!/)
    expect(statSync(cli).mode & 0o111).toBeGreaterThan(0)
  })

  it('não depende de vite-node nem carrega o esbuild em runtime', () => {
    const conteudo = readFileSync(cli, 'utf8')
    expect(conteudo).not.toContain('vite-node')
    expect(conteudo).not.toContain('from "esbuild"')
    expect(conteudo).not.toContain("from 'esbuild'")
  })

  it('roda de verdade: arquivo inexistente vira erro em português e saída 1', () => {
    const r = spawnSync(process.execPath, [cli, 'nao-existe-mesmo.html'], {
      cwd: raiz, encoding: 'utf8',
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('arquivo não encontrado')
    expect(r.stderr).toContain('nao-existe-mesmo.html')
  })
})

describe('pacote construído, longe do repositório', () => {
  let dir: string
  const processos: ReturnType<typeof spawn>[] = []

  beforeAll(() => {
    // Fora do repo, com um `node_modules` ligado por symlink: as
    // `dependencies` continuam resolvendo, mas `src/` NÃO existe em lugar
    // nenhum acima do cli.js — é o mais perto que dá de simular a máquina de
    // quem rodou `npx zark-pincel` sem clonar nada.
    dir = mkdtempSync(join(tmpdir(), 'pincel-pacote-'))
    symlinkSync(join(raiz, 'node_modules'), join(dir, 'node_modules'), 'dir')
    copyFileSync(cli, join(dir, 'cli.js'))
    chmodSync(join(dir, 'cli.js'), 0o755)
    copyFileSync(fileURLToPath(new URL('./fixtures/landing.html', import.meta.url)), join(dir, 'index.html'))

    // O CLI oferece `git init` quando a pasta não é repositório e espera
    // resposta no stdin. Aqui já entregamos a pasta versionada para o teste
    // não depender de interação.
    const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
    git('init')
    git('add', '-A')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'base')
  })

  afterAll(() => {
    for (const p of processos) p.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  })

  it('serve o overlay embutido no build, sem src/ por perto', async () => {
    // O último passo do CLI é abrir o navegador. Um `open` falso na frente do
    // PATH mantém o teste silencioso sem mexer no produto.
    const bin = join(dir, 'bin-falso')
    mkdirSync(bin, { recursive: true })
    for (const nome of ['open', 'xdg-open', 'start']) {
      const falso = join(bin, nome)
      writeFileSync(falso, '#!/bin/sh\nexit 0\n')
      chmodSync(falso, 0o755)
    }

    const proc = spawn(process.execPath, [join(dir, 'cli.js'), join(dir, 'index.html')], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    processos.push(proc)

    const url = await new Promise<string>((res, rej) => {
      let saida = ''
      let erro = ''
      const t = setTimeout(() => rej(new Error(`o CLI não anunciou a URL.\nstdout:${saida}\nstderr:${erro}`)), 20_000)
      proc.stdout.on('data', d => {
        saida += String(d)
        const m = saida.match(/http:\/\/localhost:\d+/)
        if (m) { clearTimeout(t); res(m[0]) }
      })
      proc.stderr.on('data', d => { erro += String(d) })
      proc.on('exit', c => { clearTimeout(t); rej(new Error(`o CLI saiu com ${c}.\nstdout:${saida}\nstderr:${erro}`)) })
    })

    const body = await (await fetch(url)).text()

    expect(body).toContain('data-zk-id="')
    expect(body).toContain('window.__ZK_RULES')

    // Prova de que o script servido é o overlay QUE O BUILD gerou, e não uma
    // recompilação a partir de `src/` (que aqui nem existe): um pedaço do
    // meio de dist/overlay.js tem que aparecer literalmente na página.
    const overlay = readFileSync(overlayConstruido, 'utf8')
    const pedaco = overlay.slice(Math.floor(overlay.length / 2), Math.floor(overlay.length / 2) + 400)
    expect(pedaco.length).toBeGreaterThan(300)
    expect(body).toContain(pedaco)
  }, 30_000)
})
