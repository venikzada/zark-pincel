import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import * as CSSselect from 'css-select'

/**
 * Forma mínima de `<style>`/`<link>` como o parse5 (via
 * parse5-htmlparser2-tree-adapter) entrega — mesmo padrão de `zkid.ts`:
 * atributos já resolvidos (`attribs`) e localização de origem do parse5.
 */
interface NoDeFolha {
  name: string
  attribs?: Record<string, string>
  sourceCodeLocation?: {
    startTag: { startOffset: number; endOffset: number }
    endTag?: { startOffset: number }
  }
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
 */
function nomeRealDoArquivo(caminho: string): string {
  const pasta = dirname(caminho)
  const nomeAlvo = basename(caminho)
  try {
    const entradas = readdirSync(pasta)
    const nomeReal = entradas.find(e => e.toLowerCase() === nomeAlvo.toLowerCase())
    if (nomeReal && nomeReal !== nomeAlvo) {
      return join(pasta, nomeReal)
    }
  } catch {
    // Pasta sumiu ou ficou ilegível entre o `stat` e agora — mantém o
    // caminho que já temos; a leitura de verdade (load.ts) lida com isso.
  }
  return caminho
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

  // <base href>: só o PRIMEIRO elemento com href conta (regra do HTML) — os
  // demais são ignorados, apareçam antes ou depois dos <link> no documento.
  const nosBase = CSSselect.selectAll('base', doc as never) as unknown as NoDeFolha[]
  const nosBaseOrdenados = [...nosBase].sort((a, b) => {
    const oa = a.sourceCodeLocation?.startTag.startOffset ?? 0
    const ob = b.sourceCodeLocation?.startTag.startOffset ?? 0
    return oa - ob
  })
  const baseHref = nosBaseOrdenados.find(n => (n.attribs?.href ?? '').trim() !== '')?.attribs?.href?.trim()

  // Pasta a partir da qual um href RELATIVO de <link> é resolvido. Sem
  // <base>, é a pasta do HTML (comportamento de sempre). Com <base
  // href="assets/">, o navegador resolve os hrefs relativos dentro de
  // "assets/" — resolver do jeito antigo (a partir da pasta do HTML) levaria
  // a ferramenta a gravar no arquivo ERRADO sempre que os dois existirem.
  //
  // Quando o <base> é remoto (`https://…`) ou aponta pra fora da pasta, não
  // há pasta de resolução segura: em vez de ADIVINHAR (voltar pra pasta do
  // HTML, que o navegador não usaria), toda folha relativa é recusada como
  // 'fora-da-pasta' — a contenção de caminho continua sendo sobre a pasta do
  // HTML, nunca sobre a de <base>.
  let pastaResolucao = pastaHtml
  let baseInvalida = false
  if (baseHref !== undefined) {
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

      const contidoReal = alvoReal === pastaHtmlReal || alvoReal.startsWith(pastaHtmlReal + sep)
      if (!contidoReal) {
        ignoradas.push({ href, motivo: 'fora-da-pasta' })
        continue
      }

      // Auto-referência: <link href="index.html"> (ou equivalente via
      // symlink/travessia) resolve pro próprio HTML. Aceitar isso criaria
      // uma fonte com `base: 0` e `css` = o documento inteiro.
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

      // Nome real no disco (caixa correta) — ver `nomeRealDoArquivo`.
      alvoReal = nomeRealDoArquivo(alvoReal)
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
    })
  }

  return { fontes, ignoradas }
}
