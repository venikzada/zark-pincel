import * as CSSselect from 'css-select'
import type { Declaration, Rule } from 'postcss'
import type { DocContext, FonteCss } from './load.js'
import { findMedia, findRule, parseMediaQuery } from './convention.js'
import type { Editor } from './apply.js'
import { setText } from './text.js'
import { modifierClassNameFor } from './modifier-class.js'

/**
 * União discriminada por `kind`: uma edição de ESTILO (CSS, o motor do M1) ou
 * uma edição de TEXTO (HTML, via text.ts). As duas chegam pelo mesmo
 * WebSocket como `{ type: 'patch', req: PatchRequest, ... }` — o campo `kind`
 * é o que separa as duas famílias de decisão/execução daqui pra frente.
 * `zkId` no pedido de estilo identifica QUAL elemento foi selecionado — o
 * cliente já tem esse dado (é o próprio `data-zk-id`); sem ele o servidor não
 * tinha como saber em qual elemento específico gravar o "só este" (nível 5).
 */
export type PatchRequest =
  | { kind: 'style'; selector: string; prop: string; value: string; media: string | null; targetSelector: string; zkId: number }
  | { kind: 'text'; zkId: number; texto: string }

/**
 * O que fazer com a regra MODIFICADORA do "só este" (nível 5), uma vez que
 * já sabemos o nome dela: ela pode já existir (edita — igual níveis 1/2, só
 * que na regra modificadora) ou precisar nascer agora (igual nível 3, só que
 * ancorada logo depois da regra original em vez de "no fim do bloco").
 */
export type OnlyThisAction =
  | { kind: 'set-value'; rule: Rule }
  | { kind: 'add-decl'; rule: Rule }
  | { kind: 'create-rule'; anchorRule: Rule | null; media: string | null }

export type Decision =
  | { level: 0; kind: 'set-text'; zkId: number; targets: 1 }
  | { level: 1; kind: 'set-value'; rule: Rule; targets: number }
  | { level: 2; kind: 'add-decl'; rule: Rule; targets: number }
  | { level: 3; kind: 'create-rule'; media: string | null; targets: number }
  | { level: 4; kind: 'inline'; reason: string; targets: number }
  | {
      level: 5
      kind: 'only-this'
      targets: 1
      zkId: number
      className: string
      classJaPresente: boolean
      action: OnlyThisAction
    }

/**
 * Escopo da gravação: 'all' é o caminho de sempre (a política decide entre
 * os níveis 0-4, sobre a regra ORIGINAL); 'only-this' é o "só este" do
 * diálogo de N elementos — sempre nível 5, sempre sobre uma classe
 * modificadora presa a UM elemento só.
 */
export type Scope = 'all' | 'only-this'

/**
 * A folha que RECEBE uma regra nova (nível 3, e o nível 5 sem regra original
 * pra ancorar): a última em ordem de documento — a de maior `ordem`.
 *
 * Última, e não a primeira: duas regras de mesma especificidade são
 * desempatadas pela ordem de origem, e a folha de ordem maior é a que vence a
 * cascata. Uma regra nova criada na primeira folha (`tokens.css`) seria
 * sobrescrita por qualquer regra igual da segunda (`components.css`) — a
 * ferramenta responderia `ok`, o arquivo mudaria de verdade, e a tela não
 * mudaria. `null` quando o documento não tem nenhuma folha editável.
 *
 * Fonte inline DENTRO de um `<svg>` fica de fora da disputa: um SVG exportado
 * do Figma traz o próprio `<style>`, quase sempre no fim do documento — ou
 * seja, ele venceria o critério de "última em ordem" e a regra nova nasceria
 * dentro do gráfico. O CSS de um `<svg>` inline vale só para aquele desenho,
 * então a regra não mudaria nada na página: de novo o `ok` que não se vê na
 * tela. Ela continua editável (uma regra que já existe lá é a que governa o
 * desenho); só não RECEBE regra nova.
 */
export function folhaParaRegraNova(ctx: DocContext): FonteCss | null {
  let escolhida: FonteCss | null = null
  for (const f of ctx.fontes) {
    if (f.dentroDeSvg) continue
    if (!escolhida || f.ordem > escolhida.ordem) escolhida = f
  }
  return escolhida
}

/**
 * O motivo do nível 4 quando `folhaParaRegraNova` devolve `null` — dois casos
 * bem diferentes, que não podem compartilhar a mesma frase:
 *
 * 1) `ctx.fontes` está VAZIO — não existe folha nenhuma (só alcançável hoje
 *    montando um `DocContext` à mão; `load()`/`index()` recusam esse
 *    documento antes). Aí sim "sem nenhuma folha editável" é literal.
 *
 * 2) `ctx.fontes` tem folha(s), mas TODAS estão dentro de um `<svg>` — o caso
 *    real (SVG exportado do Figma/Illustrator). Dizer "sem nenhuma folha
 *    editável" aqui é falso: existe folha editável, ela só não é ELEGÍVEL
 *    para receber regra NOVA (o CSS de um `<svg>` vale só para aquele
 *    desenho). Confundir os dois motivos levaria quem lê o aviso a procurar
 *    um `<style>`/`<link>` que na verdade está bem ali, só que dentro do SVG.
 */
function motivoSemFolhaParaRegraNova(ctx: DocContext): string {
  if (ctx.fontes.length === 0) {
    return 'documento sem nenhuma folha editável para receber a regra nova'
  }
  return 'a única folha editável deste documento está dentro de um <svg> e não pode receber regra nova'
}

/** Quantos elementos do documento o seletor atinge. Alimenta o diálogo de confirmação. */
export function countTargets(ctx: DocContext, selector: string): number {
  if (!selector.trim()) return 0
  try {
    return CSSselect.selectAll(selector, ctx.doc as never).length
  } catch {
    return 0
  }
}

/**
 * Decisão do "só este": sempre 1 alvo (o elemento `req.zkId`, nunca os
 * outros que a regra original também atinge). A classe modificadora é
 * reaproveitada se o elemento já tiver uma (`modifierClassNameFor`); a regra
 * dela é editada se já existir, ou criada ancorada logo depois da regra
 * ORIGINAL (`anchorRule`) — nunca no fim do bloco, porque duas regras de
 * mesma especificidade são desempatadas pela cascata por ordem de origem, e
 * "depois da original" é a única posição que garante que a modificadora
 * vence. Sem regra original (nível 3 "puro"), cai no mesmo posicionamento
 * padrão que uma regra nova sem "só este" usaria.
 */
function decideOnlyThis(ctx: DocContext, req: Extract<PatchRequest, { kind: 'style' }>): Decision {
  const { className, reused } = modifierClassNameFor(ctx, req.selector, req.zkId)
  const modifierSelector = `.${className}`
  const modifierRule = findRule(ctx, modifierSelector, req.media)

  if (modifierRule) {
    const jaTem = modifierRule.nodes.some(
      (n): n is Declaration => n.type === 'decl' && n.prop === req.prop,
    )
    return {
      level: 5, kind: 'only-this', targets: 1, zkId: req.zkId, className, classJaPresente: reused,
      action: jaTem ? { kind: 'set-value', rule: modifierRule } : { kind: 'add-decl', rule: modifierRule },
    }
  }

  const anchorRule = findRule(ctx, req.selector, req.media)
  return {
    level: 5, kind: 'only-this', targets: 1, zkId: req.zkId, className, classJaPresente: reused,
    action: { kind: 'create-rule', anchorRule, media: req.media },
  }
}

/**
 * Política de gravação, na ordem da spec §7.3. Para no primeiro nível aplicável.
 * O nível 4 (inline) é fallback declarado, nunca conveniência. `scope`
 * ('all', o padrão) decide entre os níveis 0-4 de sempre; 'only-this' desvia
 * para o nível 5 (a classe modificadora do "só este"), sempre com 1 alvo.
 */
export function decide(ctx: DocContext, req: PatchRequest, scope: Scope = 'all'): Decision {
  // Texto não tem nível: não passa pela cascata CSS, não conta alvos (é
  // sempre o próprio elemento carimbado) e não pede confirmação.
  if (req.kind === 'text') {
    return { level: 0, kind: 'set-text', zkId: req.zkId, targets: 1 }
  }

  if (scope === 'only-this') {
    return decideOnlyThis(ctx, req)
  }

  const targets = countTargets(ctx, req.targetSelector)

  if (!req.selector.trim()) {
    return { level: 4, kind: 'inline', reason: 'elemento sem seletor estável', targets }
  }

  const rule = findRule(ctx, req.selector, req.media)

  if (rule) {
    const jaTem = rule.nodes.some(
      (n): n is Declaration => n.type === 'decl' && n.prop === req.prop,
    )
    return jaTem
      ? { level: 1, kind: 'set-value', rule, targets }
      : { level: 2, kind: 'add-decl', rule, targets }
  }

  // Nível 3 precisa de uma folha pra receber a regra nova. Sem NENHUMA
  // (documento sem `<style>` e sem `.css` local legível), o fallback é o
  // nível 4 com o motivo declarado — nunca escrever em algum lugar por
  // conveniência.
  if (!folhaParaRegraNova(ctx)) {
    return { level: 4, kind: 'inline', reason: motivoSemFolhaParaRegraNova(ctx), targets }
  }

  return { level: 3, kind: 'create-rule', media: req.media, targets }
}

// `;`, `{` e `}` são fronteira de CSS: se passarem crus por `prop`/`value` até
// o Editor, o texto interpolado literalmente (`${prop}: ${value};`) deixa de
// ser UMA declaração e vira "o que o autor do payload quis" — uma segunda
// declaração, ou uma regra nova. `!important` é case-insensitive em CSS e
// aceita espaço entre `!` e `important`, então a checagem precisa ser regex,
// não `includes('!important')`.
const CARACTERES_DE_FRONTEIRA_CSS = /[;{}]/
const PADRAO_IMPORTANTE = /!\s*important/i

/**
 * Barreira de saneamento na FRONTEIRA do execute — antes de qualquer
 * ramo da política chegar a interpolar o texto no Editor. `prop`, `value` e
 * `selector` chegam do WebSocket (superfície real a partir do M2: cor,
 * tipografia, espaçamento); tratar como texto confiável e interpolar direto
 * é a mesma classe de defeito que este produto existe para eliminar.
 * `selector` tem a mesma exposição que `prop`/`value`: é interpolado cru em
 * `addRuleTo` (`${selector} { ${body} }`) — um `;`/`{`/`}` ali abriria ou
 * fecharia bloco tão livremente quanto em `value` (achado 2 da revisão).
 * `targetSelector` NÃO passa por aqui: só alimenta CSSselect.selectAll para
 * contar alvos, nunca é interpolado em CSS escrito no arquivo.
 */
function validarCampo(campo: 'prop' | 'value' | 'selector', texto: string): void {
  if (CARACTERES_DE_FRONTEIRA_CSS.test(texto)) {
    throw new Error(
      `${campo} contém caractere proibido pela política de gravação (; { ou }): ${JSON.stringify(texto)}`,
    )
  }
  if (PADRAO_IMPORTANTE.test(texto)) {
    throw new Error('!important é proibido pela política de gravação')
  }
}

/**
 * Cria uma regra nova na posição padrão do nível 3, SEMPRE na folha que
 * `folhaParaRegraNova` escolhe: sem `@media`, no fim da raiz dela; com
 * `@media` já existente NELA, no fim desse bloco; sem esse `@media` ainda,
 * `ensureMedia` cria o bloco na posição que respeita a convenção do arquivo.
 * Compartilhada entre o nível 3 "puro" e o "só este" (nível 5) sem regra
 * original pra ancorar — as duas situações são geometricamente a MESMA
 * pergunta ("onde entra uma regra nova pra este seletor/media"), só que o
 * nível 5 usa a classe modificadora como seletor em vez do original.
 */
function criarRegraNaPosicaoPadrao(
  ed: Editor, ctx: DocContext, media: string | null, selector: string, prop: string, value: string,
): void {
  const folha = folhaParaRegraNova(ctx)
  // `decide` já devolve nível 4 quando não há folha nenhuma; chegar aqui sem
  // folha seria um pedido montado à mão contra um contexto vazio.
  if (!folha) throw new Error(motivoSemFolhaParaRegraNova(ctx))

  if (media === null) {
    ed.addRuleTo(folha.root, selector, { [prop]: value })
    return
  }
  const existente = findMedia(folha, media)
  if (existente) {
    ed.addRuleTo(existente, selector, { [prop]: value })
    return
  }
  const parsed = parseMediaQuery(media)
  if (!parsed) throw new Error(`media query não dimensional não recebe escrita automática: ${media}`)
  ed.ensureMedia(folha, parsed.px, parsed.kind, selector, { [prop]: value })
}

/** Aplica a decisão no Editor. Nunca escreve !important. */
export function execute(ed: Editor, ctx: DocContext, req: PatchRequest, d: Decision): void {
  // Texto sai por um caminho totalmente separado do de estilo: não há
  // selector/prop/value pra validar aqui, e text.ts já faz sua própria
  // recusa (elemento com filhos elementares, elemento inexistente).
  if (d.kind === 'set-text') {
    if (req.kind !== 'text') throw new Error('decisão de texto incompatível com pedido de estilo')
    setText(ed, ctx, d.zkId, req.texto)
    return
  }
  if (req.kind === 'text') throw new Error('pedido de texto incompatível com decisão de estilo')

  validarCampo('selector', req.selector)
  validarCampo('prop', req.prop)
  validarCampo('value', req.value)

  switch (d.kind) {
    case 'set-value':
      ed.setDeclValue(d.rule, req.prop, req.value)
      return

    case 'add-decl':
      ed.addDecl(d.rule, req.prop, req.value)
      return

    case 'create-rule':
      criarRegraNaPosicaoPadrao(ed, ctx, d.media, req.selector, req.prop, req.value)
      return

    case 'only-this': {
      // A classe só entra no HTML se ainda não estava lá — reaproveitar uma
      // classe já existente (edição anterior no mesmo elemento) nunca deve
      // reescrevê-la no atributo class uma segunda vez.
      if (!d.classJaPresente) ed.addClassToElement(d.zkId, d.className)

      const modifierSelector = `.${d.className}`
      switch (d.action.kind) {
        case 'set-value':
          ed.setDeclValue(d.action.rule, req.prop, req.value)
          return
        case 'add-decl':
          ed.addDecl(d.action.rule, req.prop, req.value)
          return
        case 'create-rule':
          if (d.action.anchorRule) {
            // Regra original existe: a modificadora entra logo DEPOIS dela,
            // na MESMA folha — é isso que garante que ela vence a cascata
            // (mesma especificidade, ordem de origem decide). Noutra folha, a
            // ordem entre folhas passaria a decidir quem vence, e a regra
            // modificadora poderia perder da própria regra que ela modifica.
            ed.insertRuleAfter(d.action.anchorRule, modifierSelector, { [req.prop]: req.value })
          } else {
            // Nenhuma regra original pra vencer: mesma posição padrão de
            // qualquer regra nova (nível 3).
            criarRegraNaPosicaoPadrao(ed, ctx, d.action.media, modifierSelector, req.prop, req.value)
          }
          return
      }
      break
    }

    case 'inline':
      throw new Error(`fallback inline não implementado no M1 (motivo: ${d.reason})`)
  }
}
