/**
 * Grava a fila de pedidos do handoff pra IA: um JSON por pedido em
 * `.zark-pincel/pedidos/`, mais uma linha ACRESCENTADA (nunca sobrescrita) em
 * `.zark-pincel/pendentes.md`. É o lado servidor do que `handoff.ts` coleta
 * no cliente — e é aqui que entram os dois campos que ninguém mais tem: a
 * LINHA REAL do elemento no arquivo fonte E o HTML-NO-FONTE em si (nunca o
 * `outerHTML` do DOM vivo — ver `htmlDoFonte` abaixo pro porquê), ambos
 * resolvidos via o mesmo índice de `parse5` que `zkid.ts` já usa para achar
 * o elemento carimbado.
 */
import { existsSync, mkdirSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DocContext } from './load.js'
import { elementoPorZkId } from './zkid.js'
import type { ContextoElemento } from '../client/handoff.js'

/**
 * Forma mínima, ESTRUTURAL, de um nó da árvore que `parse5-htmlparser2-tree-adapter`
 * produz — deliberadamente mais larga que `ElementoCarimbavel`/`NoDeTexto`
 * (ambos de `zkid.ts`) pra que os dois sejam aceitos aqui sem cast: só o que
 * este módulo precisa pra andar por `prev`/`next` até o irmão ELEMENTO mais
 * próximo, e fatiar o arquivo pelas suas `sourceCodeLocation`s.
 */
interface NoNavegavel {
  type?: string
  prev?: NoNavegavel | null
  next?: NoNavegavel | null
  sourceCodeLocation?: {
    startOffset?: number
    endOffset?: number
    startTag?: { startOffset: number; endOffset: number }
    endTag?: { startOffset: number; endOffset: number }
  }
}

export interface ResultadoGravacao {
  /** Caminho relativo ao diretório do projeto (`.zark-pincel/pedidos/...json`). */
  arquivo: string
  /** Linha pronta pra colar no chat: o pedido em português + referência ao JSON. */
  linha: string
}

/**
 * O registro completo gravado no JSON do pedido: o contexto de RUNTIME que o
 * cliente coletou (`ContextoElemento`, ver handoff.ts) mais o HTML-NO-FONTE
 * que só o servidor pode produzir. Nomes deliberadamente DIFERENTES dos
 * campos de runtime — `htmlNoFonte`/`htmlVizinhosNoFonte` deixam explícito
 * pra IA que isto é MARCAÇÃO do arquivo, nunca `outerHTML` do DOM (que
 * carrega carimbo, preview inline e atributos postos por script da página).
 */
export interface ContextoComFonte extends ContextoElemento {
  /** Fatia exata do arquivo fonte para o elemento, truncada (ver L_HTML). Byte a byte igual ao arquivo — nunca reconstruída. */
  htmlNoFonte: string
  /** Irmão anterior e seguinte NO FONTE, resumidos e truncados (ver L_VIZ). */
  htmlVizinhosNoFonte: string
}

// Limites por campo — evitam estourar o contexto da IA com um payload
// gigante (um elemento com HTML profundo, ou muitos irmãos grandes). Mesmos
// valores de antes da correção (quando estes campos ainda viviam no cliente).
const L_HTML = 1500
const L_VIZ = 400

/**
 * Trunca preservando HTML "razoável": nunca corta no meio de uma tag aberta
 * (se o `<` mais recente não tem `>` depois dele dentro do corte, recua até
 * esse `<`). A marca `…` deixa explícito que o campo foi cortado — nunca um
 * corte silencioso.
 */
function truncar(texto: string, limite: number): string {
  if (texto.length <= limite) return texto
  let corte = texto.slice(0, limite)
  const ultimoAbre = corte.lastIndexOf('<')
  const ultimoFecha = corte.lastIndexOf('>')
  if (ultimoAbre > ultimoFecha) corte = corte.slice(0, ultimoAbre)
  return `${corte}…`
}

/** `true` se o nó é um ELEMENTO (tag/script/style) — nunca texto ou comentário. Mesmo filtro que `previousElementSibling`/`nextElementSibling` aplicam no DOM real. */
function ehNoDeElemento(no: NoNavegavel | null | undefined): no is NoNavegavel {
  return !!no && (no.type === 'tag' || no.type === 'script' || no.type === 'style')
}

/** Anda por `prev`/`next` a partir de `no`, pulando texto/comentário, até achar o próximo ELEMENTO — ou `null` se não houver nenhum. */
function irmaoElemento(no: NoNavegavel, direcao: 'prev' | 'next'): NoNavegavel | null {
  let atual: NoNavegavel | null | undefined = no[direcao]
  while (atual && !ehNoDeElemento(atual)) atual = atual[direcao]
  return atual ?? null
}

/** Início/fim do elemento no arquivo: `startTag.startOffset`..`endTag.endOffset` quando há tag de fechamento no fonte, senão o `startOffset`..`endOffset` do elemento inteiro (ex.: `<img>`, void element sem fechamento). `null` se a localização não tiver nem um nem outro par completo. */
function limitesDoElemento(loc: NonNullable<NoNavegavel['sourceCodeLocation']>): [number, number] | null {
  const inicio = loc.startTag?.startOffset ?? loc.startOffset
  const fim = loc.endTag?.endOffset ?? loc.endOffset
  if (inicio === undefined || fim === undefined) return null
  return [inicio, fim]
}

/** Fatia `html` entre o início e o fim do elemento (ver `limitesDoElemento`). */
function fatiaFonte(html: string, loc: NonNullable<NoNavegavel['sourceCodeLocation']>): string | null {
  const limites = limitesDoElemento(loc)
  return limites ? html.slice(limites[0], limites[1]) : null
}

function resumoVizinho(html: string, no: NoNavegavel | null, rotulo: string): string | null {
  if (!no?.sourceCodeLocation) return null
  const fatia = fatiaFonte(html, no.sourceCodeLocation)
  return fatia === null ? null : `${rotulo}: ${truncar(fatia, L_VIZ)}`
}

/**
 * Produz `htmlNoFonte`/`htmlVizinhosNoFonte` do elemento `zkId`, fatiando o
 * ARQUIVO (nunca o DOM) via `sourceCodeLocation` — a mesma fonte de verdade
 * que `linhaDoElemento` usa. `null` quando o zkId não corresponde a nenhum
 * elemento carimbável (mesmo caso de `linhaDoElemento`).
 */
export function htmlDoFonte(ctx: DocContext, zkId: number): { htmlNoFonte: string; htmlVizinhosNoFonte: string } | null {
  const el = elementoPorZkId(ctx, zkId)
  if (!el?.sourceCodeLocation) return null

  const fatia = fatiaFonte(ctx.html, el.sourceCodeLocation)
  if (fatia === null) return null
  const htmlNoFonte = truncar(fatia, L_HTML)

  const anterior = resumoVizinho(ctx.html, irmaoElemento(el, 'prev'), 'anterior')
  const seguinte = resumoVizinho(ctx.html, irmaoElemento(el, 'next'), 'seguinte')
  const htmlVizinhosNoFonte = [anterior, seguinte].filter((v): v is string => v !== null).join(' · ') || '(nenhum irmão)'

  return { htmlNoFonte, htmlVizinhosNoFonte }
}

/**
 * Linha (1-based) onde o elemento carimbado `zkId` começa no arquivo fonte —
 * `null` se o zkId não corresponde a nenhum elemento carimbável. É o campo
 * que nem o stagewise (`codeMetadata` sempre `[]`) nem o ClickDeck (sem
 * âncora nenhuma no fonte) têm.
 */
export function linhaDoElemento(ctx: DocContext, zkId: number): number | null {
  const el = elementoPorZkId(ctx, zkId)
  const offset = el?.sourceCodeLocation?.startTag?.startOffset
  if (offset === undefined) return null

  let linha = 1
  for (let i = 0; i < offset; i++) if (ctx.html[i] === '\n') linha++
  return linha
}

const CARACTERES_PROIBIDOS_EM_NOME = /[^a-zA-Z0-9_-]+/g

/** Saneia um pedaço de texto pra virar parte segura de nome de arquivo — nunca deixa `/`, `..` ou qualquer caractere de caminho escapar do diretório de pedidos. */
function sanear(texto: string): string {
  const limpo = texto.replace(CARACTERES_PROIBIDOS_EM_NOME, '-').replace(/^-+|-+$/g, '')
  return limpo.slice(0, 40) || 'x'
}

function tagDoElemento(ctx: ContextoComFonte): string {
  const m = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(ctx.htmlNoFonte)
  return m?.[1] ?? 'el'
}

function identificadorDoElemento(ctx: ContextoComFonte): string {
  const semPrefixo = ctx.seletor.replace(/^[.#]/, '')
  return semPrefixo || `zk${ctx.zkId}`
}

/** Nome legível e ÚNICO dentro de `pastaPedidos` — nunca sobrescreve um pedido anterior com o mesmo elemento. */
function nomeUnico(pastaPedidos: string, base: string): string {
  let nome = `${base}.json`
  let sufixo = 2
  while (existsSync(join(pastaPedidos, nome))) {
    nome = `${base}-${sufixo}.json`
    sufixo++
  }
  return nome
}

/** Acrescenta `.zark-pincel/` ao `.gitignore` do PROJETO DO CLIENTE, criando o arquivo se preciso, sem duplicar a linha. */
function garantirGitignore(dir: string): void {
  const caminho = join(dir, '.gitignore')
  const linhaAlvo = '.zark-pincel/'
  const atual = existsSync(caminho) ? readFileSync(caminho, 'utf8') : ''
  if (atual.split('\n').some(l => l.trim() === linhaAlvo)) return

  const separador = atual.length > 0 && !atual.endsWith('\n') ? '\n' : ''
  writeFileSync(caminho, `${atual}${separador}${linhaAlvo}\n`, 'utf8')
}

/**
 * Grava um pedido: JSON legível em `.zark-pincel/pedidos/<tag>_<id>.json`
 * (nome saneado — nunca escapa do diretório) + entrada ACRESCENTADA em
 * `.zark-pincel/pendentes.md` + `.zark-pincel/` garantido no `.gitignore` do
 * projeto. `linhaNoArquivo` e `ctx.htmlNoFonte`/`ctx.htmlVizinhosNoFonte` são
 * resolvidos por quem chama (via `linhaDoElemento`/`htmlDoFonte`, a partir do
 * `DocContext` carregado) — este módulo só grava o que recebe, sem reabrir o
 * arquivo fonte sozinho.
 */
export function gravarPedido(
  dir: string,
  ctx: ContextoComFonte,
  pedido: string,
  linhaNoArquivo: number | null,
): ResultadoGravacao {
  const pastaZk = join(dir, '.zark-pincel')
  const pastaPedidos = join(pastaZk, 'pedidos')
  mkdirSync(pastaPedidos, { recursive: true })

  const base = `${sanear(tagDoElemento(ctx))}_${sanear(identificadorDoElemento(ctx))}`
  const nome = nomeUnico(pastaPedidos, base)
  const caminhoRelativo = `.zark-pincel/pedidos/${nome}`

  const registro = { ...ctx, pedido, linhaNoArquivo, criadoEm: new Date().toISOString() }
  writeFileSync(join(pastaPedidos, nome), JSON.stringify(registro, null, 2), 'utf8')

  const entrada = `- ${new Date().toISOString()} — ${pedido} — [${caminhoRelativo}](${caminhoRelativo})\n`
  appendFileSync(join(pastaZk, 'pendentes.md'), entrada, 'utf8')

  garantirGitignore(dir)

  return { arquivo: caminhoRelativo, linha: `${pedido} [](${caminhoRelativo})` }
}
