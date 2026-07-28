/**
 * Descoberta e inicialização de um Chrome/Chromium real, headless, com
 * depuração remota — só para o teste de aceitação (test/aceitacao-chrome.test.ts).
 * Nada aqui é usado pelo produto: é infraestrutura de teste.
 */
import { existsSync } from 'node:fs'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

// Caminhos comuns em macOS e Linux. `ZK_CHROME_PATH` no ambiente vence todos
// — quem já sabe onde está o Chrome (CI, outra máquina) não devia depender
// de heurística de caminho.
const CAMINHOS_CANDIDATOS: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/snap/bin/chromium',
]

/** Acha um Chrome/Chromium instalado, ou `null` — nunca lança. Quem chama decide pular o teste. */
export function findChrome(): string | null {
  const doAmbiente = process.env.ZK_CHROME_PATH
  if (doAmbiente && existsSync(doAmbiente)) return doAmbiente
  return CAMINHOS_CANDIDATOS.find(existsSync) ?? null
}

export interface ChromeHandle {
  port: number
  close(): void
}

/**
 * Sobe um Chrome headless apontando direto pra `url`, com depuração remota
 * numa porta que o PRÓPRIO Chrome escolhe (`--remote-debugging-port=0`) — a
 * porta real sai anunciada em stderr ("DevTools listening on ws://..."), e é
 * dali que extraímos o número, em vez de arriscar colisão com uma porta fixa.
 * `userDataDir` isolado: cada execução do teste tem seu próprio perfil,
 * nunca toca no Chrome de uso normal de quem roda o teste.
 */
export function launchHeadlessChrome(executablePath: string, userDataDir: string, url: string): Promise<ChromeHandle> {
  return new Promise((resolve, reject) => {
    const proc: ChildProcessWithoutNullStreams = spawn(executablePath, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      url,
    ])

    let saida = ''
    let resolvido = false

    const prazo = setTimeout(() => {
      if (resolvido) return
      proc.kill()
      reject(new Error(`Chrome não anunciou a porta de depuração a tempo. stderr:\n${saida}`))
    }, 15_000)

    proc.stderr.on('data', chunk => {
      saida += String(chunk)
      const m = /ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\//.exec(saida)
      if (m?.[1] && !resolvido) {
        resolvido = true
        clearTimeout(prazo)
        resolve({ port: Number(m[1]), close: () => proc.kill() })
      }
    })

    proc.on('error', e => {
      if (resolvido) return
      clearTimeout(prazo)
      reject(e)
    })
  })
}
