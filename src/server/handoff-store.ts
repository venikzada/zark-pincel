/**
 * Grava a fila de pedidos do handoff pra IA: um JSON por pedido em
 * `.zark-pincel/pedidos/`, mais uma linha ACRESCENTADA (nunca sobrescrita) em
 * `.zark-pincel/pendentes.md`. É o lado servidor do que `handoff.ts` coleta
 * no cliente — e é aqui que entra o campo que ninguém mais tem: a LINHA REAL
 * do elemento no arquivo fonte, resolvida via o mesmo índice de `parse5` que
 * `zkid.ts` já usa para achar o elemento carimbado.
 */
import { existsSync, mkdirSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DocContext } from './load.js'
import { elementoPorZkId } from './zkid.js'
import type { ContextoElemento } from '../client/handoff.js'

export interface ResultadoGravacao {
  /** Caminho relativo ao diretório do projeto (`.zark-pincel/pedidos/...json`). */
  arquivo: string
  /** Linha pronta pra colar no chat: o pedido em português + referência ao JSON. */
  linha: string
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

function tagDoElemento(ctx: ContextoElemento): string {
  const m = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(ctx.html)
  return m?.[1] ?? 'el'
}

function identificadorDoElemento(ctx: ContextoElemento): string {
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
 * projeto. `linhaNoArquivo` é resolvido por quem chama (via
 * `linhaDoElemento`, a partir do `DocContext` carregado) — este módulo só
 * grava o que recebe, sem reabrir o arquivo fonte sozinho.
 */
export function gravarPedido(
  dir: string,
  ctx: ContextoElemento,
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
