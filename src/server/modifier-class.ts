import type { DocContext } from './load.js'
import { elementoPorZkId } from './zkid.js'

/**
 * Sufixo que identifica uma classe modificadora NOSSA (criada por um "só
 * este" anterior): sempre termina em `--zk<id>`, onde `<id>` é o mesmo
 * `data-zk-id` do elemento que ela modifica — por isso o sufixo nunca colide
 * entre elementos diferentes, mesmo que dois compartilhem a mesma classe
 * base do autor.
 */
const SUFIXO_MODIFICADORA = /--zk\d+$/

/**
 * Classe modificadora que o elemento `zkId` JÁ tem, de uma edição "só este"
 * anterior — `null` se nenhuma. Lida direto do HTML em disco (via
 * `ElementoCarimbavel.attribs`), não do que o seletor recebido agora diz —
 * é o que permite reaproveitar a classe mesmo depois de a página recarregar
 * e o seletor que o cliente calcula (`seletorDe`) passar a incluir a própria
 * classe modificadora (ela não é filtrada por `CLASSES_INTERNAS`, que só
 * ignora classes `zk-*`).
 */
export function classeModificadoraExistente(ctx: DocContext, zkId: number): string | null {
  const el = elementoPorZkId(ctx, zkId)
  const classes = (el?.attribs?.class ?? '').split(/\s+/).filter(Boolean)
  return classes.find(c => SUFIXO_MODIFICADORA.test(c)) ?? null
}

/** Base legível derivada do seletor do autor: só letras, dígitos e hífen sobrevivem. */
function baseDoSeletor(selector: string): string {
  const limpo = selector.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return limpo || 'zk'
}

/**
 * Nome ESTÁVEL da classe modificadora para o elemento `zkId`: reaproveita a
 * que já existe (edição "só este" anterior no MESMO elemento) em vez de
 * criar uma segunda; sem nenhuma prévia, deriva um nome novo e legível do
 * seletor que governa hoje (ex.: `.section-title` + zkId 2 => `section-title--zk2`).
 */
export function modifierClassNameFor(
  ctx: DocContext,
  selector: string,
  zkId: number,
): { className: string; reused: boolean } {
  const existente = classeModificadoraExistente(ctx, zkId)
  if (existente) return { className: existente, reused: true }
  return { className: `${baseDoSeletor(selector)}--zk${zkId}`, reused: false }
}
