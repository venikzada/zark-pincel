import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import * as CSSselect from 'css-select'
import postcss, { type Root, type Rule } from 'postcss'
import { descobrirFontes, type FonteDescoberta, type FolhaIgnorada } from './css-sources.js'

/** Uma folha de CSS editável (bloco `<style>` ou arquivo `.css` local). */
export interface FonteCss {
  tipo: 'inline' | 'arquivo'
  arquivo: string
  css: string
  base: number
  /**
   * Fim do CSS dentro do arquivo, em unidades de `String` — sempre
   * `base + css.length`, e é isso que ele promete. Para folha externa NÃO é o
   * tamanho em bytes que veio do `stat`: num `.css` acentuado os dois números
   * são diferentes, e quem for usar isto como limite de escrita precisa do
   * que casa com `slice`.
   */
  fim: number
  ordem: number
  root: Root
  /** sha do ARQUIVO inteiro onde esta fonte vive (não do trecho de CSS). */
  sha: string
  /** Texto integral do arquivo onde esta fonte vive. */
  textoDoArquivo: string
}

export interface DocContext {
  html: string
  doc: unknown
  sha: string // sha do HTML (inalterado)
  fontes: FonteCss[]
  ignoradas: FolhaIgnorada[]
  /**
   * @deprecated Derivado da PRIMEIRA fonte inline (bloco `<style>`) — o
   * mesmo bloco que `CSSselect.selectOne('style', doc)` devolvia antes de
   * `ctx.fontes` existir, byte a byte. Exige
   * que exista pelo menos uma — sem `<style>` no documento, `load()`/`index()`
   * lançam antes de este campo existir, mesmo que haja folhas `.css`
   * externas válidas em `fontes`. Existe só para a transição — os
   * consumidores que ainda não migraram para N fontes leem daqui. Sai
   * quando o último deles migrar.
   */
  css: string
  /** @deprecated Ver `css`. */
  root: Root
  /** @deprecated Ver `css`. */
  cssStart: number
}

interface NoDeStyle {
  name: string
  sourceCodeLocation?: {
    startTag: { startOffset: number; endOffset: number }
    endTag?: { startOffset: number }
  }
}

const mapaMotivo: Record<FolhaIgnorada['motivo'], string> = {
  remota: 'remota: não é um arquivo seu',
  'fora-da-pasta': 'fora da pasta do HTML',
  inexistente: 'arquivo não encontrado',
  ilegivel: 'não deu para ler ou não é CSS válido',
  'auto-referencia': 'aponta para o próprio HTML',
}

/**
 * Monta a mensagem de erro quando nenhuma fonte de CSS sobrou editável.
 * `externasSemInline` cobre o caso em que folhas `.css` locais foram
 * encontradas e são válidas, mas não há bloco `<style>` no documento — hoje
 * só a fonte inline pode ser a de compatibilidade, então mesmo com um `.css`
 * de verdade no disco o documento ainda é recusado.
 */
function mensagemSemFonte(
  rotulo: string,
  ignoradas: FolhaIgnorada[],
  externasSemInline: FonteDescoberta[] = [],
): string {
  const linhas = [
    `Nenhum CSS editável encontrado em ${rotulo}.`,
    'Procurei um bloco <style> e folhas .css locais.',
  ]
  if (ignoradas.length > 0) {
    linhas.push('Ignoradas:')
    for (const i of ignoradas) {
      linhas.push(`  - ${i.href} (${mapaMotivo[i.motivo]})`)
    }
  }
  if (externasSemInline.length > 0) {
    linhas.push('Encontradas, mas ainda não editáveis nesta versão (sem <style> no documento):')
    for (const f of externasSemInline) {
      linhas.push(`  - ${f.arquivo}`)
    }
  }
  return linhas.join('\n')
}

/** Só as fontes inline — usado por `index()`, que não tem arquivo em disco pra resolver `<link>`. */
function fontesInline(doc: unknown): FonteDescoberta[] {
  const nos = CSSselect.selectAll('style', doc as never) as unknown as NoDeStyle[]
  const ordenados = [...nos].sort((a, b) => {
    const oa = a.sourceCodeLocation?.startTag.startOffset ?? 0
    const ob = b.sourceCodeLocation?.startTag.startOffset ?? 0
    return oa - ob
  })

  const fontes: FonteDescoberta[] = []
  for (const no of ordenados) {
    const loc = no.sourceCodeLocation
    if (!loc?.endTag) continue // sem endTag: sem conteúdo delimitado no arquivo
    fontes.push({
      tipo: 'inline',
      arquivo: '', // sem arquivo em disco — index() nunca lê `arquivo` de uma fonte inline própria
      base: loc.startTag.endOffset,
      fim: loc.endTag.startOffset,
      ordem: fontes.length,
    })
  }
  return fontes
}

/**
 * Lê cada fonte descoberta e monta seu `FonteCss` (css recortado + root
 * parseado).
 *
 * Folha EXTERNA é lida e parseada dentro de um `try` PRÓPRIO, por folha: um
 * `.css` sem permissão, truncado, binário, ou que sumiu entre a descoberta e a
 * leitura vira `ignorada` com motivo `'ilegivel'` e o documento abre com as
 * outras folhas. É a regra da spec §5.2 ("uma folha faltando não deve impedir
 * de editar as outras") aplicada também à leitura, não só à descoberta — e é o
 * que impede que um `.css` momentaneamente truncado por outro agente derrube
 * `load()` e, com ele, o documento inteiro.
 *
 * Fonte INLINE fica de fora desse `try` DE PROPÓSITO: `<style>` com bloco não
 * fechado sempre lançou (era o único CSS que existia), e continuar lançando é
 * o comportamento idêntico ao de antes desta branch. Além disso, sem fonte
 * inline não há campo de compatibilidade possível — engolir o erro só trocaria
 * uma exceção clara por outra, pior.
 */
function construirFontes(
  descobertas: FonteDescoberta[],
  html: string,
  shaHtml: string,
): { fontes: FonteCss[]; ignoradas: FolhaIgnorada[] } {
  const cacheArquivos = new Map<string, { texto: string; sha: string }>()
  const fontes: FonteCss[] = []
  const ignoradas: FolhaIgnorada[] = []

  for (const f of descobertas) {
    if (f.tipo === 'inline') {
      // O próprio HTML já lido — nunca reler do disco pra fonte inline.
      const css = html.slice(f.base, f.fim)
      fontes.push({
        tipo: 'inline',
        arquivo: f.arquivo,
        css,
        base: f.base,
        fim: f.fim,
        ordem: f.ordem,
        root: postcss.parse(css),
        sha: shaHtml,
        textoDoArquivo: html,
      })
      continue
    }

    try {
      let texto: string
      let sha: string
      const emCache = cacheArquivos.get(f.arquivo)
      if (emCache) {
        texto = emCache.texto
        sha = emCache.sha
      } else {
        texto = readFileSync(f.arquivo, 'utf8')
        sha = createHash('sha256').update(texto).digest('hex')
        cacheArquivos.set(f.arquivo, { texto, sha })
      }

      // O `fim` que veio da descoberta é o tamanho em BYTES (`stat`); aqui já
      // existe o TEXTO, então o fim real é `texto.length` (unidades UTF-16).
      // Num `.css` acentuado — "/* configuração */" — os dois números são
      // diferentes, e é este que descreve o conteúdo.
      const fim = texto.length
      const css = texto.slice(f.base, fim)
      fontes.push({
        tipo: 'arquivo',
        arquivo: f.arquivo,
        css,
        base: f.base,
        fim,
        ordem: f.ordem,
        root: postcss.parse(css),
        sha,
        textoDoArquivo: texto,
      })
    } catch {
      ignoradas.push({ href: f.href ?? f.arquivo, motivo: 'ilegivel' })
    }
  }

  return { fontes, ignoradas }
}

/**
 * Fonte usada pelos campos de compatibilidade: sempre a PRIMEIRA fonte
 * inline. `montarContexto` garante que existe pelo menos uma antes de
 * chamar esta função — sem fonte inline, o documento é recusado bem antes
 * de chegar aqui, porque o resto do motor (Editor, findRule, etc.) ainda
 * monta o `MagicString`/faz `walkRules` só sobre `ctx.root`/`ctx.cssStart`,
 * que descrevem o HTML. Apontar essa compat pra uma fonte de arquivo faria
 * o motor escrever offsets do `.css` por cima do HTML — corrupção
 * silenciosa (é exatamente esse o bug que esta função existe pra evitar).
 *
 * PRIMEIRA, e não a última, porque o contrato desta branch é INÉRCIA: até
 * aqui a compat era `CSSselect.selectOne('style', doc)`, que devolve o
 * primeiro `<style>` do documento. Escolher "a que vence a cascata" é uma
 * mudança de comportamento deliberada, e ela pertence à parte 2, junto com o
 * tratamento de cascata de verdade. Com a última, um `<style>` dentro de um
 * `<svg>` inline (o que o Figma/Illustrator exporta) passaria a ser a folha
 * editada, escondendo as regras do `<head>` e anexando regra nova dentro do
 * `<svg>`.
 */
function fonteCompat(fontes: FonteCss[]): FonteCss {
  for (const f of fontes) {
    if (f.tipo === 'inline') return f
  }
  // montarContexto já garantiu uma fonte inline antes de chamar — não deveria acontecer.
  throw new Error('Fonte de compatibilidade sem bloco <style> — bug interno em montarContexto.')
}

function montarContexto(doc: unknown, html: string, descoberta: { fontes: FonteDescoberta[]; ignoradas: FolhaIgnorada[] }, rotulo: string): DocContext {
  const shaHtml = createHash('sha256').update(html).digest('hex')

  if (descoberta.fontes.length === 0) {
    throw new Error(mensagemSemFonte(rotulo, descoberta.ignoradas))
  }

  // A compat (ctx.css/ctx.root/ctx.cssStart) só pode descrever o HTML — o
  // resto do motor ainda escreve em cima dela como se fosse o único CSS.
  // Sem bloco <style>, mesmo com folhas .css válidas em ctx.fontes, o
  // documento continua sendo recusado (comportamento idêntico ao de antes
  // desta task: HTML sem <style> nunca foi editável).
  const temFonteInline = descoberta.fontes.some(f => f.tipo === 'inline')
  if (!temFonteInline) {
    const externas = descoberta.fontes.filter(f => f.tipo === 'arquivo')
    throw new Error(mensagemSemFonte(rotulo, descoberta.ignoradas, externas))
  }

  const { fontes, ignoradas: ilegiveis } = construirFontes(descoberta.fontes, html, shaHtml)
  const compat = fonteCompat(fontes)

  return {
    html,
    doc,
    sha: shaHtml,
    fontes,
    ignoradas: [...descoberta.ignoradas, ...ilegiveis],
    css: compat.css,
    root: compat.root,
    cssStart: compat.base,
  }
}

/** Lê o arquivo e monta o índice de HTML e CSS com offsets de origem, sobre todas as folhas do documento. */
export function load(file: string): DocContext {
  const html = readFileSync(file, 'utf8')
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  const descoberta = descobrirFontes(doc, html, file)
  return montarContexto(doc, html, descoberta, basename(file))
}

/**
 * Mesma coisa, a partir do texto — usado pelo watcher e pelos testes.
 * Sem arquivo em disco, produz um contexto só com as fontes inline (`<link>`
 * não tem pasta contra a qual resolver).
 */
export function index(html: string): DocContext {
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  const descoberta = { fontes: fontesInline(doc), ignoradas: [] as FolhaIgnorada[] }
  return montarContexto(doc, html, descoberta, 'HTML fornecido')
}

/** Offset absoluto DENTRO DO ARQUIVO da fonte. */
export function abs(fonte: FonteCss, cssOffset: number): number
/** @deprecated Use `abs(fonte, cssOffset)`. Continua funcionando sobre a fonte derivada por compatibilidade. */
export function abs(ctx: DocContext, cssOffset: number): number
export function abs(x: FonteCss | DocContext, cssOffset: number): number {
  if ('fontes' in x) {
    return x.cssStart + cssOffset
  }
  return x.base + cssOffset
}

/** A fonte a que uma regra pertence — comparação de identidade de `root`, nunca de caminho de arquivo. */
export function fonteDaRegra(ctx: DocContext, rule: Rule): FonteCss | null {
  const root = rule.root()
  return ctx.fontes.find(f => f.root === root) ?? null
}
