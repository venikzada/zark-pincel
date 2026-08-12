import { basename } from 'node:path'
import MagicString from 'magic-string'
import type { Container, Declaration, Rule } from 'postcss'
import { abs, fonteDaRegra, type DocContext, type FonteCss } from './load.js'
import { declValueRange, indentOf, isOneLine, needsSemicolon, textOf } from './css-offsets.js'
import { detectConvention, findMedia } from './convention.js'
import { elementoPorZkId } from './zkid.js'

/**
 * A fonte a que um container (raiz, `@media` ou regra) pertence — mesma
 * comparação de identidade de `root()` que `fonteDaRegra` usa, generalizada
 * para além de `Rule` porque `addRuleTo`/`ensureMedia` recebem raiz ou
 * `@media`. Lança em vez de devolver `null`: um nó sem fonte conhecida nunca
 * pode ser gravado por omissão no arquivo errado.
 */
function fonteDoContainer(ctx: DocContext, container: Container): FonteCss {
  const raiz = container.root()
  const fonte = ctx.fontes.find(f => f.root === raiz)
  if (!fonte) throw new Error('container não pertence a nenhuma folha carregada por este contexto')
  return fonte
}

/**
 * Como esta folha é chamada numa mensagem para o usuário. O nome do arquivo é
 * o que ele reconhece — "M1" e "container" não são palavras dele. Fonte
 * inline montada sem arquivo em disco (`index()`) não tem nome nenhum: aí a
 * frase diz o que ela é.
 */
function nomeDaFonte(fonte: FonteCss): string {
  return fonte.arquivo ? basename(fonte.arquivo) : 'o <style> do HTML'
}

/** Mesma ideia de `fonteDoContainer`, mas a partir de `fonteDaRegra` (a função exportada por `load.ts`). */
function fonteObrigatoria(ctx: DocContext, rule: Rule): FonteCss {
  const fonte = fonteDaRegra(ctx, rule)
  if (!fonte) throw new Error('regra não pertence a nenhuma folha carregada por este contexto')
  return fonte
}

/**
 * Acumula todas as edições num `MagicString` POR ARQUIVO, sobre o texto
 * ORIGINAL desse arquivo. Dois `<style>` no mesmo HTML são duas fontes que
 * compartilham o mesmo arquivo — e por isso o mesmo `MagicString`; dois
 * `MagicString` independentes sobre o mesmo texto perderiam as edições um do
 * outro. Todos os offsets usados aqui são absolutos DENTRO DO ARQUIVO da
 * fonte (via `abs(fonte, …)`) — o `MagicString` reconcilia.
 */
export class Editor {
  private readonly msPorArquivo = new Map<string, MagicString>()
  private edits = 0

  constructor(private readonly ctx: DocContext) {}

  get dirty(): boolean {
    return this.edits > 0
  }

  /** Conteúdo final de cada arquivo TOCADO. Chave: caminho absoluto. */
  arquivosAlterados(): Map<string, string> {
    const out = new Map<string, string>()
    for (const [arquivo, ms] of this.msPorArquivo) out.set(arquivo, ms.toString())
    return out
  }

  /**
   * Conteúdo final SÓ do arquivo HTML. Quem grava usa `arquivosAlterados()`
   * (todos os arquivos tocados); este atalho existe para quem pergunta
   * especificamente pelo HTML — inclusive quando ele não recebeu edição
   * nenhuma, caso em que devolve o texto original.
   */
  toString(): string {
    // Sem `msDoArquivo` de propósito: só LER o HTML não pode registrá-lo como
    // arquivo tocado — `arquivosAlterados()` é a lista do que vai pro disco.
    const ms = this.msPorArquivo.get(this.ctx.arquivoHtml)
    return ms ? ms.toString() : this.ctx.html
  }

  private msDoArquivo(arquivo: string, textoOriginal: string): MagicString {
    let ms = this.msPorArquivo.get(arquivo)
    if (!ms) {
      ms = new MagicString(textoOriginal)
      this.msPorArquivo.set(arquivo, ms)
    }
    return ms
  }

  private msFor(fonte: FonteCss): MagicString {
    return this.msDoArquivo(fonte.arquivo, fonte.textoDoArquivo)
  }

  /**
   * O `MagicString` do arquivo HTML — usado pelas operações que editam a
   * MARCAÇÃO (classe no elemento, texto), nunca uma regra de CSS. Vem de
   * `ctx.arquivoHtml`/`ctx.html`, não de uma fonte inline: um documento cujo
   * CSS mora todo em `.css` externo não tem `<style>` nenhum e mesmo assim
   * precisa receber a classe modificadora do "só este".
   */
  private msDoHtml(): MagicString {
    return this.msDoArquivo(this.ctx.arquivoHtml, this.ctx.html)
  }

  /** Nível 1 da política: a declaração existe, troca só o valor. */
  setDeclValue(rule: Rule, prop: string, value: string): void {
    const fonte = fonteObrigatoria(this.ctx, rule)
    const decls = rule.nodes.filter(
      (n): n is Declaration => n.type === 'decl' && n.prop === prop,
    )
    // A ÚLTIMA declaração da propriedade é quem vence a cascata em fallback
    // progressivo (`font-size: 2rem; font-size: clamp(...)`) — pegar a
    // primeira edita o valor que já perde, e a tela não muda.
    const decl = decls.at(-1)
    if (!decl) throw new Error(`declaração ${prop} não existe em ${rule.selector}`)
    const [start, end] = declValueRange(fonte, decl)
    this.msFor(fonte).overwrite(start, end, value)
    this.edits++
  }

  /** Nível 2 da política: a regra existe, acrescenta a declaração nela. */
  addDecl(rule: Rule, prop: string, value: string): void {
    const fonte = fonteObrigatoria(this.ctx, rule)
    const ms = this.msFor(fonte)
    const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl')

    if (decls.length === 0) {
      // regra vazia: insere logo depois da chave de abertura
      const at = abs(fonte, rule.source!.start!.offset) + textOf(fonte, rule).indexOf('{') + 1
      ms.appendLeft(at, ` ${prop}: ${value};`)
      this.edits++
      return
    }

    const last = decls.at(-1)!
    const semi = needsSemicolon(fonte, last) ? ';' : ''
    // end.offset é EXCLUSIVO, então já é o ponto "logo depois" da declaração
    const at = abs(fonte, last.source!.end!.offset)

    ms.appendLeft(
      at,
      isOneLine(fonte, rule)
        ? `${semi} ${prop}: ${value};`
        : `${semi}\n${indentOf(last)}${prop}: ${value};`,
    )
    this.edits++
  }

  /** Nível 3 da política: cria uma regra dentro de um container existente. */
  addRuleTo(container: Container, selector: string, decls: Record<string, string>): void {
    const fonte = fonteDoContainer(this.ctx, container)
    const ms = this.msFor(fonte)
    const nodes = container.nodes
    // A política (`escolherFolhaParaRegraNova`) já degrada para outra folha
    // antes de chegar aqui — este `throw` é a rede de quem chama o Editor
    // direto. A mensagem nomeia o ARQUIVO e não cita "M1", que não significa
    // nada para quem está editando a própria página.
    if (!nodes || nodes.length === 0) {
      throw new Error(`não há nenhum nó em ${nomeDaFonte(fonte)} para ancorar a regra nova`)
    }

    // Quando o container é a RAIZ da folha, a regra nova não pode ser
    // ancorada no último filho às cegas: num arquivo desktop-first o último
    // filho da raiz costuma ser o @media mais estreito, e ancorar ali faz a
    // regra nova nascer DEPOIS de todo @media — vencendo o responsivo por
    // ordem de origem (mesma especificidade, quem vem depois ganha). A regra
    // de nível 3 sem @media é uma regra BASE; ela precisa entrar antes do
    // primeiro @media, ou seja, depois do último filho top-level que NÃO é
    // at-rule. Dentro de um @media (container !== raiz da folha) o
    // comportamento de sempre — ancorar no último filho — continua correto.
    // A raiz comparada é a DA FONTE do container, não a de uma folha
    // qualquer: com N folhas, cada uma tem a sua.
    let last: (typeof nodes)[number]
    if (container === fonte.root) {
      const base = [...nodes].reverse().find(n => n.type !== 'atrule')
      if (!base) {
        // Nenhuma regra base no arquivo pra servir de âncora: TODO filho
        // top-level é at-rule (ex.: arquivo 100% dentro de @media). Herdar o
        // fallback de "último nó" recriaria o C2 geometricamente — ancorar
        // no último @media faz a regra base nova nascer DEPOIS dele, e
        // vencer o responsivo por ordem de origem. Recusar com uma mensagem
        // clara é a mesma disciplina do container vazio, alguns nós acima.
        throw new Error(
          `não há regra base em ${nomeDaFonte(fonte)} para ancorar a regra nova; ` +
          'gravar depois dos blocos @media faria a regra vencer o responsivo',
        )
      }
      last = base
    } else {
      last = nodes.at(-1)!
    }

    const ind = indentOf(last)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    ms.appendLeft(abs(fonte, last.source!.end!.offset), `\n${ind}${selector} { ${body} }`)
    this.edits++
  }

  /**
   * Insere uma regra nova logo depois de `anchor`, no MESMO container em que
   * `anchor` já vive (raiz ou dentro do @media que for). Usado pela classe
   * modificadora do "só este": duas regras de mesma especificidade (a
   * original e a `.base--zkN` que a modifica) são desempatadas pela cascata
   * por ORDEM DE ORIGEM — "depois da regra que ela modifica" é a única
   * posição que garante que a modificadora vence, e "mesmo container" garante
   * que ela não escapa pra fora de um @media em que a original esteja.
   */
  insertRuleAfter(anchor: Rule, selector: string, decls: Record<string, string>): void {
    const fonte = fonteObrigatoria(this.ctx, anchor)
    const ind = indentOf(anchor)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    this.msFor(fonte).appendLeft(abs(fonte, anchor.source!.end!.offset), `\n${ind}${selector} { ${body} }`)
    this.edits++
  }

  /**
   * Acrescenta `className` ao atributo `class` do elemento carimbado
   * `zkId`, preservando as classes já existentes (e o estilo de aspas do
   * autor) — ou cria o atributo do zero se o elemento ainda não tinha
   * nenhuma classe. É a única operação desta classe que edita o HTML fora
   * de `overwriteRange`/texto: usada pelo "só este" (nível 5) para prender a
   * classe modificadora no elemento certo, nunca nos outros que a regra
   * original também atinge. Sempre edita a fonte HTML — um elemento não
   * pertence a nenhuma folha de CSS.
   */
  addClassToElement(zkId: number, className: string): void {
    const el = elementoPorZkId(this.ctx, zkId)
    if (!el) throw new Error(`elemento ${zkId} não encontrado no arquivo`)
    const startTag = el.sourceCodeLocation?.startTag
    if (!startTag) throw new Error(`elemento ${zkId} não tem tag de abertura no arquivo`)

    const ms = this.msDoHtml()

    // Offsets de `startTag`/`startTag.attrs` vêm do parse5 sobre o HTML
    // INTEIRO (não do CSS), logo já são absolutos — diferente dos offsets de
    // postcss usados no resto desta classe, estes NUNCA passam por `abs()`.
    const classAttr = startTag.attrs?.class
    if (classAttr) {
      const bruto = this.ctx.html.slice(classAttr.startOffset, classAttr.endOffset)
      const aspas = /=(['"])/.exec(bruto)?.[1] ?? '"'
      const atual = el.attribs?.class ?? ''
      ms.overwrite(classAttr.startOffset, classAttr.endOffset, `class=${aspas}${atual} ${className}${aspas}`)
    } else {
      const at = startTag.startOffset + 1 + el.name.length
      ms.appendLeft(at, ` class="${className}"`)
    }
    this.edits++
  }

  /**
   * Garante que existe um @media para o breakpoint NA FONTE informada e põe a
   * regra dentro dele. Bloco novo entra respeitando a convenção do arquivo:
   * desktop-first => max-width decrescente; mobile-first => min-width crescente.
   *
   * A fonte é PARÂMETRO, não escolha interna: com N folhas, "onde nasce uma
   * regra nova" é decisão da política (policy.ts), e o Editor nunca deve
   * adivinhá-la — adivinhar foi exatamente o que fez o bloco novo nascer na
   * folha errada enquanto existia a fonte de compatibilidade.
   */
  ensureMedia(
    fonte: FonteCss,
    px: number,
    kind: 'min' | 'max',
    selector: string,
    decls: Record<string, string>,
  ): { placedAfter: number | 'início' } {
    const params = `(${kind}-width: ${px}px)`

    const existente = findMedia(fonte, params)
    if (existente) {
      this.addRuleTo(existente, selector, decls)
      return { placedAfter: px }
    }

    const info = detectConvention(this.ctx)
    // FILTRO OBRIGATÓRIO por fonte: `info.bps` agora traz breakpoints de
    // QUALQUER fonte do documento (Task 3), mas `b.node.source` tem offsets
    // relativos ao texto DAQUELA fonte — pegar emprestado um nó de outra
    // folha como âncora e somar `fonte.base` (a base do HTML) ao offset dele
    // aponta pra uma posição sem sentido dentro do HTML e corrompe a
    // marcação (achado do review: `}` injetado dentro de um atributo). Um
    // breakpoint só serve de âncora se pertencer à MESMA fonte em que este
    // bloco vai nascer.
    const mesmoTipo = info.bps.filter(b => b.kind === kind && b.fonte === fonte)
    if (mesmoTipo.length === 0) {
      throw new Error(`${nomeDaFonte(fonte)} não tem nenhum @media com ${kind}-width nesta fonte para servir de âncora`)
    }

    const desktopFirst = info.convention !== 'mobile-first'
    const ordenados = [...mesmoTipo].sort((a, b) => (desktopFirst ? b.px - a.px : a.px - b.px))

    let ancora: (typeof ordenados)[number] | null = null
    for (const b of ordenados) {
      if (desktopFirst ? b.px > px : b.px < px) ancora = b
      else break
    }

    const primeiro = ordenados[0]!
    const ms = this.msFor(fonte)
    const ind = indentOf((ancora ?? primeiro).node)
    const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ')
    const bloco = `\n${ind}@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}`

    if (ancora) {
      ms.appendLeft(abs(fonte, ancora.node.source!.end!.offset), bloco)
    } else {
      // No anchor: insert before first existing @media block.
      // The insertion offset already points after the whitespace that precedes @media in the file,
      // so we cannot add indentation at the start. Instead, we build @media directly and close
      // with \n${ind} to reposition the original block correctly.
      ms.appendRight(
        abs(fonte, primeiro.node.source!.start!.offset),
        `@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}\n${ind}`,
      )
    }

    this.edits++
    return { placedAfter: ancora ? ancora.px : 'início' }
  }

  /**
   * Sobrescreve um intervalo bruto do arquivo HTML. Usado por operações de
   * HTML (ex.: texto de elemento, em text.ts) — diferente das outras
   * operações desta classe, que sempre trabalham em cima de nós do postcss.
   * `MagicString.overwrite` lança quando início === fim (intervalo vazio);
   * esse é o caso do elemento sem conteúdo, então usamos `appendLeft` ali.
   */
  overwriteRange(inicio: number, fim: number, texto: string): void {
    const ms = this.msDoHtml()
    if (inicio === fim) ms.appendLeft(inicio, texto)
    else ms.overwrite(inicio, fim, texto)
    this.edits++
  }
}
