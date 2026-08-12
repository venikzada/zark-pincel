import { createServer, type IncomingMessage, type Server } from 'node:http'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, basename, relative, isAbsolute, resolve, extname, sep } from 'node:path'
import { WebSocketServer } from 'ws'
import { load, arquivoDoDocumento, type DocContext, type FonteCss } from './load.js'
import { resolverCaminhoContido } from './css-sources.js'
import { stamp } from './stamp.js'
import { Editor } from './apply.js'
import { decide, execute, fonteDaEscrita, type PatchRequest } from './policy.js'
import { writeAllAtomic, ShaConflictError, sha256, type ArquivoParaGravar } from './write.js'
import { commitEdit, isRepo, headSha, diffSince } from './git.js'
import type { ArquivoDoPasso } from './undo.js'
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

/**
 * Confere no disco o sha de TODOS os arquivos do documento — o HTML e cada
 * folha `.css`.
 *
 * Por que todos, e não só os que a edição vai gravar: a política escolhe a
 * regra que vence a cascata lendo o conjunto inteiro. Se qualquer arquivo
 * mudou por fora depois do carregamento, a decisão "esta é a regra que
 * governa o elemento" pode ter sido tomada sobre uma cascata que não existe
 * mais — gravar assim mesmo é escrever no lugar errado com toda a confiança.
 *
 * O HTML entra nesta conferência mesmo tendo o sha do cliente na porta de
 * entrada: os dois checam coisas diferentes. Aquele compara o cliente com o
 * SERVIDOR; este compara o servidor com o DISCO. Uma edição que cai inteira
 * num `.css` nunca regrava o HTML — sem esta conferência, um HTML trocado por
 * fora (outro agente reescrevendo a página) passaria despercebido e a folha
 * receberia a escrita decidida sobre um documento que já não existe.
 *
 * `conflict` é a resposta honesta; o cliente recarrega e refaz a escolha.
 */
function conferirArquivosNoDisco(ctx: DocContext): void {
  const esperado = new Map<string, string>()
  if (ctx.arquivoHtml) esperado.set(ctx.arquivoHtml, ctx.sha)
  for (const fonte of ctx.fontes) {
    // Fonte inline vive DENTRO do HTML — já coberta pela entrada acima, com o
    // sha do arquivo inteiro.
    if (fonte.tipo === 'arquivo') esperado.set(fonte.arquivo, fonte.sha)
  }

  for (const [arquivo, sha] of esperado) {
    let atual: string
    try {
      atual = readFileSync(arquivo, 'utf8')
    } catch {
      throw new ShaConflictError(`não consegui reler ${basename(arquivo)} para conferir se ele mudou`)
    }
    if (sha256(atual) !== sha) {
      throw new ShaConflictError(`o arquivo ${basename(arquivo)} mudou no disco desde que foi carregado`)
    }
  }

  // E as folhas IGNORADAS, que não têm sha porque não têm conteúdo lido: a
  // conferência delas é pela EXISTÊNCIA. Uma folha que estava ausente no
  // carregamento e apareceu antes da gravação passa a ser servida ao
  // navegador pela rota estática e MUDA o estilo na tela, enquanto
  // `findRule`/`stamp` seguem cegos a ela — a decisão "esta é a regra que
  // governa" teria sido tomada sobre uma cascata que já não está na tela. O
  // caso de uso declarado da ferramenta (um agente de IA reescrevendo a
  // pasta) é exatamente o que produz isso.
  for (const vigiada of ctx.vigiadas) {
    if (existsSync(vigiada.arquivo) === vigiada.existe) continue
    const nome = basename(vigiada.arquivo)
    throw new ShaConflictError(
      vigiada.existe
        ? `a folha ${nome} sumiu do disco desde que o documento foi carregado`
        : `a folha ${nome} apareceu no disco depois que o documento foi carregado`,
    )
  }
}

/**
 * As folhas EXTERNAS do documento, indexadas pelo caminho com que o navegador
 * vai pedi-las — o caminho do arquivo relativo à pasta do HTML, que é
 * exatamente como o `href` do `<link>` resolve contra a página servida na
 * raiz (`<link href="css/tema.css">` vira `GET /css/tema.css`).
 *
 * O mapa é a ÚNICA porta: a URL nunca é resolvida contra o disco. Um pedido
 * só é atendido se bater com uma folha que a DESCOBERTA já aceitou — e a
 * descoberta é quem faz a contenção de caminho (lexical + real, symlink e
 * caixa incluídos, ver css-sources.ts). Refazer aquela checagem aqui, sobre
 * um caminho vindo da rede, seria uma segunda implementação da mesma regra:
 * a hora em que as duas divergissem seria a hora em que `GET /../../etc/passwd`
 * passaria.
 */
function folhasServidas(ctx: DocContext): Map<string, FonteCss> {
  const mapa = new Map<string, FonteCss>()
  if (!ctx.arquivoHtml) return mapa

  const pastaHtml = dirname(ctx.arquivoHtml)
  for (const fonte of ctx.fontes) {
    // Fonte inline já vai dentro do HTML — não tem URL própria.
    if (fonte.tipo !== 'arquivo') continue
    const rel = relative(pastaHtml, fonte.arquivo)
    // Folha que não é descendente da pasta do HTML não tem caminho de URL
    // possível (a descoberta já não deveria ter aceitado nenhuma assim).
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
    mapa.set(rel.split(sep).join('/'), fonte)
  }
  return mapa
}

/**
 * A folha que responde a esta URL, ou `null` — e aí o pedido segue para o
 * comportamento de sempre (o HTML carimbado).
 */
function folhaDaUrl(ctx: DocContext, url: string | undefined): FonteCss | null {
  if (url === undefined) return null

  const semQueryNemFragmento = url.replace(/[?#].*$/, '')
  if (!semQueryNemFragmento.startsWith('/')) return null

  let caminho: string
  try {
    // `href="tokens%20do%20tema.css"` chega percent-encoded; um `%` solto
    // (URL malformada) lança e a resposta vira o HTML de sempre.
    caminho = decodeURIComponent(semQueryNemFragmento.slice(1))
  } catch {
    return null
  }

  return folhasServidas(ctx).get(caminho) ?? null
}

/**
 * ALLOWLIST de extensão servível → content-type — não uma tabela de
 * conveniência. Extensão que não está aqui NÃO é servida por esta rota (cai
 * no HTML carimbado de sempre), nunca vira `application/octet-stream`.
 *
 * Por quê lista fechada, e não "tudo que não reconheço vira octet-stream":
 * a pasta de um projeto pode ter `.env`, `.git/config`, chave privada, nota
 * solta — qualquer coisa que o usuário tenha largado ali. Sem lista fechada,
 * TUDO dentro da pasta do HTML fica legível por esta porta HTTP. O bind é só
 * `127.0.0.1`, não há CORS liberado, e desde a correção do review o `Host`
 * do HTTP e o `Origin` do WebSocket são validados (ver `ehHostLocal` e
 * `ehOrigemDoEditor`) — o que fecha o DNS rebinding que esta nota citava como
 * aberto. Nada entra na lista sem alguém decidir que entra.
 *
 * `json` SAIU da lista: `.json` não é renderizado por nada nesta página
 * (folha, imagem, fonte e script são), então servi-lo não fazia o projeto do
 * usuário abrir melhor — era vazamento puro. Uma sonda pediu
 * `service-account.json` da pasta e recebeu a credencial.
 *
 * `html`/`htm` FICAM: tirá-los faria o `showcase.html` do projeto real do
 * usuário ser BAIXADO pelo navegador em vez de navegado — regressão pior que
 * o risco que a remoção evitaria, já que o `Origin`/`Host` agora barram quem
 * tentaria usar essa origem de fora.
 */
const TIPO_POR_EXTENSAO: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
}

/**
 * Nomes de máquina que SÃO esta máquina. É a lista fechada contra a qual o
 * `Host` do HTTP e o `Origin` do WebSocket são conferidos.
 *
 * Por que isso importa: o servidor escuta em `127.0.0.1`, mas "escutar só no
 * loopback" NÃO impede que uma página de qualquer site alcance esta porta. No
 * DNS rebinding o atacante publica `evil.com` apontando para `127.0.0.1`; o
 * navegador da vítima abre `http://evil.com:PORTA`, o pedido chega aqui, e
 * daí em diante o script dele roda com a origem `http://evil.com:PORTA` — que
 * o navegador trata como a MESMA origem desta porta. De lá dava para ler
 * `/__zk/state` (o sha vivo) e abrir o WebSocket, que não conferia nada: com
 * o sha na mão, mensagens `patch` reais reescrevem os arquivos do usuário.
 *
 * O que barra o ataque é o nome: o navegador manda no `Host`/`Origin` o nome
 * que a vítima digitou (`evil.com`), nunca o IP para o qual ele resolveu. Um
 * nome que não está nesta lista é recusado.
 *
 * A PORTA não entra na conferência de `Host` de propósito: ela não distingue
 * atacante de dono (o atacante precisa usar esta mesma porta para chegar
 * aqui), e exigi-la recusaria um `Host: 127.0.0.1` legítimo de cliente que
 * omite a porta. Para o `Origin` do WebSocket a porta ENTRA — ali ela separa
 * esta página de outro servidor local qualquer que a vítima tenha aberto.
 */
const NOMES_DESTA_MAQUINA = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * O `Host` do pedido nomeia esta máquina? Sem cabeçalho `Host` (HTTP/1.0) a
 * resposta é `false`: todo navegador manda um, e recusar é mais barato que
 * adivinhar.
 */
function ehHostLocal(host: string | undefined): boolean {
  if (!host) return false
  // `[::1]:8080` → `[::1]`; `127.0.0.1:8080` → `127.0.0.1`.
  const semPorta = host.startsWith('[')
    ? host.slice(0, host.indexOf(']') + 1)
    : (host.split(':')[0] ?? '')
  return NOMES_DESTA_MAQUINA.has(semPorta.toLowerCase())
}

/**
 * O `Origin` do WebSocket é a página que ESTE servidor serviu? Aqui a porta
 * entra na conta: `http://localhost:3000` (outro servidor de desenvolvimento
 * aberto na mesma máquina) é uma origem diferente desta, e não tem por que
 * mandar `patch` nos arquivos do usuário.
 *
 * `Origin` AUSENTE é aceito: cliente que não é navegador (o `ws` do Node, um
 * `curl`) não manda o cabeçalho, e o ataque que esta guarda existe pra fechar
 * é o do navegador — que SEMPRE manda `Origin` no handshake de WebSocket.
 * Quem já roda um processo local arbitrário não precisa desta porta pra
 * reescrever os arquivos do usuário: ele os abre direto.
 */
function ehOrigemDoEditor(origin: string | undefined, porta: number): boolean {
  if (origin === undefined || origin === '') return true
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false                                  // `Origin: null` (sandbox) e lixo caem aqui
  }
  if (!NOMES_DESTA_MAQUINA.has(url.hostname.toLowerCase())) return false
  return url.port === String(porta)
}

/** Um arquivo estático encontrado, contido e na allowlist — pronto pra servir. */
interface ArquivoEstatico {
  caminho: string
  tipo: string
}

/**
 * Resolve a URL pedida contra a pasta do HTML e devolve o caminho REAL de um
 * arquivo ESTÁTICO do projeto (imagem, JS, fonte, `.css` avulso, um segundo
 * `.html`...) junto do content-type dele — ou `null`, e aí o pedido cai no
 * comportamento de sempre (o HTML carimbado).
 *
 * Antes disto, QUALQUER arquivo que não fosse uma folha `.css` registrada
 * recebia o HTML carimbado como resposta: o usuário abria o projeto e via a
 * própria logo quebrada — mesma classe de defeito que a rota de CSS já
 * corrigiu, e pela mesma razão (o navegador aplica um layout que não é o do
 * usuário, muda o que é clicável, muda onde ele acha que está mexendo).
 *
 * A contenção é a MESMA de `descobrirFontes` (`resolverCaminhoContido`, em
 * css-sources.ts) — lexical primeiro, depois real via `realpathSync`. Nenhuma
 * segunda implementação da regra: é ela quem decide qual arquivo do disco vai
 * pra rede, e duas cópias divergindo é a hora em que uma travessia passaria.
 *
 * `.css` que não é fonte descoberta (ex.: alcançado só por `@import` de
 * dentro de outra folha, que `descobrirFontes` não segue) cai aqui como
 * fallback: sem isto o Chrome recusava aplicá-lo (`octet-stream`/HTML não são
 * CSS) e a página abria sem aquela folha — o mesmo defeito que a rota de CSS
 * já tinha corrigido, reaberto por uma fresta. Isto NÃO substitui a rota de
 * folhas descobertas (`folhaDaUrl`, checada antes desta na função `serve`):
 * aquela serve do TEXTO QUE O CONTEXTO JÁ TEM, pra casar com a cascata e o
 * sha da sessão; esta lê direto do disco, só para o que a descoberta não vê.
 *
 * Nunca serve o próprio HTML EM EDIÇÃO por esta rota: ele tem tratamento
 * próprio (o carimbo, com overlay e `__ZK_RULES`) — os bytes crus não têm
 * nada disso, e o cliente perderia o zkId/script do editor. Um SEGUNDO
 * `.html` do projeto (`showcase.html` linkado do `index.html` em edição,
 * por exemplo) não é o arquivo em edição — passa por aqui normalmente, cru.
 */
function arquivoEstaticoDaUrl(ctx: DocContext, url: string | undefined): ArquivoEstatico | null {
  if (!ctx.arquivoHtml || url === undefined) return null

  const semQueryNemFragmento = url.replace(/[?#].*$/, '')
  if (!semQueryNemFragmento.startsWith('/')) return null

  let caminhoPedido: string
  try {
    // Mesma razão da rota de CSS: `%` solto (URL malformada) lança, e a
    // resposta vira o HTML de sempre.
    caminhoPedido = decodeURIComponent(semQueryNemFragmento.slice(1))
  } catch {
    return null
  }
  if (!caminhoPedido) return null // "/" — é a própria página, não um arquivo

  const pastaHtml = dirname(ctx.arquivoHtml)
  let pastaHtmlReal: string
  try {
    pastaHtmlReal = realpathSync(pastaHtml)
  } catch {
    return null
  }

  const alvo = resolve(pastaHtml, caminhoPedido)
  const resultado = resolverCaminhoContido(pastaHtml, pastaHtmlReal, alvo, new Map())
  if (!resultado.ok) return null
  if (resultado.caminho === ctx.arquivoHtml) return null // o próprio HTML EM EDIÇÃO — rota própria, não esta

  const tipo = TIPO_POR_EXTENSAO[extname(resultado.caminho).slice(1).toLowerCase()]
  if (!tipo) return null // extensão fora da allowlist — nunca servida por aqui

  return { caminho: resultado.caminho, tipo }
}

/**
 * Todos os arquivos que ESTA SESSÃO pode ter gravado: o HTML e cada folha
 * externa do documento. É a lista que "Ver alterações" compara — uma edição
 * que caiu inteira no `components.css` não encosta no HTML, e perguntar só
 * pelo HTML respondia "nenhuma alteração" sobre uma edição que está no disco.
 */
function arquivosDaSessao(ctx: DocContext): string[] {
  const arquivos: string[] = []
  if (ctx.arquivoHtml) arquivos.push(ctx.arquivoHtml)
  for (const fonte of ctx.fontes) {
    if (fonte.tipo === 'arquivo' && !arquivos.includes(fonte.arquivo)) arquivos.push(fonte.arquivo)
  }
  return arquivos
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
    // Primeira coisa, antes de qualquer rota: o pedido veio para o NOME desta
    // máquina? (ver `ehHostLocal`). Um `Host` de outro nome é um navegador
    // apontado pra cá por DNS rebinding — e a resposta dele não pode ser nem
    // o HTML carimbado, que já entrega `__ZK_RULES` e o caminho do arquivo.
    if (!ehHostLocal(req.headers.host)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('recusado: o ZARK Pincel só atende pedidos endereçados a 127.0.0.1 (ou localhost) desta máquina\n')
      return
    }

    if (req.url === '/__zk/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ sha: ctx.sha, file: arquivoEditado }))
      return
    }
    // As folhas EXTERNAS do documento, servidas como CSS de verdade. Sem
    // isto, o navegador pedia `/components.css`, recebia o HTML carimbado
    // como `text/html`, e em standards mode RECUSAVA aplicar: o usuário
    // editava clicando numa página sem estilo nenhum — outro layout, outros
    // alvos de clique — e o passo A+/A- escalava a notação do autor pelo
    // computado PADRÃO do navegador, gravando um número que ninguém pediu.
    const folha = folhaDaUrl(ctx, req.url)
    if (folha) {
      // Servido do TEXTO QUE O CONTEXTO JÁ TEM, não de uma releitura do
      // disco: é exatamente o mesmo conteúdo de que saíram `__ZK_RULES` e a
      // decisão de cascata que a página vai usar, e é ele que o sha da
      // sessão protege. Reler aqui abriria a chance de a folha na tela ser
      // uma versão e a do editor ser outra — e essa divergência é
      // precisamente o defeito que a ferramenta inteira existe pra evitar.
      // Toda gravação recarrega `ctx` (`load`), então "o que o contexto tem"
      // continua sendo o que está no disco depois de cada edição.
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' })
      res.end(folha.textoDoArquivo)
      return
    }

    // Qualquer outro arquivo do projeto NA ALLOWLIST: imagem, JS, fonte,
    // `.css` avulso, um segundo `.html`. Lido do disco (não de `ctx`, que só
    // guarda CSS descoberto) — a contenção e a allowlist já garantiram que
    // está dentro da pasta do HTML e é servível antes de chegar aqui.
    const estatico = arquivoEstaticoDaUrl(ctx, req.url)
    if (estatico) {
      try {
        const bytes = readFileSync(estatico.caminho)
        res.writeHead(200, { 'content-type': estatico.tipo, 'cache-control': 'no-store' })
        res.end(bytes)
        return
      } catch {
        // Sumiu entre a checagem e a leitura (corrida) — cai no
        // comportamento de sempre, nunca numa resposta quebrada.
      }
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

  // O handshake do WebSocket é um upgrade — ele NÃO passa pelo handler de
  // `createServer` acima, então a conferência precisa acontecer aqui também.
  // As duas juntas fecham a porta: `Host` recusa o pedido HTTP endereçado a
  // outro nome, `Origin` recusa a conexão aberta por uma página que não é a
  // que este servidor entregou. Sem elas, qualquer página capaz de rodar
  // script nesta origem (um `.html`/`.svg`/`.js` da própria pasta do usuário,
  // servidos pela rota estática) podia abrir este WebSocket e mandar `patch`
  // de verdade nos arquivos dele.
  const wss = new WebSocketServer({
    server: http,
    // Tipo escrito à mão porque `verifyClient` do `ws` chega sem inferência
    // aqui — `any` implícito é proibido nesta base, e o cabeçalho `Origin`
    // vem da rede: é fronteira, não detalhe.
    verifyClient: ({ origin, req }: { origin: string; secure: boolean; req: IncomingMessage }) =>
      ehHostLocal(req.headers.host) && ehOrigemDoEditor(origin, port),
  })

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
          // TODOS os arquivos da sessão, não só o HTML: desde que a gravação
          // passa a cair na folha certa, a edição pode viver inteira num
          // `.css` externo — e o diff do HTML sozinho respondia "nenhuma
          // alteração" logo depois de uma gravação que ESTÁ no disco.
          const arquivos = arquivosDaSessao(ctx)
          const bruto = diffSince(dir, arquivos, shaGitDaSessao)
          const nomes = arquivos.map(a => basename(a)).join(', ')
          const texto = bruto.trim() === ''
            ? `nenhuma alteração em ${nomes} desde que esta sessão começou.`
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

        // Um alvo POR ARQUIVO tocado pela edição original — desfazer uma
        // edição que caiu no `components.css` precisa regravar o
        // `components.css`, não o HTML que ela nem encostou.
        // O sha esperado vem do PRÓPRIO PASSO, nunca de `ctx.sha`. O
        // invariante que o desfazer de fato precisa é "o arquivo está
        // exatamente no estado que aquele passo produziu": pra desfazer, o
        // disco tem que estar em `passo.depois`; pra refazer, em
        // `passo.antes`. `ctx.sha` é estado global mutável, reescrito por
        // vários caminhos (inclusive pelo `catch` do PATCH, que recarrega o
        // arquivo no conflito) — confiar nele fazia o desfazer aceitar um
        // disco que o outro agente já tinha mexido e apagar o trabalho dele
        // dizendo `undo-ok`.
        const alvos: ArquivoParaGravar[] = passo.arquivos.map(a => ({
          arquivo: a.arquivo,
          conteudo: refazendo ? a.depois : a.antes,
          shaEsperado: sha256(refazendo ? a.antes : a.depois),
          // Identidade, nunca extensão: o HTML do documento é o arquivo que
          // `ctx.arquivoHtml` nomeia; qualquer outro arquivo do passo é uma
          // folha, e uma folha é validada como CSS inteiro.
          ehHtml: a.arquivo === ctx.arquivoHtml,
        }))
        let shaGravado: string
        try {
          // MESMO writeAllAtomic de todas as gravações: herda a trava de sha
          // por arquivo, o reparse do CSS e o todos-ou-nenhum. Nunca
          // writeFileSync direto aqui.
          const shas = writeAllAtomic(alvos)
          shaGravado = shas.get(ctx.arquivoHtml) ?? ctx.sha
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
            commitEdit(
              dir,
              passo.arquivos.map(a => a.arquivo),
              `pincel: ${refazendo ? 'refazer' : 'desfazer'} ${passo.descricao}`,
            )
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
        // Mesma trava, agora contra o DISCO e sobre todos os arquivos do
        // documento — ANTES de decidir qualquer coisa, e muito antes de
        // gravar. Lança `ShaConflictError`, que o `catch` lá embaixo já
        // traduz em `conflict` + recarregamento.
        conferirArquivosNoDisco(ctx)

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

        // TODOS os arquivos que a edição tocou — pode ser só o `.css` que
        // governa o elemento, só o HTML, ou os dois (a classe modificadora do
        // "só este"). Nada aqui presume que o HTML é um deles.
        const alterados = ed.arquivosAlterados()

        const paraGravar: ArquivoParaGravar[] = []
        const arquivosDoPasso: ArquivoDoPasso[] = []
        for (const [arquivo, conteudo] of alterados) {
          const original = arquivoDoDocumento(ctx, arquivo)
          // Arquivo cujo conteúdo novo é IDÊNTICO ao original fica de fora:
          // gravar o valor que já estava lá (mesma cor, mesmo px) produz um
          // `rename` que não muda byte nenhum e, pior, empilharia um passo de
          // desfazer com `antes === depois` — um Ctrl+Z que responde
          // `undo-ok` sem desfazer nada. É a mesma forma de defeito que já
          // saiu do `undo.ts`, e ela não pode voltar por esta porta.
          if (conteudo === original.texto) continue
          paraGravar.push({ arquivo, conteudo, shaEsperado: original.sha, ehHtml: arquivo === ctx.arquivoHtml })
          arquivosDoPasso.push({ arquivo, antes: original.texto, depois: conteudo })
        }

        if (paraGravar.length === 0) {
          // Nada a gravar: ou `execute` não escreveu em arquivo nenhum, ou
          // escreveu exatamente o que já estava lá. Nos dois casos responder
          // `ok` seria o "responde ok e não grava" que esta ferramenta existe
          // pra não fazer. Erro explícito, com o nível que produziu o nada.
          throw new Error(`a edição de nível ${d.level} não produziu mudança em nenhum arquivo`)
        }

        // A MESMA frase serve de mensagem de commit e de descrição do passo
        // de desfazer — duas versões do mesmo texto divergiriam.
        const descricao = msg.req.kind === 'text'
          ? `texto #${msg.req.zkId}`
          : `${msg.req.media ? `${msg.req.selector} @${msg.req.media}` : msg.req.selector} ${msg.req.prop}`

        const shasGravados = writeAllAtomic(paraGravar)
        // O sha que o cliente guarda é sempre o do HTML. Quando a edição caiu
        // inteira numa folha `.css`, o HTML não mudou — e o sha que ele já
        // tem continua valendo.
        const sha = shasGravados.get(ctx.arquivoHtml) ?? ctx.sha
        // Daqui pra baixo a edição JÁ ESTÁ NO DISCO: nada abaixo pode fazer
        // o cliente pensar que a edição falhou.
        pilha.registrar({ arquivos: arquivosDoPasso, descricao })

        // C9 (defeito 1): o servidor sabe exatamente o que acabou de
        // escrever — devolve isso pro cliente atualizar `__ZK_RULES`/o
        // governante da seleção atual. Sem isto, o cliente reusa o valor
        // declarado do CARREGAMENTO da página pra sempre, e o segundo A+/A-
        // (ou seta) recalcula a partir dele em vez do que acabou de ser
        // gravado — o ajuste converge pra um ponto fixo em vez de acumular.
        // No "só este" (nível 5), a regra afetada é a classe MODIFICADORA
        // nova (`.${d.className}`), não o seletor original — é nela que o
        // cliente precisa passar a resolver nos passos seguintes.
        //
        // `fonte` (a `ordem` da folha em que a escrita caiu) vai junto porque
        // o par seletor+media NÃO identifica a entrada de `__ZK_RULES`: com
        // `tokens.css` e `components.css` declarando o mesmo `.card`, existem
        // DUAS entradas com esse par, e o cliente atualizava a primeira — a
        // que o navegador ignora. O segundo A+ então recalculava a partir do
        // valor obsoleto (12px) contra o computado real (16px) e gravava
        // 15px: o usuário pediu para aumentar e o arquivo diminuiu.
        //
        // Calculado AQUI, antes do `load` que recarrega `ctx` lá embaixo: as
        // `Rule` de `d` pertencem ao contexto que produziu a decisão.
        let rule: { selector: string; media: string | null; value: string; fonte?: number } | undefined
        if (msg.req.kind === 'style') {
          const selector = d.kind === 'only-this' ? `.${d.className}` : msg.req.selector
          rule = { selector, media: msg.req.media, value: msg.req.value, fonte: fonteDaEscrita(ctx, msg.req, d) }
        }

        let avisoGit: string | undefined
        if (usarGit) {
          try {
            // UM commit, com todos os arquivos que esta edição REALMENTE
            // gravou (os idênticos ao original ficaram de fora acima).
            commitEdit(dir, paraGravar.map(a => a.arquivo), `pincel: ${descricao}`)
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
