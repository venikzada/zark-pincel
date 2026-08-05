import { existsSync, statSync } from 'node:fs'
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
  /** Caminho ABSOLUTO do arquivo que contém o CSS (o próprio HTML, se inline). */
  arquivo: string
  /** Offset onde o CSS começa DENTRO desse arquivo. Sempre 0 para folha externa. */
  base: number
  /** Fim do CSS dentro do arquivo. Para folha externa, o tamanho do arquivo. */
  fim: number
  /** Posição no documento — decide quem vence empate de especificidade. */
  ordem: number
}

export interface FolhaIgnorada {
  href: string
  motivo: 'remota' | 'fora-da-pasta' | 'inexistente'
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
  const fontes: FonteDescoberta[] = []
  const ignoradas: FolhaIgnorada[] = []

  for (const no of ordenados) {
    if (no.name === 'style') {
      const loc = no.sourceCodeLocation
      if (!loc?.endTag) continue // sem endTag: sem conteúdo delimitado no arquivo

      fontes.push({
        tipo: 'inline',
        arquivo: arquivoHtml,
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

    const alvo = resolve(pastaHtml, href)
    const contido = alvo === pastaHtml || alvo.startsWith(pastaHtml + sep)
    if (!contido) {
      ignoradas.push({ href, motivo: 'fora-da-pasta' })
      continue
    }

    if (!existsSync(alvo)) {
      ignoradas.push({ href, motivo: 'inexistente' })
      continue
    }

    fontes.push({
      tipo: 'arquivo',
      arquivo: alvo,
      base: 0,
      fim: statSync(alvo).size,
      ordem: fontes.length,
    })
  }

  return { fontes, ignoradas }
}
