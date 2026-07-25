#!/usr/bin/env node
import { resolve, dirname, join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { serve } from './server/serve.js'
import { isRepo, initRepo } from './server/git.js'

const alvo = resolve(process.argv[2] ?? 'index.html')

if (!existsSync(alvo)) {
  console.error(`✗ arquivo não encontrado: ${alvo}`)
  process.exit(1)
}

const dir = dirname(alvo)
let usarGit = isRepo(dir)

if (!usarGit) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const r = (await rl.question(
    `\n  Esta pasta não é um repositório git.\n` +
    `  O ZARK Pincel usa git para você poder desfazer qualquer edição.\n\n` +
    `  Posso rodar "git init" em ${dir}? [s/N] `,
  )).trim().toLowerCase()
  rl.close()

  if (r === 's' || r === 'sim') {
    initRepo(dir)
    usarGit = true
    console.log('  ✓ repositório criado\n')
  } else {
    console.log('  → seguindo sem rede de segurança. Suas edições NÃO poderão ser desfeitas.\n')
  }
}

const overlayScript = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'client', 'overlay.js'),
  'utf8',
)

const server = await serve({ file: alvo, overlayScript, useGit: usarGit })
const url = `http://localhost:${server.port}`

console.log(`  ZARK Pincel  ·  ${url}`)
console.log(`  editando: ${alvo}`)
console.log(`  git: ${usarGit ? 'ligado' : 'desligado'}\n`)

const abrir = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
const { spawn } = await import('node:child_process')
spawn(abrir, [url], { stdio: 'ignore', detached: true }).unref()
