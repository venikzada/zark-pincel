/**
 * Transformação do valor DECLARADO (a notação do autor) ao aplicar um passo
 * de ajuste (A+/A-). Decidido em .superpowers/sdd/m15-correcoes/c4-clamp-e-chrome-report.md:
 * o passo escala a notação, nunca o computado — um `clamp(2.6rem, 7vw, 5.4rem)`
 * vira outro clamp proporcional, não um px achatado.
 *
 * `clamp(a, b, c)` e um valor simples (`24px`, `2rem`) são o MESMO caso: um
 * ou três números com unidade, cada um escalado pelo mesmo fator, preservando
 * a própria unidade. `calc()`, `min()`, `max()` e `var(--x)` não têm forma
 * segura de escalar nesta rodada — ficam bloqueados de propósito.
 */

/** Resultado de escalar com sucesso: o novo valor, na mesma notação do autor. */
export interface ScaledValue {
  ok: true
  value: string
}

/** Notação que este passo não sabe escalar com segurança. */
export interface UnsupportedValue {
  ok: false
  message: string
}

export type ScaleResult = ScaledValue | UnsupportedValue

export const VALUE_NOT_ADJUSTABLE_MESSAGE =
  'valor calculado ou dependente de variável CSS — ajuste pelo código ou peça pra IA fazer esse ajuste.'

interface Dimension {
  num: number
  unit: string
}

// Número (com sinal e decimal opcionais) seguido de unidade opcional
// (px, rem, vw, %, ...). A âncora ^...$ garante que é a string INTEIRA — um
// argumento de clamp com qualquer coisa a mais (ex.: "1rem + 2px") não bate
// e cai no bloqueio, em vez de escalar só o primeiro número e produzir CSS
// quebrado.
const RE_DIMENSION = /^(-?\d*\.?\d+)([a-z%]*)$/i

function parseDimension(texto: string): Dimension | null {
  const m = RE_DIMENSION.exec(texto.trim())
  if (!m) return null
  const [, num, unit] = m
  if (num === undefined) return null
  return { num: Number(num), unit: unit ?? '' }
}

/** No máximo 3 casas decimais, sem zero à direita (2.660 -> "2.66", 3.000 -> "3"). */
function formatNumber(n: number): string {
  return String(Math.round(n * 1000) / 1000)
}

function formatDimension(d: Dimension, fator: number): string {
  return `${formatNumber(d.num * fator)}${d.unit}`
}

// clamp(a, b, c) — os três argumentos, sem vírgula interna (todo argumento
// suportado é uma dimensão simples; um argumento com calc()/var() aninhado
// não bate no formato de dimensão de cada grupo e o clamp inteiro é bloqueado).
const RE_CLAMP = /^clamp\(\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*\)$/i

// calc()/min()/max()/var() não têm transformação decidida nesta rodada —
// nem soltos, nem aninhados dentro de um clamp (o RE_CLAMP já bloqueia esse
// caso ao falhar o parse de dimensão do argumento, mas a checagem explícita
// aqui cobre um valor que usa essas funções fora de qualquer clamp).
const RE_UNSUPPORTED = /\b(calc|min|max)\(|var\(/i

/**
 * Escala o valor DECLARADO pelo `fator` (razão entre o computado desejado e
 * o computado atual — ver resolveGoverning/Governing.value pra origem do
 * texto). `clamp(...)` escala os três argumentos; um valor simples escala o
 * único número; qualquer outra coisa (calc/min/max/var, palavra-chave, etc.)
 * devolve bloqueado — nunca inventa uma transformação para notação
 * desconhecida.
 */
export function scaleDeclaredValue(declared: string, fator: number): ScaleResult {
  const texto = declared.trim()

  const clamp = RE_CLAMP.exec(texto)
  if (clamp) {
    const [, a, b, c] = clamp
    const dims = [a, b, c].map(arg => (arg === undefined ? null : parseDimension(arg)))
    if (dims[0] && dims[1] && dims[2]) {
      const escalados = [dims[0], dims[1], dims[2]].map(d => formatDimension(d, fator))
      return { ok: true, value: `clamp(${escalados.join(', ')})` }
    }
    return { ok: false, message: VALUE_NOT_ADJUSTABLE_MESSAGE }
  }

  if (RE_UNSUPPORTED.test(texto)) {
    return { ok: false, message: VALUE_NOT_ADJUSTABLE_MESSAGE }
  }

  const dim = parseDimension(texto)
  if (!dim) return { ok: false, message: VALUE_NOT_ADJUSTABLE_MESSAGE }

  return { ok: true, value: formatDimension(dim, fator) }
}

/** Só classifica a notação (clamp/simples vs. não suportada) — não escala nada de verdade. */
export function isStepAdjustable(declared: string): boolean {
  return scaleDeclaredValue(declared, 1).ok
}

/**
 * Escala relativa de cada unidade pro passo aditivo — calibrada pra que o
 * MESMO `passo` configurado (pensado em px, ex.: 4 nas tabelas de
 * ESPAÇAMENTO) produza um salto que faça sentido também quando o autor
 * escreveu o valor em outra notação. Sem isto, um passo de 4 aplicado cru a
 * `1rem` vira `5rem` (16px → 80px) — um salto de 5x, não os +4px que o
 * usuário pediu. `''` é o valor sem unidade (line-height, opacity — já
 * fracionário, passo pequeno de sempre). Decidido em
 * .superpowers/sdd/m2/barra-ajustes-report.md.
 */
const ESCALA_POR_UNIDADE: Record<string, number> = {
  px: 4,
  rem: 0.25,
  em: 0.25,
  '%': 1,
  '': 0.05,
  vw: 0.5,
  vh: 0.5,
}

function escalaDaUnidade(unidade: string): number {
  return ESCALA_POR_UNIDADE[unidade] ?? ESCALA_POR_UNIDADE.px!
}

/**
 * Versão exportada de `escalaDaUnidade` — usada pelo slider do painel (M2)
 * para converter o NÚMERO de um valor declarado (`dim.num`, numa unidade
 * qualquer) para o equivalente na unidade em que o controle calibrou seu
 * range (`unidadeBase`), e vice-versa. Mesma tabela, mesmo raciocínio de
 * `stepDeclaredValue`: não é conversão física exata (1rem = 16px), é a
 * escala CALIBRADA pra que o mesmo gesto pareça equivalente entre unidades.
 */
export function unitScale(unidade: string): number {
  return escalaDaUnidade(unidade)
}

/** Reconhece `clamp(a, b, c)` sem escalar nada — usado pelo slider (M2) pra decidir entre o caminho aditivo (stepDeclaredValue) e o multiplicativo (scaleDeclaredValue). */
export function isClampValue(declared: string): boolean {
  return RE_CLAMP.test(declared.trim())
}

/** Número e unidade de um valor SIMPLES (não clamp/calc/var) — `null` quando não é uma dimensão reconhecível. Usado pelo slider (M2) pra calcular a posição inicial dele a partir do valor declarado. */
export function parseDeclaredNumber(declared: string): { num: number; unit: string } | null {
  return parseDimension(declared)
}

/**
 * Passo ADITIVO sobre a notação do autor — usado pelos controles de
 * tipografia/espaçamento do painel (M2): `margin-top`, `padding`, `gap`,
 * `line-height`, `letter-spacing`, `opacity`, `border-radius`. Diferente de
 * `scaleDeclaredValue` (que MULTIPLICA por um fator, o caso do font-size
 * histórico), este soma um incremento na MESMA unidade do valor declarado —
 * a unidade NUNCA muda. `clamp()` não entra aqui: um passo aditivo sobre os
 * três argumentos de um clamp não tem leitura óbvia (a intenção do autor com
 * o clamp é a FORMA da curva, não um deslocamento uniforme) — fica
 * bloqueado, mesma mensagem de sempre.
 *
 * `unidadeBase` é a unidade em que `passo` foi CALIBRADO por quem chama (ex.:
 * o painel calibra os passos de ESPAÇAMENTO pensando em px). Quando o valor
 * declarado está numa unidade diferente, o passo é reescalado pela razão
 * `escala(unidadeDoValor) / escala(unidadeBase)` — preservando a MAGNITUDE
 * pretendida, não o número literal. Omitido (2 argumentos, o uso histórico
 * desta função), o passo é somado cru, sem reescalar — comportamento
 * inalterado para quem já calibra o próprio passo na unidade certa (ex.:
 * `letter-spacing` sempre chama com o valor já em `em`).
 *
 * `fator` multiplica o passo já reescalado — o mesmo `Shift`×10/`Alt`÷10 dos
 * botões A+/A- (ver `keyboard.ts#fatorDoPasso`), aplicado por igual aqui.
 */
export function stepDeclaredValue(
  declared: string,
  passo: number,
  unidadeBase?: string,
  fator = 1,
): ScaleResult {
  const texto = declared.trim()

  if (RE_CLAMP.test(texto) || RE_UNSUPPORTED.test(texto)) {
    return { ok: false, message: VALUE_NOT_ADJUSTABLE_MESSAGE }
  }

  const dim = parseDimension(texto)
  if (!dim) return { ok: false, message: VALUE_NOT_ADJUSTABLE_MESSAGE }

  const proporcao = unidadeBase === undefined ? 1 : escalaDaUnidade(dim.unit) / escalaDaUnidade(unidadeBase)
  const passoAjustado = passo * proporcao * fator

  return { ok: true, value: formatDimension({ num: dim.num + passoAjustado, unit: dim.unit }, 1) }
}
