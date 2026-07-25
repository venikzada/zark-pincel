import MagicString from 'magic-string'
import * as CSSselect from 'css-select'
import type { AtRule } from 'postcss'
import type { DocContext } from './load.js'

export interface StampedRule {
  selector: string
  media: string | null
  props: string[]
}

export interface Stamped {
  html: string
  rules: StampedRule[]
  count: number
}

interface LocatedElement {
  name: string
  sourceCodeLocation?: { startTag?: { startOffset: number; endOffset: number } }
}

/**
 * Produz a cópia SERVIDA do documento: cada elemento ganha data-zk-id e a
 * página recebe __ZK_RULES + __ZK_SHA + o overlay.
 * Nada disso toca o disco — o carimbo só existe nesta string.
 */
export function stamp(ctx: DocContext, overlayScript: string): Stamped {
  const ms = new MagicString(ctx.html)

  const elementos = CSSselect.selectAll(
    'body *:not(script):not(style)',
    ctx.doc as never,
  ) as unknown as LocatedElement[]

  let count = 0
  for (const el of elementos) {
    const startTag = el.sourceCodeLocation?.startTag
    if (!startTag) continue                       // elemento implícito, sem origem no arquivo
    // insere logo depois do nome da tag: "<div" -> "<div data-zk-id=N"
    const at = startTag.startOffset + 1 + el.name.length
    ms.appendLeft(at, ` data-zk-id="${count}"`)
    count++
  }

  const rules: StampedRule[] = []
  ctx.root.walkRules(r => {
    const parent = r.parent
    const media = parent && parent.type === 'atrule' && (parent as AtRule).name === 'media'
      ? (parent as AtRule).params
      : null
    rules.push({
      selector: r.selector,
      media,
      props: r.nodes.filter(n => n.type === 'decl').map(n => (n as { prop: string }).prop),
    })
  })

  // Escapa "<" (equivalente dentro de JSON) para que um seletor contendo a
  // sequência "</script" não feche a tag mais cedo e derrube o overlay em
  // silêncio.
  const rulesJson = JSON.stringify(rules).replace(/</g, '\\u003c')
  const shaJson = JSON.stringify(ctx.sha).replace(/</g, '\\u003c')

  const payload = `<script>
window.__ZK_RULES = ${rulesJson};
window.__ZK_SHA = ${shaJson};
</script>
<script type="module">
${overlayScript}
</script>`

  const fechaBody = ctx.html.lastIndexOf('</body>')
  if (fechaBody === -1) ms.append(payload)
  else ms.appendLeft(fechaBody, payload)

  return { html: ms.toString(), rules, count }
}
