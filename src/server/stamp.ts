import MagicString from 'magic-string'
import * as CSSselect from 'css-select'
import type { Declaration } from 'postcss'
import type { DocContext } from './load.js'
import type { FolhaIgnorada } from './css-sources.js'
import { isEditableRule, mediaOf } from './convention.js'

export interface StampedRule {
  selector: string
  media: string | null
  props: string[]
  /**
   * Valor CRU declarado pelo autor, por propriedade (última declaração
   * vence, mesma regra de `Object.fromEntries` — entradas repetidas depois
   * sobrescrevem as de antes, espelhando `decls.at(-1)` em apply.ts).
   * Opcional só para não quebrar literais de teste escritos antes desta
   * extensão — stamp() sempre preenche.
   *
   * Existe pra o cliente poder aplicar um passo de ajuste (A+/A-) sobre a
   * NOTAÇÃO do autor (ex.: `clamp(2.6rem, 7vw, 5.4rem)`), em vez de só sobre
   * o valor computado — sem isto, `__ZK_RULES` só sabia QUE a propriedade
   * existia (`props`), nunca o que estava escrito nela.
   */
  values?: Record<string, string>
  /**
   * `ordem` (`FonteCss.ordem`) da fonte de onde esta regra veio — a posição
   * dela na cascata. Sem isto, o cliente não tem como saber que a regra que
   * ele está vendo em `.card` é a de `tokens.css` (ordem 0) ou a de
   * `components.css` (ordem 1) que a sobrescreve — e as duas podem aparecer
   * em `__ZK_RULES` com o mesmo seletor.
   *
   * Opcional pela MESMA razão de `values`: não quebrar os literais de teste
   * (client-side, que constroem `StampedRule` à mão) escritos antes desta
   * extensão — `stamp()` sempre preenche.
   */
  fonte?: number
}

/**
 * Quantas folhas o editor NÃO enxerga, por motivo (`FolhaIgnorada.motivo`) —
 * a folha remota do Google Fonts, a que aponta pra fora da pasta, a que
 * sumiu. Vai pra página como `__ZK_IGNORADAS` para a barra poder dizer o
 * número: sem isso, uma regra que vem de CSS remoto faz a ferramenta parecer
 * quebrada ("cliquei e ele não acha a regra") em vez de honesta ("tem 1 folha
 * que eu não enxergo").
 */
export type ContagemDeIgnoradas = Partial<Record<FolhaIgnorada['motivo'], number>>

/**
 * O `href` de cada folha ignorada, agrupado pelo MESMO motivo da contagem —
 * vai pra página como `__ZK_IGNORADAS_ARQUIVOS`.
 *
 * Existe porque contagem sozinha não basta pra dizer a verdade: quando o
 * motivo é `inexistente`/`ilegivel`/`auto-referencia`, a folha é DO USUÁRIO
 * (sumiu, truncou, ficou sem permissão) e o que ele precisa é do NOME pra ir
 * conferir. Já em `remota`/`fora-da-pasta` o nome é uma URL de CDN que só
 * ocuparia a faixa — a barra usa o nome onde ele ajuda, e o número onde não.
 */
export type ArquivosIgnorados = Partial<Record<FolhaIgnorada['motivo'], string[]>>

export interface Stamped {
  html: string
  rules: StampedRule[]
  count: number
  ignoradas: ContagemDeIgnoradas
  arquivosIgnorados: ArquivosIgnorados
}

interface LocatedElement {
  name: string
  sourceCodeLocation?: { startTag?: { startOffset: number; endOffset: number } }
}

/**
 * Produz a cópia SERVIDA do documento: cada elemento ganha data-zk-id e a
 * página recebe __ZK_RULES + __ZK_SHA + __ZK_ARQUIVO + o overlay.
 * Nada disso toca o disco — o carimbo só existe nesta string.
 *
 * `arquivo` é o NOME (basename) do arquivo em edição — a barra o mostra na
 * faixa de estado desde o primeiro instante, antes de qualquer edição, pra
 * que o usuário saiba em que arquivo está mexendo. Só o basename: o caminho
 * completo da máquina dele não tem por que ir parar no HTML servido.
 */
export function stamp(ctx: DocContext, overlayScript: string, arquivo = ''): Stamped {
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
  // Em ordem CRESCENTE de `ordem` (a cascata) — a regra de uma folha
  // posterior (ex.: components.css) precisa aparecer DEPOIS da de uma folha
  // anterior (ex.: tokens.css) em __ZK_RULES, espelhando a ordem que o
  // navegador usa pra decidir quem vence.
  const fontesEmOrdem = [...ctx.fontes].sort((a, b) => a.ordem - b.ordem)
  for (const fonte of fontesEmOrdem) {
    fonte.root.walkRules(r => {
      // Regra dentro de @supports/@keyframes/@layer/@container não é a
      // regra da raiz — expô-la em __ZK_RULES faz o cliente achar que ela
      // governa, pedir gravação nela, e a tela não mudar (I1). Omitimos por
      // completo.
      if (!isEditableRule(r)) return
      const decls = r.nodes.filter((n): n is Declaration => n.type === 'decl')
      rules.push({
        selector: r.selector,
        media: mediaOf(r),
        props: decls.map(d => d.prop),
        values: Object.fromEntries(decls.map(d => [d.prop, d.value])),
        fonte: fonte.ordem,
      })
    })
  }

  // Contagem POR MOTIVO (não uma lista de hrefs): a barra mostra o número, e
  // o href de uma folha remota pode ser longo o bastante pra tomar a faixa
  // inteira. Motivo repetido soma — duas folhas remotas contam 2.
  const ignoradas: ContagemDeIgnoradas = {}
  const arquivosIgnorados: ArquivosIgnorados = {}
  for (const i of ctx.ignoradas) {
    ignoradas[i.motivo] = (ignoradas[i.motivo] ?? 0) + 1
    arquivosIgnorados[i.motivo] = [...(arquivosIgnorados[i.motivo] ?? []), i.href]
  }

  // Escapa "<" (equivalente dentro de JSON) para que um seletor contendo a
  // sequência "</script" não feche a tag mais cedo e derrube o overlay em
  // silêncio.
  const rulesJson = JSON.stringify(rules).replace(/</g, '\\u003c')
  const shaJson = JSON.stringify(ctx.sha).replace(/</g, '\\u003c')
  const arquivoJson = JSON.stringify(arquivo).replace(/</g, '\\u003c')
  const ignoradasJson = JSON.stringify(ignoradas).replace(/</g, '\\u003c')
  const arquivosIgnoradosJson = JSON.stringify(arquivosIgnorados).replace(/</g, '\\u003c')

  const payload = `<script>
window.__ZK_RULES = ${rulesJson};
window.__ZK_SHA = ${shaJson};
window.__ZK_ARQUIVO = ${arquivoJson};
window.__ZK_IGNORADAS = ${ignoradasJson};
window.__ZK_IGNORADAS_ARQUIVOS = ${arquivosIgnoradosJson};
</script>
<script type="module">
${overlayScript}
</script>`

  const fechaBody = ctx.html.lastIndexOf('</body>')
  if (fechaBody === -1) ms.append(payload)
  else ms.appendLeft(fechaBody, payload)

  return { html: ms.toString(), rules, count, ignoradas, arquivosIgnorados }
}
