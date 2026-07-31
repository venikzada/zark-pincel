/**
 * Grupo de COR do painel — o mais fácil de errar. Regra inegociável: clicar
 * numa variável do arquivo emite `var(--nome)`, NUNCA o hex resolvido. O
 * erro clássico dos editores visuais é converter toda cor para um espaço
 * só (`hsl()`, hex) e apagar o design system do arquivo no caminho — aqui
 * a notação do autor é o que entra no arquivo, sempre.
 */
import type { StampedRule } from '../../server/stamp.js'

export interface VariavelCor {
  nome: string
  valor: string
}

// Lista fechada dos 148 nomes de cor do CSS Color Module (Level 4) + os dois
// nomes especiais. Uma tabela de dados, não um regex frouxo — assim `24px`,
// `sans-serif` e `clamp(...)` nunca são confundidos com cor por acidente de
// regex genérico demais.
const NOMES_DE_COR = new Set([
  'transparent', 'currentcolor', 'inherit',
  'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black',
  'blanchedalmond', 'blue', 'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse',
  'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan', 'darkblue', 'darkcyan',
  'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta',
  'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen',
  'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink',
  'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen',
  'fuchsia', 'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow',
  'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory', 'khaki', 'lavender',
  'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
  'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon',
  'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue',
  'lightyellow', 'lime', 'limegreen', 'linen', 'magenta', 'maroon', 'mediumaquamarine',
  'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen', 'mediumslateblue',
  'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream',
  'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange',
  'orangered', 'orchid', 'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred',
  'papayawhip', 'peachpuff', 'peru', 'pink', 'plum', 'powderblue', 'purple', 'rebeccapurple',
  'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown', 'seagreen', 'seashell',
  'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen',
  'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet', 'wheat', 'white',
  'whitesmoke', 'yellow', 'yellowgreen',
])

const RE_HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RE_FUNCAO_DE_COR = /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(/i
const RE_VAR = /^var\(\s*--[\w-]+/i

/** Reconhece as notações de cor que aparecem em CSS real — não converte nada, só classifica. */
export function ehCor(valor: string): boolean {
  const texto = valor.trim()
  if (texto === '') return false
  if (RE_HEX.test(texto)) return true
  if (RE_FUNCAO_DE_COR.test(texto)) return true
  if (RE_VAR.test(texto)) return true
  return NOMES_DE_COR.has(texto.toLowerCase())
}

/**
 * Variáveis CSS do arquivo cujo valor é cor — lidas das regras `:root` de
 * `__ZK_RULES` e resolvidas com `getComputedStyle`, nunca lidas de um mapa
 * próprio: `getComputedStyle` é a MESMA fonte que o navegador usa pra pintar
 * a página, então a amostra nunca diverge do que está na tela.
 */
export function variaveisDeCor(rules: StampedRule[]): VariavelCor[] {
  const nomes = new Set<string>()
  for (const r of rules) {
    if (r.selector !== ':root') continue
    for (const p of r.props) {
      if (p.startsWith('--')) nomes.add(p)
    }
  }

  const estiloRaiz = getComputedStyle(document.documentElement)
  const vars: VariavelCor[] = []
  for (const nome of nomes) {
    const valor = estiloRaiz.getPropertyValue(nome).trim()
    if (ehCor(valor)) vars.push({ nome, valor })
  }
  return vars
}

/**
 * Monta o pega-cor: as variáveis do arquivo primeiro (amostras clicáveis,
 * cada uma emitindo `var(--nome)` — NUNCA o hex), e só depois um
 * `<input type="color">` como saída de escape pra quando nenhuma variável
 * serve. Se `atual` já é `var(--algumNome)` de uma das `vars`, essa amostra
 * é marcada como selecionada — nunca mostramos o hex computado no lugar
 * dela.
 */
export function montarPegaCor(
  _root: ShadowRoot | HTMLElement,
  vars: VariavelCor[],
  atual: string,
  aoEscolher: (v: string) => void,
): HTMLElement {
  const container = document.createElement('div')
  container.className = 'zk-pega-cor'

  const amostras = document.createElement('div')
  amostras.className = 'zk-amostras'
  for (const v of vars) {
    const amostra = document.createElement('button')
    amostra.type = 'button'
    amostra.className = 'zk-amostra'
    amostra.title = `${v.nome} (${v.valor})`
    amostra.setAttribute('data-var', v.nome)
    amostra.style.background = v.valor
    if (atual.trim() === `var(${v.nome})`) amostra.classList.add('zk-amostra-selecionada')
    amostra.addEventListener('click', () => aoEscolher(`var(${v.nome})`))
    amostras.append(amostra)
  }
  container.append(amostras)

  // Saída de escape: só entra em jogo se o usuário quiser um valor fora do
  // design system. O valor do input só reflete o `atual` quando ele já é
  // hex de verdade — uma variável nunca "empresta" seu hex resolvido pro
  // input, pra não sugerir visualmente que a cor não é mais a variável.
  const escape = document.createElement('input')
  escape.type = 'color'
  escape.className = 'zk-escape-cor'
  const atualEhHex = /^#([0-9a-f]{3,4}|[0-9a-f]{6})$/i.test(atual.trim())
  escape.value = atualEhHex ? normalizarHexParaInput(atual.trim()) : '#000000'
  escape.addEventListener('input', () => aoEscolher(escape.value))
  container.append(escape)

  return container
}

/** `<input type="color">` só aceita #rrggbb — normaliza #rgb pra essa forma. */
function normalizarHexParaInput(hex: string): string {
  if (hex.length === 4) {
    const [, r, g, b] = hex
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return hex.slice(0, 7)
}
