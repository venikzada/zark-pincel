import { createServer, type Server } from 'node:http'
import { dirname, basename } from 'node:path'
import { WebSocketServer } from 'ws'
import { load, type DocContext } from './load.js'
import { stamp } from './stamp.js'
import { Editor } from './apply.js'
import { decide, execute, type PatchRequest } from './policy.js'
import { writeAtomic, ShaConflictError, sha256 } from './write.js'
import { commitEdit, isRepo, headSha, diffSince } from './git.js'
import { gravarPedido, linhaDoElemento, htmlDoFonte } from './handoff-store.js'
import { buildPrompt } from './prompt.js'
import { PilhaDeDesfazer } from './undo.js'
import type { ContextoElemento, RegraQueBate } from '../client/handoff.js'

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
  /**
   * "só este", o terceiro caminho do diálogo de N elementos: grava só no
   * elemento `req.zkId`, via classe modificadora (nível 5 da política), em
   * vez de na regra que a página inteira compartilha. Mutuamente exclusivo
   * com `confirmMultiple` na prática (o cliente só manda um dos dois), mas
   * o servidor não depende disso — dá prioridade a `onlyThis` se os dois
   * vierem juntos.
   */
  onlyThis?: boolean
}

/**
 * Handoff pra IA (parte 3/4 do zark-skill): o cliente manda o contexto
 * coletado no elemento (`handoff.ts`) + o pedido em português; o servidor
 * grava a fila (`handoff-store.ts`) e devolve a linha pronta pra colar no
 * chat. Mensagem totalmente separada de `ClientMsg` — nunca reaproveita nem
 * afrouxa `ehPatch`.
 */
interface HandoffMsg {
  type: 'handoff'
  ctx: ContextoElemento
  pedido: string
}

function ehRegraQueBate(v: unknown): v is RegraQueBate {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return typeof r.selector === 'string'
    && (r.media === null || typeof r.media === 'string')
    && Array.isArray(r.props) && r.props.every(p => typeof p === 'string')
}

/**
 * Guarda de tipo real pro contexto de RUNTIME coletado no cliente — mesma
 * disciplina de `ehPatchRequest`: todo campo é conferido, nada assumido por
 * cast cru. NÃO checa `html`/`htmlVizinhos` (nomes antigos) nem
 * `htmlNoFonte`/`htmlVizinhosNoFonte` (nomes novos): estes últimos são
 * produzidos AQUI no servidor (via `htmlDoFonte`), nunca aceitos do cliente
 * — é exatamente essa separação que corrige o vazamento do DOM vivo (carimbo
 * `data-zk-id`, preview inline, atributos postos por script da página) pro
 * artefato entregue à IA.
 */
function ehContextoElemento(v: unknown): v is ContextoElemento {
  if (typeof v !== 'object' || v === null) return false
  const c = v as Record<string, unknown>
  return typeof c.seletor === 'string'
    && typeof c.xpath === 'string'
    && typeof c.zkId === 'number'
    && Array.isArray(c.regras) && c.regras.every(ehRegraQueBate)
    && typeof c.cssFacts === 'object' && c.cssFacts !== null
    && Object.values(c.cssFacts as Record<string, unknown>).every(x => typeof x === 'string')
    && (c.breakpointAtivo === null || typeof c.breakpointAtivo === 'string')
    && typeof c.textoVisivel === 'string'
}

/**
 * Guarda de tipo real da mensagem de handoff — checada ANTES de `ehPatch` no
 * dispatcher (ver `serve()`), nunca misturada com ela: são famílias de
 * mensagem totalmente diferentes, cada uma com sua própria validação.
 */
function ehHandoffMsg(v: unknown): v is HandoffMsg {
  if (typeof v !== 'object' || v === null) return false
  const m = v as Record<string, unknown>
  return m.type === 'handoff' && typeof m.pedido === 'string' && ehContextoElemento(m.ctx)
}

/**
 * "Ver alterações" (evidência de gravação): o cliente pede o `git diff` do
 * arquivo desde o commit em que a SESSÃO começou. Mensagem sem nenhum campo
 * além do tipo — e ainda assim com guarda PRÓPRIA, exatamente como
 * `ehHandoffMsg`: `ehPatch` continua exigindo tudo o que já exigia, nada
 * aqui a afrouxa.
 */
interface DiffMsg {
  type: 'diff'
}

function ehDiffMsg(v: unknown): v is DiffMsg {
  if (typeof v !== 'object' || v === null) return false
  return (v as Record<string, unknown>).type === 'diff'
}

/**
 * Desfazer e refazer. Guardas PRÓPRIAS, como `ehDiffMsg` — mensagens sem
 * nenhum campo além do tipo continuam merecendo validação própria, e nada
 * aqui afrouxa `ehPatch`.
 */
interface UndoMsg { type: 'undo' | 'redo' }

function ehUndoMsg(v: unknown): v is UndoMsg {
  if (typeof v !== 'object' || v === null) return false
  const t = (v as Record<string, unknown>).type
  return t === 'undo' || t === 'redo'
}

/**
 * Guarda de tipo real (não cast) na fronteira que recebe dado da rede.
 * Os `as Record<string, unknown>` internos são estreitamentos legítimos:
 * só acontecem depois de já termos confirmado via `typeof` que o valor é
 * um objeto, então o cast não esconde nenhuma verificação pulada.
 */
/**
 * `req` é uma união discriminada por `kind` desde o M2 (estilo ou texto) —
 * a validação também discrimina por `kind`, em vez de checar um conjunto fixo
 * de campos que só fazia sentido pra estilo.
 */
function ehPatchRequest(v: unknown): v is PatchRequest {
  if (typeof v !== 'object' || v === null) return false
  const req = v as Record<string, unknown>
  if (req.kind === 'style') {
    return typeof req.selector === 'string'
      && typeof req.prop === 'string'
      && typeof req.value === 'string'
      && typeof req.targetSelector === 'string'
      && typeof req.zkId === 'number'
      && (req.media === null || typeof req.media === 'string')
  }
  if (req.kind === 'text') {
    return typeof req.zkId === 'number' && typeof req.texto === 'string'
  }
  return false
}

function ehPatch(v: unknown): v is ClientMsg {
  if (typeof v !== 'object' || v === null) return false
  const m = v as Record<string, unknown>
  if (m.type !== 'patch' || typeof m.sha !== 'string') return false
  if (m.onlyThis !== undefined && typeof m.onlyThis !== 'boolean') return false
  return ehPatchRequest(m.req)
}

export async function serve(opts: ServeOptions): Promise<PincelServer> {
  const dir = dirname(opts.file)
  const usarGit = opts.useGit !== false && isRepo(dir)
  // Marca d'água de onde esta SESSÃO começou — é contra ela que "Ver
  // alterações" compara. Com o git ligado cada edição já vira commit, então
  // um `git diff` seco daria sempre vazio e não provaria nada.
  const shaGitDaSessao = usarGit ? headSha(dir) : null
  const arquivoEditado = basename(opts.file)
  let ctx: DocContext = load(opts.file)
  const pilha = new PilhaDeDesfazer()

  const http: Server = createServer((req, res) => {
    if (req.url === '/__zk/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ sha: ctx.sha, file: arquivoEditado }))
      return
    }
    const { html } = stamp(ctx, opts.overlayScript, arquivoEditado)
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
      if (ehHandoffMsg(parsed)) {
        try {
          const linhaNoArquivo = linhaDoElemento(ctx, parsed.ctx.zkId)
          // htmlNoFonte/htmlVizinhosNoFonte SÓ existem produzidos aqui, a
          // partir do ARQUIVO (via sourceCodeLocation do parse5) — nunca do
          // que o cliente mandou. `null` quando o zkId não resolve pra
          // nenhum elemento carimbável no doc atual (ex.: arquivo mudou por
          // fora entre a seleção e o clique em "Pedir pra IA").
          const fonte = htmlDoFonte(ctx, parsed.ctx.zkId)
          if (!fonte) {
            ws.send(JSON.stringify({ type: 'error', message: 'elemento não encontrado no arquivo atual (zkId desatualizado)' }))
            return
          }
          const contextoCompleto = { ...parsed.ctx, ...fonte }
          const { arquivo, linha } = gravarPedido(dir, contextoCompleto, parsed.pedido, linhaNoArquivo)
          // DUAS saídas, de propósito: `prompt` é o texto pronto pra colar em
          // qualquer IA (o que o dono pediu depois de testar — ver
          // prompt.ts), `linha` continua sendo a referência curta ao JSON da
          // fila, que quem roda o Claude Code nesta mesma pasta prefere
          // porque gasta muito menos token. Nenhuma das duas substitui a
          // outra; a barra mostra as duas, com o prompt em destaque.
          const prompt = buildPrompt({
            pedido: parsed.pedido,
            arquivo: arquivoEditado,
            linhaNoArquivo,
            ctx: contextoCompleto,
          })
          ws.send(JSON.stringify({ type: 'handoff-ok', linha, arquivo, prompt }))
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          ws.send(JSON.stringify({ type: 'error', message }))
        }
        return
      }

      if (ehDiffMsg(parsed)) {
        // A resposta traz UM texto pronto pra mostrar: o diff de verdade, ou
        // a explicação de por que não há um. O booleano `git` diz qual dos
        // dois é — a barra não precisa inventar texto nenhum, e nunca há
        // duas versões da mesma frase em dois lugares.
        if (!usarGit) {
          ws.send(JSON.stringify({
            type: 'diff-ok',
            git: false,
            texto: 'o git está desligado nesta sessão, então não há histórico pra comparar — '
              + 'suas edições foram gravadas no arquivo mesmo assim. Pra ligar o histórico (e poder desfazer), '
              + 'rode `git init` na pasta do projeto e reabra o ZARK Pincel.',
          }))
          return
        }
        try {
          const bruto = diffSince(dir, arquivoEditado, shaGitDaSessao)
          const texto = bruto.trim() === ''
            ? `nenhuma alteração em ${arquivoEditado} desde que esta sessão começou.`
            : bruto
          ws.send(JSON.stringify({ type: 'diff-ok', git: true, texto }))
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          ws.send(JSON.stringify({ type: 'error', message: `não consegui ler o histórico do git: ${message}` }))
        }
        return
      }

      if (ehUndoMsg(parsed)) {
        const refazendo = parsed.type === 'redo'
        const passo = refazendo ? pilha.refazer() : pilha.desfazer()
        if (!passo) {
          ws.send(JSON.stringify({
            type: 'undo-vazio',
            motivo: refazendo ? 'nada para refazer' : 'nada para desfazer',
          }))
          return
        }

        const conteudoAlvo = refazendo ? passo.depois : passo.antes
        // O sha esperado vem do PRÓPRIO PASSO, nunca de `ctx.sha`. O
        // invariante que o desfazer de fato precisa é "o arquivo está
        // exatamente no estado que aquele passo produziu": pra desfazer, o
        // disco tem que estar em `passo.depois`; pra refazer, em
        // `passo.antes`. `ctx.sha` é estado global mutável, reescrito por
        // vários caminhos (inclusive pelo `catch` do PATCH, que recarrega o
        // arquivo no conflito) — confiar nele fazia o desfazer aceitar um
        // disco que o outro agente já tinha mexido e apagar o trabalho dele
        // dizendo `undo-ok`.
        const esperado = sha256(refazendo ? passo.antes : passo.depois)
        let shaGravado: string
        try {
          // MESMO writeAtomic de todas as gravações: herda a trava de sha, o
          // reparse do CSS e a atomicidade. Nunca writeFileSync direto aqui.
          shaGravado = writeAtomic(opts.file, conteudoAlvo, esperado).sha
        } catch (e) {
          // O passo VOLTA para a pilha: recusar não pode custar o passo além
          // de custar o desfazer.
          if (refazendo) pilha.desfazer()
          else pilha.refazer()

          if (e instanceof ShaConflictError) {
            // A recusa é ESTÁVEL por construção: o sha esperado sai do passo,
            // que não muda. Enquanto o disco não voltar ao estado que aquele
            // passo produziu, toda tentativa recusa igual — e o desfazer volta
            // a funcionar sozinho se o usuário desfizer a mudança externa.
            // `ctx` também não é recarregado aqui: nada nesta recusa depende
            // dele, e mexer nele só criaria efeito colateral sem razão.
            ws.send(JSON.stringify({
              type: 'undo-recusado',
              motivo: 'o arquivo mudou fora da ferramenta desde essa edição — desfazer sobrescreveria essa mudança',
            }))
            return
          }
          ws.send(JSON.stringify({ type: 'error', message: e instanceof Error ? e.message : String(e) }))
          return
        }

        // Daqui pra baixo o desfazer JÁ ESTÁ NO DISCO: nada abaixo pode
        // devolver o passo à pilha nem fazer o cliente pensar que falhou —
        // cursor e disco divergiriam e o próximo Ctrl+Z recusaria pra sempre.
        // Por isso o `load` tem `try` PRÓPRIO, fora do bloco acima (hoje ele
        // praticamente não estoura; no próximo milestone, resolvendo `.css`
        // externo, passa a poder).
        if (usarGit) {
          try {
            commitEdit(dir, basename(opts.file), `pincel: ${refazendo ? 'refazer' : 'desfazer'} ${passo.descricao}`)
          } catch {
            /* o desfazer já está no disco; falha de commit não o invalida */
          }
        }
        try {
          ctx = load(opts.file)
        } catch {
          /* idem: o disco já mudou — `ctx` desatualizado vira `conflict` na
             próxima edição, que é recuperável; devolver o passo não seria. */
        }
        ws.send(JSON.stringify({
          type: 'undo-ok',
          sha: shaGravado,
          descricao: passo.descricao,
          podeDesfazer: pilha.podeDesfazer(),
          podeRefazer: pilha.podeRefazer(),
        }))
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

        const scope = msg.onlyThis ? 'only-this' : 'all'
        const d = decide(ctx, msg.req, scope)

        if (d.targets > 1 && !msg.confirmMultiple) {
          // Só pedido de ESTILO chega com targets > 1 (texto sempre é 1,
          // decidido em policy.ts) — mas o tipo de msg.req continua sendo a
          // união inteira aqui, então o campo só existe na variante 'style'.
          const seletorDoAlvo = msg.req.kind === 'style' ? msg.req.targetSelector : ''
          ws.send(JSON.stringify({
            type: 'confirm', targets: d.targets, selector: seletorDoAlvo, level: d.level,
          }))
          return
        }

        const ed = new Editor(ctx)
        execute(ed, ctx, msg.req, d)

        const antesDaGravacao = ctx.html
        const conteudoNovo = ed.toString()

        // A MESMA frase serve de mensagem de commit e de descrição do passo
        // de desfazer — duas versões do mesmo texto divergiriam.
        const descricao = msg.req.kind === 'text'
          ? `texto #${msg.req.zkId}`
          : `${msg.req.media ? `${msg.req.selector} @${msg.req.media}` : msg.req.selector} ${msg.req.prop}`

        const { sha } = writeAtomic(opts.file, conteudoNovo, ctx.sha)
        // Daqui pra baixo a edição JÁ ESTÁ NO DISCO: nada abaixo pode fazer
        // o cliente pensar que a edição falhou.
        pilha.registrar({ antes: antesDaGravacao, depois: conteudoNovo, descricao })

        // C9 (defeito 1): o servidor sabe exatamente o que acabou de
        // escrever — devolve isso pro cliente atualizar `__ZK_RULES`/o
        // governante da seleção atual. Sem isto, o cliente reusa o valor
        // declarado do CARREGAMENTO da página pra sempre, e o segundo A+/A-
        // (ou seta) recalcula a partir dele em vez do que acabou de ser
        // gravado — o ajuste converge pra um ponto fixo em vez de acumular.
        // No "só este" (nível 5), a regra afetada é a classe MODIFICADORA
        // nova (`.${d.className}`), não o seletor original — é nela que o
        // cliente precisa passar a resolver nos passos seguintes.
        let rule: { selector: string; media: string | null; value: string } | undefined
        if (msg.req.kind === 'style') {
          const selector = d.kind === 'only-this' ? `.${d.className}` : msg.req.selector
          rule = { selector, media: msg.req.media, value: msg.req.value }
        }

        let avisoGit: string | undefined
        if (usarGit) {
          try {
            commitEdit(dir, basename(opts.file), `pincel: ${descricao}`)
          } catch (e) {
            avisoGit = `edição salva, mas o commit do git falhou: ${e instanceof Error ? e.message : String(e)}`
          }
        }

        // `try` PRÓPRIO, pelo mesmo motivo do caminho de desfazer: a edição
        // JÁ ESTÁ NO DISCO. Um `load` que estoure aqui (uma folha do
        // documento em estado impossível de ler no instante exato) não pode
        // virar `error` — o cliente pensaria que a edição falhou — nem subir
        // e matar o processo, levando junto a pilha de desfazer, que só vive
        // em memória. `ctx` desatualizado vira `conflict` na próxima edição,
        // que é recuperável.
        try {
          ctx = load(opts.file)
        } catch {
          /* ver comentário acima */
        }
        ws.send(JSON.stringify({
          type: 'ok', sha, level: d.level, targets: d.targets, avisoGit, rule,
          podeDesfazer: pilha.podeDesfazer(),
        }))
      } catch (e) {
        if (e instanceof ShaConflictError) {
          // `try` PRÓPRIO também aqui: este `load` roda DENTRO do `catch`, e
          // uma exceção nele não teria mais nenhum `catch` acima — escaparia
          // do listener de `message` e mataria o processo (com a pilha de
          // desfazer junto). E é exatamente o estado em que ele tem mais
          // chance de estourar: o disco acabou de ser mexido por outro
          // agente, que é o que causou o conflito. Sem recarregar, `ctx`
          // continua velho e a próxima edição conflita de novo — recuperável.
          try {
            ctx = load(opts.file)
          } catch {
            /* ver comentário acima */
          }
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
