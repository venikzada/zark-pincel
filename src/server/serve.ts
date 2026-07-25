import { createServer, type Server } from 'node:http'
import { dirname, basename } from 'node:path'
import { WebSocketServer } from 'ws'
import { load, type DocContext } from './load.js'
import { stamp } from './stamp.js'
import { Editor } from './apply.js'
import { decide, execute, type PatchRequest } from './policy.js'
import { writeAtomic, ShaConflictError, CssRegressionError } from './write.js'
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
      let msg: ClientMsg
      try {
        msg = JSON.parse(String(raw)) as ClientMsg
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'mensagem inválida' }))
        return
      }
      if (msg.type !== 'patch') return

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

        if (usarGit) {
          const alvo = msg.req.media ? `${msg.req.selector} @${msg.req.media}` : msg.req.selector
          commitEdit(dir, basename(opts.file), `pincel: ${alvo} ${msg.req.prop}`)
        }

        ctx = load(opts.file)
        ws.send(JSON.stringify({ type: 'ok', sha, level: d.level, targets: d.targets }))
      } catch (e) {
        if (e instanceof ShaConflictError) {
          ctx = load(opts.file)
          ws.send(JSON.stringify({ type: 'conflict' }))
          return
        }
        const message = e instanceof CssRegressionError || e instanceof Error ? e.message : String(e)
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
