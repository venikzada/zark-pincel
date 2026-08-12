import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import * as parse5 from 'parse5'
import { adapter as h2 } from 'parse5-htmlparser2-tree-adapter'
import * as CSSselect from 'css-select'
import postcss, { type Root, type Rule } from 'postcss'
import { descobrirFontes, estaDentroDeSvg, type FonteDescoberta, type FolhaIgnorada, type FolhaVigiada, type NoComPai } from './css-sources.js'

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
  /**
   * Fonte inline que vive dentro de um `<svg>` — ver `estaDentroDeSvg` em
   * css-sources.ts. Editável como qualquer outra; só não recebe regra NOVA
   * (`folhaParaRegraNova`).
   */
  dentroDeSvg: boolean
  /** sha do ARQUIVO inteiro onde esta fonte vive (não do trecho de CSS). */
  sha: string
  /** Texto integral do arquivo onde esta fonte vive. */
  textoDoArquivo: string
}

export interface DocContext {
  html: string
  doc: unknown
  sha: string // sha do HTML (inalterado)
  /**
   * Caminho REAL do arquivo HTML em edição — o mesmo `arquivo` que uma fonte
   * inline (`<style>`) deste documento carrega. É a chave do `MagicString` do
   * HTML no `Editor` e o que diz a `serve.ts` qual dos arquivos gravados é o
   * HTML (o único cujo sha o cliente conhece). Vazio no contexto montado por
   * `index()`, que não tem arquivo em disco.
   *
   * Existe porque o HTML deixou de ser sinônimo de "onde o CSS mora": um
   * documento cujo CSS vive todo em `.css` externo não tem NENHUMA fonte
   * inline, e ainda assim é nele que a classe modificadora do "só este" e a
   * edição de texto precisam ser gravadas.
   */
  arquivoHtml: string
  fontes: FonteCss[]
  ignoradas: FolhaIgnorada[]
  /**
   * As folhas que NÃO foram carregadas mas cujo caminho conhecemos, com o
   * estado de existência do carregamento — a trava de gravação confere este
   * estado junto com os shas. Ver `FolhaVigiada`, em css-sources.ts.
   */
  vigiadas: FolhaVigiada[]
}

interface NoDeStyle extends NoComPai {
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
  'nao-e-para-tela': 'não vale para a tela (o media do <link>/<style> não é screen nem all)',
}

/** Monta a mensagem de erro quando nenhuma fonte de CSS sobrou editável. */
function mensagemSemFonte(rotulo: string, ignoradas: FolhaIgnorada[]): string {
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
  return linhas.join('\n')
}

/**
 * Só as fontes inline — usado por `index()`, que não tem arquivo em disco pra
 * resolver `<link>`.
 *
 * NÃO filtra por `media` (ao contrário de `descobrirFontes`, o caminho de
 * produção): quem também depende desta função é `blocosDeStyle`, que existe
 * pra VALIDAR o CSS de um HTML antes de gravá-lo — e um `<style media="print">`
 * quebrado quebra o arquivo do usuário do mesmo jeito. Validar é olhar todos
 * os blocos; editar é que precisa olhar só os da tela.
 */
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
      dentroDeSvg: estaDentroDeSvg(no),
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
): { fontes: FonteCss[]; ignoradas: FolhaIgnorada[]; vigiadas: FolhaVigiada[] } {
  const cacheArquivos = new Map<string, { texto: string; sha: string }>()
  const fontes: FonteCss[] = []
  const ignoradas: FolhaIgnorada[] = []
  const vigiadas: FolhaVigiada[] = []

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
        dentroDeSvg: f.dentroDeSvg,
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
        dentroDeSvg: f.dentroDeSvg,
        root: postcss.parse(css),
        sha,
        textoDoArquivo: texto,
      })
    } catch {
      ignoradas.push({ href: f.href ?? f.arquivo, motivo: 'ilegivel' })
      // Ilegível não é sinônimo de ausente: pode ser permissão (existe) ou o
      // arquivo ter sumido na corrida (não existe). É o estado de AGORA que a
      // trava de gravação vai comparar depois — ver `FolhaVigiada`.
      vigiadas.push({ arquivo: f.arquivo, existe: existsSync(f.arquivo) })
    }
  }

  return { fontes, ignoradas, vigiadas }
}

function montarContexto(
  doc: unknown,
  html: string,
  arquivoHtml: string,
  descoberta: { fontes: FonteDescoberta[]; ignoradas: FolhaIgnorada[]; vigiadas: FolhaVigiada[] },
  rotulo: string,
): DocContext {
  const shaHtml = createHash('sha256').update(html).digest('hex')

  if (descoberta.fontes.length === 0) {
    throw new Error(mensagemSemFonte(rotulo, descoberta.ignoradas))
  }

  const { fontes, ignoradas: ilegiveis, vigiadas: vigiadasDaLeitura } = construirFontes(descoberta.fontes, html, shaHtml)

  return {
    html,
    doc,
    sha: shaHtml,
    arquivoHtml,
    fontes,
    ignoradas: [...descoberta.ignoradas, ...ilegiveis],
    vigiadas: [...descoberta.vigiadas, ...vigiadasDaLeitura],
  }
}

/**
 * Caminho REAL do HTML — a mesma resolução que `descobrirFontes` faz para
 * carimbar `arquivo` na fonte inline. Precisa ser IDÊNTICA às duas, senão o
 * `Editor` abriria dois `MagicString` para o mesmo arquivo (um pela fonte
 * inline, outro pelo `arquivoHtml`) e a segunda gravação perderia a primeira.
 */
function caminhoRealDoHtml(file: string): string {
  try {
    return realpathSync(file)
  } catch {
    return file
  }
}

/** Lê o arquivo e monta o índice de HTML e CSS com offsets de origem, sobre todas as folhas do documento. */
export function load(file: string): DocContext {
  const html = readFileSync(file, 'utf8')
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  const descoberta = descobrirFontes(doc, html, file)
  return montarContexto(doc, html, caminhoRealDoHtml(file), descoberta, basename(file))
}

/**
 * Mesma coisa, a partir do texto — usado pelo watcher e pelos testes.
 * Sem arquivo em disco, produz um contexto só com as fontes inline (`<link>`
 * não tem pasta contra a qual resolver), e `arquivoHtml` fica vazio — o mesmo
 * `arquivo` vazio que as fontes inline daqui carregam.
 */
export function index(html: string): DocContext {
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  const descoberta = {
    fontes: fontesInline(doc),
    ignoradas: [] as FolhaIgnorada[],
    // Sem arquivo em disco não há `<link>` resolvido — logo, nenhuma folha
    // externa cuja existência valha vigiar.
    vigiadas: [] as FolhaVigiada[],
  }
  return montarContexto(doc, html, '', descoberta, 'HTML fornecido')
}

/**
 * O CSS de cada bloco `<style>` de um HTML, na ordem do documento — sem
 * exigir que exista algum. Serve a quem só precisa VALIDAR o CSS de um HTML
 * que ainda não é um documento carregado (`write.ts`, antes de gravar): um
 * HTML cujo CSS mora todo em `.css` externo tem zero blocos, e isso deixou de
 * ser motivo para recusa.
 */
export function blocosDeStyle(html: string): string[] {
  const doc = parse5.parse(html, { treeAdapter: h2, sourceCodeLocationInfo: true })
  return fontesInline(doc).map(f => html.slice(f.base, f.fim))
}

/** O texto e o sha ORIGINAIS (do carregamento) de um arquivo deste documento. */
export interface ArquivoDoDocumento {
  texto: string
  sha: string
}

/**
 * O que o disco precisa ter para que uma gravação neste arquivo seja segura,
 * e o texto contra o qual desfazer. Para o próprio HTML vem de `ctx.html`/
 * `ctx.sha` (o sha que o cliente conhece); para uma folha, do arquivo dela
 * lido no carregamento. Lança para arquivo que não pertence ao documento —
 * gravar num arquivo sem sha conhecido seria gravar sem trava nenhuma.
 */
export function arquivoDoDocumento(ctx: DocContext, arquivo: string): ArquivoDoDocumento {
  if (arquivo === ctx.arquivoHtml) return { texto: ctx.html, sha: ctx.sha }
  const fonte = ctx.fontes.find(f => f.arquivo === arquivo)
  if (!fonte) throw new Error(`${arquivo} não é um arquivo deste documento — sem sha para conferir`)
  return { texto: fonte.textoDoArquivo, sha: fonte.sha }
}

/** Offset absoluto DENTRO DO ARQUIVO da fonte. */
export function abs(fonte: FonteCss, cssOffset: number): number {
  return fonte.base + cssOffset
}

/** A fonte a que uma regra pertence — comparação de identidade de `root`, nunca de caminho de arquivo. */
export function fonteDaRegra(ctx: DocContext, rule: Rule): FonteCss | null {
  const root = rule.root()
  return ctx.fontes.find(f => f.root === root) ?? null
}
