import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import * as CSSselect from 'css-select'

/**
 * Forma mínima de `<style>`/`<link>` como o parse5 (via
 * parse5-htmlparser2-tree-adapter) entrega — mesmo padrão de `zkid.ts`:
 * atributos já resolvidos (`attribs`) e localização de origem do parse5.
 */
/**
 * Forma mínima "um nó com pai" — o bastante para caminhar até a raiz. Existe
 * separada de `NoDeFolha` porque `load.ts` tem a própria forma de `<style>` e
 * precisa da MESMA pergunta ("estou dentro de um `<svg>`?") sem duplicar a
 * resposta.
 */
export interface NoComPai {
  name?: string
  parent?: NoComPai | null
}

interface NoDeFolha extends NoComPai {
  name: string
  attribs?: Record<string, string>
  sourceCodeLocation?: {
    startTag: { startOffset: number; endOffset: number }
    endTag?: { startOffset: number }
  }
}

/**
 * O `<style>` está DENTRO de um `<svg>`. SVG exportado do Figma/Illustrator
 * carrega o próprio `<style>` com as classes do desenho, e ele costuma ser o
 * ÚLTIMO do documento em ordem — exatamente o critério que escolhe quem recebe
 * uma regra nova. Sem esta marca, uma regra de nível 3 nasceria dentro do
 * gráfico: o CSS de um SVG vale só para aquele SVG, então a regra não teria
 * efeito nenhum na página e a ferramenta responderia `ok` mesmo assim.
 */
export function estaDentroDeSvg(no: NoComPai): boolean {
  let atual = no.parent
  while (atual) {
    if (atual.name === 'svg') return true
    atual = atual.parent
  }
  return false
}

export interface FonteDescoberta {
  tipo: 'inline' | 'arquivo'
  /**
   * Caminho ABSOLUTO e REAL (pós-`realpathSync`) do arquivo que contém o
   * CSS (o próprio HTML, se inline) — nunca o caminho de um symlink que
   * aponte pra ele. Quem grava depois faz `rename` atômico sobre este
   * caminho; gravar sobre um symlink o substituiria por um arquivo comum,
   * destruindo a organização do projeto do usuário numa edição de cor.
   */
  arquivo: string
  /**
   * O `href` como estava escrito no documento — só para folha externa, e só
   * para relatar ao usuário (é o que ele reconhece no HTML dele). Nunca usado
   * para abrir arquivo: quem abre usa `arquivo`, que já é o caminho real.
   */
  href?: string
  /** Offset onde o CSS começa DENTRO desse arquivo. Sempre 0 para folha externa. */
  base: number
  /**
   * Fim do CSS dentro do arquivo, em unidades de `String` (UTF-16) — é assim
   * que `load.ts` fatia o texto.
   *
   * Para folha INLINE vem de `sourceCodeLocation`, então é exato.
   *
   * Para folha EXTERNA aqui só dá pra saber o tamanho em BYTES (`stat`), que
   * num arquivo acentuado é MAIOR que o número de unidades UTF-16 — por isso
   * este valor é apenas um TETO. Quem lê o arquivo (`construirFontes`, em
   * `load.ts`) recalcula o fim real como `texto.length` depois da leitura, e
   * é esse número que descreve o conteúdo.
   */
  fim: number
  /** Posição no documento — decide quem vence empate de especificidade. */
  ordem: number
  /**
   * Fonte inline que vive dentro de um `<svg>` (ver `estaDentroDeSvg`). Ela
   * continua sendo lida e editável — uma regra que JÁ existe lá é a regra que
   * governa o desenho, e mudá-la funciona. O que ela não pode é RECEBER regra
   * nova (ver `folhaParaRegraNova`). Sempre `false` para folha externa.
   */
  dentroDeSvg: boolean
}

export interface FolhaIgnorada {
  href: string
  /**
   * `ilegivel` é decidido depois, na LEITURA (`load.ts`): arquivo existe e
   * está dentro da pasta, mas não abriu (permissão, sumiu na corrida) ou não
   * é CSS válido (truncado, binário, `.less`). Não nasce aqui — a descoberta
   * não lê conteúdo.
   */
  motivo: 'remota' | 'fora-da-pasta' | 'inexistente' | 'ilegivel' | 'auto-referencia'
}

export interface Descoberta {
  fontes: FonteDescoberta[]
  ignoradas: FolhaIgnorada[]
}

/** Esquema explícito (http:, https:, data:, file:...) ou protocol-relative (//). */
const ESQUEMA_REMOTO = /^([a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/

/**
 * `realpathSync` resolve symlinks mas NÃO canoniza caixa: em macOS/Windows
 * (sistemas de arquivos case-insensitive e case-preserving), pedir o caminho
 * com a caixa errada (`tokens.css` quando o disco tem `Tokens.css`) devolve
 * esse mesmo caminho errado de volta — sem erro. Gravar em cima disso faz o
 * `rename` da escrita atômica RENOMEAR o arquivo do usuário, e a página
 * quebra assim que o projeto for pra um deploy Linux (case-sensitive).
 *
 * `readdirSync` da pasta é a única forma confiável de saber o nome real: ele
 * lista os arquivos como o sistema operacional os enxerga, caixa incluída.
 *
 * `cacheDiretorios` evita listar a MESMA pasta uma vez por `<link>`: um
 * projeto com vários `<link>` na mesma pasta de assets faria uma
 * `readdirSync` por link em vez de uma por pasta. `null` no cache marca
 * "pasta ilegível" (evita repetir o `try`/`catch` fracassado também).
 */
function nomeRealDoArquivo(caminho: string, cacheDiretorios: Map<string, string[] | null>): string {
  const pasta = dirname(caminho)
  const nomeAlvo = basename(caminho)

  let entradas = cacheDiretorios.get(pasta)
  if (entradas === undefined) {
    try {
      entradas = readdirSync(pasta)
    } catch {
      // Pasta sumiu ou ficou ilegível entre o `stat` e agora — mantém o
      // caminho que já temos; a leitura de verdade (load.ts) lida com isso.
      entradas = null
    }
    cacheDiretorios.set(pasta, entradas)
  }
  if (!entradas) return caminho

  const nomeReal = entradas.find(e => e.toLowerCase() === nomeAlvo.toLowerCase())
  return nomeReal && nomeReal !== nomeAlvo ? join(pasta, nomeReal) : caminho
}

/**
 * Descobre quais `<style>`/`<link>` do documento são folhas de CSS editáveis.
 * `html` não é fatiado aqui: os offsets de `<style>` vêm de `sourceCodeLocation`
 * e a folha externa é lida do próprio disco. Recebido para bater com a
 * assinatura combinada — chamadas futuras (ex.: diagnóstico) podem precisar dele.
 */
export function descobrirFontes(doc: unknown, _html: string, arquivoHtml: string): Descoberta {
  const nos = CSSselect.selectAll('style, link', doc as never) as unknown as NoDeFolha[]

  // Ordem do documento, independente do que o seletor devolver.
  const ordenados = [...nos].sort((a, b) => {
    const oa = a.sourceCodeLocation?.startTag.startOffset ?? 0
    const ob = b.sourceCodeLocation?.startTag.startOffset ?? 0
    return oa - ob
  })

  const pastaHtml = dirname(arquivoHtml)
  // Caminho REAL da pasta do HTML — necessário porque a própria pasta pode
  // estar atrás de um symlink (ex.: /tmp no macOS é /private/tmp). Se a
  // pasta some entre a leitura do HTML e esta chamada, cai no lexical mesmo
  // (não há por que estourar por causa disso: as folhas ainda são checadas
  // uma a uma logo abaixo).
  let pastaHtmlReal: string
  try {
    pastaHtmlReal = realpathSync(pastaHtml)
  } catch {
    pastaHtmlReal = pastaHtml
  }

  // Mesma lógica para o próprio HTML: se `arquivoHtml` for (ou estiver
  // atrás de) um symlink, a fonte inline também precisa apontar pro
  // arquivo real — é nele que a gravação atômica vai fazer `rename`.
  let arquivoHtmlReal: string
  try {
    arquivoHtmlReal = realpathSync(arquivoHtml)
  } catch {
    arquivoHtmlReal = arquivoHtml
  }

  // <base href>: pela spec HTML, o PRIMEIRO elemento que TEM o atributo
  // `href` fixa a base — mesmo que o valor seja vazio (`<base href="">`
  // conta e trava a busca; `<base>` sem o atributo não conta, e a busca
  // segue pro próximo). Filtrar por "não-vazio" pularia um `<base href="">`
  // e deixaria um `<base href="assets/">` seguinte vencer por engano — o
  // navegador nunca faria isso, porque já parou no primeiro.
  const nosBase = CSSselect.selectAll('base', doc as never) as unknown as NoDeFolha[]
  const nosBaseOrdenados = [...nosBase].sort((a, b) => {
    const oa = a.sourceCodeLocation?.startTag.startOffset ?? 0
    const ob = b.sourceCodeLocation?.startTag.startOffset ?? 0
    return oa - ob
  })
  const baseHref = nosBaseOrdenados.find(n => n.attribs?.href !== undefined)?.attribs?.href?.trim()

  // Pasta a partir da qual um href RELATIVO de <link> é resolvido. Sem
  // <base> (ou com `<base href="">`, que equivale a "sem override" — a
  // base vazia resolve pra própria pasta do documento), é a pasta do HTML
  // (comportamento de sempre). Com <base href="assets/">, o navegador
  // resolve os hrefs relativos dentro de "assets/" — resolver do jeito
  // antigo (a partir da pasta do HTML) levaria a ferramenta a gravar no
  // arquivo ERRADO sempre que os dois existirem.
  //
  // Quando o <base> é remoto (`https://…`) ou aponta pra fora da pasta, não
  // há pasta de resolução segura: em vez de ADIVINHAR (voltar pra pasta do
  // HTML, que o navegador não usaria), toda folha relativa é recusada como
  // 'fora-da-pasta' — a contenção de caminho continua sendo sobre a pasta do
  // HTML, nunca sobre a de <base>.
  let pastaResolucao = pastaHtml
  let baseInvalida = false
  if (baseHref) {
    if (ESQUEMA_REMOTO.test(baseHref)) {
      baseInvalida = true
    } else {
      const baseAlvo = resolve(pastaHtml, baseHref)
      const baseContida = baseAlvo === pastaHtml || baseAlvo.startsWith(pastaHtml + sep)
      if (baseContida) {
        pastaResolucao = baseAlvo
      } else {
        baseInvalida = true
      }
    }
  }

  const fontes: FonteDescoberta[] = []
  const ignoradas: FolhaIgnorada[] = []
  // Dedupe por arquivo REAL: `a.css`, `./a.css` e `sub/../a.css` são o mesmo
  // arquivo com `href` de superfície diferente. Sem isso, duas fontes do
  // MESMO arquivo nascem com o mesmo conteúdo mas identidades distintas —
  // editar as duas é update perdido garantido (a segunda gravação bate no
  // sha da primeira, ou a sobrescreve). Mantém a PRIMEIRA ocorrência: é a
  // posição dela na cascata que vale.
  const arquivosVistos = new Set<string>()
  // Cache de `readdirSync` por pasta, compartilhado por todas as folhas
  // deste documento — ver `nomeRealDoArquivo`.
  const cacheDiretorios = new Map<string, string[] | null>()

  for (const no of ordenados) {
    if (no.name === 'style') {
      const loc = no.sourceCodeLocation
      if (!loc?.endTag) continue // sem endTag: sem conteúdo delimitado no arquivo

      fontes.push({
        tipo: 'inline',
        arquivo: arquivoHtmlReal,
        base: loc.startTag.endOffset,
        fim: loc.endTag.startOffset,
        ordem: fontes.length,
        dentroDeSvg: estaDentroDeSvg(no),
      })
      continue
    }

    // <link>: só entra se rel contiver 'stylesheet'.
    const rel = (no.attribs?.rel ?? '').toLowerCase().split(/\s+/)
    if (!rel.includes('stylesheet')) continue

    const href = no.attribs?.href?.trim() ?? ''
    if (!href) continue // markup incompleto, não uma folha que recusamos ler

    if (ESQUEMA_REMOTO.test(href)) {
      ignoradas.push({ href, motivo: 'remota' })
      continue
    }

    // <base> remoto ou fora da pasta: nenhuma folha relativa tem pasta de
    // resolução segura — recusa direto, sem tentar ler nada do disco.
    if (baseInvalida) {
      ignoradas.push({ href, motivo: 'fora-da-pasta' })
      continue
    }

    // Cache-busting (`?v=2`) e fragmento (`#x`) não fazem parte do caminho
    // no disco — sem isso, `base.css?v=2` nunca bateria com `base.css`.
    const hrefSemQueryOuFragmento = href.replace(/[?#].*$/, '')
    const alvo = resolve(pastaResolucao, hrefSemQueryOuFragmento)

    // 1) Contenção LEXICAL primeiro — pega travessia (`..`) mesmo quando o
    // arquivo nem existe, sem precisar seguir link nenhum. `+ sep` evita que
    // "/projeto-outro" passe como se estivesse dentro de "/projeto".
    const contidoLexical = alvo === pastaHtml || alvo.startsWith(pastaHtml + sep)
    if (!contidoLexical) {
      ignoradas.push({ href, motivo: 'fora-da-pasta' })
      continue
    }

    if (!existsSync(alvo)) {
      ignoradas.push({ href, motivo: 'inexistente' })
      continue
    }

    // 2) Contenção REAL — `resolve()` é só lexical, então um symlink DENTRO
    // da pasta apontando pra fora passaria na checagem acima. `realpathSync`
    // segue os links de verdade; se estourar (link quebrado, permissão),
    // trata como arquivo inexistente em vez de derrubar a descoberta.
    // O `statSync` fica no MESMO `try`: entre o `existsSync` acima e ele o
    // arquivo pode sumir (um agente de IA reescrevendo a pasta em paralelo é
    // o caso de uso declarado da ferramenta), e um ENOENT aqui derrubaria a
    // descoberta inteira — logo, o documento inteiro — por causa de UMA folha.
    let alvoReal: string
    let tamanho: number
    try {
      alvoReal = realpathSync(alvo)

      // Nome real no disco (caixa correta) — ANTES de qualquer comparação.
      // `realpathSync` não canoniza caixa (ver `nomeRealDoArquivo`), então
      // sem isto um `href="INDEX.HTML"` num macOS/Windows (case-insensitive)
      // furaria tanto a contenção quanto a guarda de auto-referência logo
      // abaixo: `alvoReal` ficaria com a caixa do HREF, nunca batendo com
      // `pastaHtmlReal`/`arquivoHtmlReal` (que têm a caixa real do disco) —
      // mesmo apontando, de fato, pro MESMO arquivo.
      alvoReal = nomeRealDoArquivo(alvoReal, cacheDiretorios)

      const contidoReal = alvoReal === pastaHtmlReal || alvoReal.startsWith(pastaHtmlReal + sep)
      if (!contidoReal) {
        ignoradas.push({ href, motivo: 'fora-da-pasta' })
        continue
      }

      // Auto-referência: <link href="index.html"> (ou equivalente via
      // symlink/travessia/caixa) resolve pro próprio HTML. Aceitar isso
      // criaria uma fonte com `base: 0` e `css` = o documento inteiro.
      if (alvoReal === arquivoHtmlReal) {
        ignoradas.push({ href, motivo: 'auto-referencia' })
        continue
      }

      const info = statSync(alvoReal)
      if (!info.isFile()) {
        // Diretório (ex.: href="assets/") não é uma folha de CSS.
        ignoradas.push({ href, motivo: 'inexistente' })
        continue
      }
      tamanho = info.size
    } catch {
      ignoradas.push({ href, motivo: 'inexistente' })
      continue
    }

    // Dedupe: já vimos este arquivo por outro href — mantém a primeira fonte.
    if (arquivosVistos.has(alvoReal)) continue
    arquivosVistos.add(alvoReal)

    fontes.push({
      tipo: 'arquivo',
      arquivo: alvoReal,
      href,
      base: 0,
      fim: tamanho,
      ordem: fontes.length,
      dentroDeSvg: false,
    })
  }

  return { fontes, ignoradas }
}
