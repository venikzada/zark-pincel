import * as CSSselect from 'css-select'
import type { DocContext } from './load.js'

/**
 * `name`/`children` são opcionais porque só nós de ELEMENTO (`type: 'tag'`,
 * ou os tipos especiais `'script'`/`'style'` que o htmlparser2 dá às tags de
 * mesmo nome) os têm de verdade — nó de texto/comentário não tem tag nem
 * filhos. Exportado porque text.ts precisa andar nesta árvore pra decidir se
 * a estrutura existente é só formatação inline permitida (C9, defeito 2).
 */
export interface NoDeTexto {
  type: string
  name?: string
  children?: NoDeTexto[]
  /**
   * Irmãos de qualquer tipo (texto, comentário, elemento) na árvore do
   * htmlparser2/domhandler que `parse5-htmlparser2-tree-adapter` produz —
   * usados por `handoff-store.ts` pra achar o irmão ELEMENTO anterior/
   * seguinte de um nó, andando por `prev`/`next` até achar um `type` de tag
   * (pula texto/comentário, igual `previousElementSibling`/`nextElementSibling`
   * do DOM real fariam no cliente).
   */
  prev?: NoDeTexto | null
  next?: NoDeTexto | null
  sourceCodeLocation?: {
    startOffset: number
    endOffset: number
    startTag?: { startOffset: number; endOffset: number }
    endTag?: { startOffset: number; endOffset: number }
  }
}

/**
 * Forma mínima de um elemento carimbável, como o parse5 (via
 * parse5-htmlparser2-tree-adapter) entrega: nome da tag, atributos JÁ
 * resolvidos (`attribs`, formato htmlparser2) e a localização de origem —
 * incluindo `startTag.attrs`, que dá o offset exato de CADA atributo
 * individual (ex.: `class="..."`) dentro do arquivo, não só da tag inteira.
 */
export interface ElementoCarimbavel {
  name: string
  /** `'tag' | 'script' | 'style'` no htmlparser2 — usado pra distinguir elemento de nó de texto/comentário ao andar por `prev`/`next`. */
  type?: string
  attribs?: Record<string, string>
  childNodes?: NoDeTexto[]
  prev?: NoDeTexto | null
  next?: NoDeTexto | null
  sourceCodeLocation?: {
    /** Início/fim do elemento INTEIRO (tag de abertura até o fim do conteúdo/tag de fechamento) — o que `handoff-store.ts` usa pra fatiar o HTML-no-fonte. */
    startOffset?: number
    endOffset?: number
    startTag?: {
      startOffset: number
      endOffset: number
      attrs?: Record<string, { startOffset: number; endOffset: number }>
    }
    endTag?: { startOffset: number; endOffset: number }
  }
}

/**
 * Enésimo elemento carimbável do body — MESMA ordem e MESMO filtro que
 * stamp.ts usa para atribuir `data-zk-id` (seletor idêntico, e só conta
 * elemento que tem `startTag` no código-fonte). Fonte ÚNICA deste índice:
 * text.ts (edição de texto) e a classe modificadora do "só este"
 * (policy.ts/apply.ts) precisam enxergar exatamente o mesmo elemento para o
 * mesmo `zkId` que o cliente viu — divergir aqui faria a edição cair no
 * elemento errado.
 */
export function elementoPorZkId(ctx: DocContext, zkId: number): ElementoCarimbavel | null {
  const todos = CSSselect.selectAll(
    'body *:not(script):not(style)',
    ctx.doc as never,
  ) as unknown as ElementoCarimbavel[]

  const comOrigem = todos.filter(e => e.sourceCodeLocation?.startTag)
  return comOrigem[zkId] ?? null
}
