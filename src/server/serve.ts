import { createServer, type Server } from 'node:http'
import { dirname, basename } from 'node:path'
import { WebSocketServer } from 'ws'
import { load, type DocContext } from './load.js'
import { stamp } from './stamp.js'
import { Editor } from './apply.js'
import { decide, execute, type PatchRequest } from './policy.js'
import { writeAtomic, ShaConflictError } from './write.js'
import { commitEdit, isRepo } from './git.js'

export interface ServeOptions {
  file: string
  port?: number
  overlayScript: string
  useGit?: boolean
}

export interface PincelServer {
  port: number
  close(): Promise<void>
}

interface ClientMsg {
  type: 'patch'
  req: PatchRequest
  sha: string
  confirmMultiple?: boolean
}

/**
 * Guarda de tipo real (não cast) na fronteira que recebe dado da rede.
 * Os `as Record<string, unknown>` internos são estreitamentos legítimos:
 * só acontecem depois de já termos confirmado via `typeof` que o valor é
 * um objeto, então o cast não esconde nenhuma verificação pulada.
 */
function ehPatch(v: unknown): v is ClientMsg {
  if (typeof v !== 'object' || v === null) return false
  const m = v as Record<string, unknown>
  if (m.type !== 'patch' || typeof m.sha !== 'string') return false
  if (typeof m.req !== 'object' || m.req === null) return false
  const req = m.req as Record<string, unknown>
  return typeof req.selector === 'string'
    && typeof req.prop === 'string'
    && typeof req.value === 'string'
    && typeof req.targetSelector === 'string'
    && (req.media === null || typeof req.media === 'string')
}

export async function serve(opts: ServeOptions): Promise<PincelServer> {
  const dir = dirname(opts.file)
  const usarGit = opts.useGit !== false && isRepo(dir)
  let ctx: DocContext = load(opts.file)

  const http: Server = createServer((req, res) => {
    if (req.url === '/__zk/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ sha: ctx.sha, file: basename(opts.file) }))
      return
    }
    const { html } = stamp(ctx, opts.overlayScript)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(html)
  })

  const port = await new Promise<number>(resolve => {
    http.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = http.address()
      resolve(typeof addr === 'object' && addr ? addr.port : 0)
    })
  })

  const wss = new WebSocketServer({ server: http })

  wss.on('connection', ws => {
    ws.on('message', raw => {
      let parsed: unknown
      try {
        parsed = JSON.parse(String(raw))
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'mensagem inválida' }))
        return
      }
      if (!ehPatch(parsed)) {
        ws.send(JSON.stringify({ type: 'error', message: 'mensagem inválida' }))
        return
      }
      const msg = parsed

      try {
        if (msg.sha !== ctx.sha) {
          ws.send(JSON.stringify({ type: 'conflict' }))
          return
        }

        const d = decide(ctx, msg.req)

        if (d.targets > 1 && !msg.confirmMultiple) {
          ws.send(JSON.stringify({
            type: 'confirm', targets: d.targets, selector: msg.req.targetSelector, level: d.level,
          }))
          return
        }

        const ed = new Editor(ctx)
        execute(ed, ctx, msg.req, d)

        const { sha } = writeAtomic(opts.file, ed.toString(), ctx.sha)
        // Daqui pra baixo a edição JÁ ESTÁ NO DISCO: nada abaixo pode fazer
        // o cliente pensar que a edição falhou.

        let avisoGit: string | undefined
        if (usarGit) {
          try {
            const alvo = msg.req.media ? `${msg.req.selector} @${msg.req.media}` : msg.req.selector
            commitEdit(dir, basename(opts.file), `pincel: ${alvo} ${msg.req.prop}`)
          } catch (e) {
            avisoGit = `edição salva, mas o commit do git falhou: ${e instanceof Error ? e.message : String(e)}`
          }
        }

        ctx = load(opts.file)
        ws.send(JSON.stringify({ type: 'ok', sha, level: d.level, targets: d.targets, avisoGit }))
      } catch (e) {
        if (e instanceof ShaConflictError) {
          ctx = load(opts.file)
          ws.send(JSON.stringify({ type: 'conflict' }))
          return
        }
        const message = e instanceof Error ? e.message : String(e)
        ws.send(JSON.stringify({ type: 'error', message }))
      }
    })
  })

  return {
    port,
    close: () =>
      new Promise<void>(resolve => {
        for (const c of wss.clients) c.terminate()
        wss.close(() => http.close(() => resolve()))
      }),
  }
}
