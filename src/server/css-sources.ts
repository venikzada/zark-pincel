import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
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
  motivo: 'remota' | 'fora-da-pasta' | 'inexistente' | 'ilegivel'
}

export interface Descoberta {
  fontes: FonteDescoberta[]
  ignoradas: FolhaIgnorada[]
}

/** Esquema explícito (http:, https:, data:, file:...) ou protocol-relative (//). */
const ESQUEMA_REMOTO = /^([a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/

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

  const fontes: FonteDescoberta[] = []
  const ignoradas: FolhaIgnorada[] = []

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

    // Cache-busting (`?v=2`) e fragmento (`#x`) não fazem parte do caminho
    // no disco — sem isso, `base.css?v=2` nunca bateria com `base.css`.
    const hrefSemQueryOuFragmento = href.replace(/[?#].*$/, '')
    const alvo = resolve(pastaHtml, hrefSemQueryOuFragmento)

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
