/**
 * Monta o PROMPT em português que o usuário vê na barra e cola em qualquer
 * IA. É a segunda saída do handoff — a primeira continua sendo o JSON na fila
 * (`handoff-store.ts`) mais a linha curta de referência, que quem roda o
 * Claude Code na mesma pasta prefere porque gasta muito menos token.
 *
 * Mora no SERVIDOR pelo mesmo motivo que `htmlNoFonte`: metade do conteúdo do
 * prompt (o HTML como está no arquivo, os vizinhos, a linha exata) só existe
 * lendo o arquivo em disco — o DOM vivo carregaria o carimbo `data-zk-id`, o
 * preview inline e atributos postos por script da página. Como o prompt é
 * montado a partir de `ContextoComFonte`, ele herda essa garantia: nenhuma
 * string aqui vem do `outerHTML`.
 *
 * PADRÃO ADOTADO DO CLICKDECK (MIT — ver `third_party/clickdeck/NOTICE.md`):
 * o prompt informa explicitamente à IA a confiança de cada inferência e de
 * onde ela veio. As pistas do prompt NÃO têm o mesmo peso — a linha e o HTML foram
 * LIDOS do arquivo (fato), o XPath foi lido do DOM (fato), mas o seletor CSS
 * é uma INFERÊNCIA (pode atingir irmãos) e os fatos computados descrevem o
 * que está na TELA, não o que está escrito no CSS. Declarar isso evita o
 * modo de falha clássico: a IA tratar um palpite com a mesma confiança de um
 * fato e reescrever o arquivo errado.
 */
import type { ContextoComFonte } from './handoff-store.js'

/**
 * Teto do prompt inteiro, em caracteres. Não é sobre o limite de contexto de
 * nenhum modelo — é sobre CUSTO e ruído: um prompt que despeja o arquivo
 * inteiro faz a IA perder o pedido no meio do payload. ~4000 caracteres cabe
 * numa tela de leitura e ainda leva o elemento, os vizinhos e as regras.
 */
export const PROMPT_MAX_CHARS = 4000

/** Marca de corte — sempre explícita, nunca um truncamento silencioso. */
const MARCA = ' … [cortado: limite de tamanho do prompt]'

// Tetos POR CAMPO, somados de propósito bem abaixo de PROMPT_MAX_CHARS: sem
// eles, um único elemento com HTML gigante comeria o orçamento inteiro e as
// regras CSS (o que a IA mais precisa pra editar sem quebrar o design
// system) cairiam fora por acidente de ordem.
const T_PEDIDO = 400
const T_SELETOR = 200
const T_XPATH = 300
const T_ARQUIVO = 120
const T_HTML = 800
const T_VIZINHOS = 250
const T_REGRAS = 450
const T_FATOS = 400
const T_TEXTO = 150

/** Corta com marca explícita — nunca em silêncio. */
function cortar(texto: string, limite: number): string {
  if (texto.length <= limite) return texto
  return texto.slice(0, Math.max(0, limite - MARCA.length)) + MARCA
}

/** Uma regra por linha, com o `@media` de cada uma bem visível (ou a marca de regra base). */
function formatarRegras(ctx: ContextoComFonte): string {
  if (ctx.regras.length === 0) return '(nenhuma regra do arquivo bate neste elemento — o estilo vem de herança ou do padrão do navegador)'
  return ctx.regras
    .map(r => `- \`${r.selector}\` ${r.media ? `dentro de @media ${r.media}` : '(regra base, sem @media)'} — declara: ${r.props.join(', ')}`)
    .join('\n')
}

// Fatos que respondem "como isso aparece na tela agora": tamanho, tipografia
// e cor primeiro (é o que o dono pede ao mexer num elemento), o resto depois,
// até o teto. Ordem fixa — dois pedidos no mesmo elemento produzem o mesmo
// prompt, sem depender da ordem de iteração de um objeto.
const FATOS_EM_DESTAQUE = [
  'tag', 'rect-size', 'css-size', 'display', 'font-size', 'font-weight',
  'line-height', 'color', 'background-color', 'padding', 'margin', 'position',
]

function formatarFatos(ctx: ContextoComFonte): string {
  const facts = ctx.cssFacts
  const nomes = [
    ...FATOS_EM_DESTAQUE.filter(n => facts[n] !== undefined),
    ...Object.keys(facts).filter(n => !FATOS_EM_DESTAQUE.includes(n)).sort(),
  ]
  if (nomes.length === 0) return '(nenhum fato computado coletado)'
  return nomes.map(n => `- ${n}: ${facts[n]}`).join('\n')
}

export interface PromptInput {
  /** O que o usuário escreveu na barra, em português. */
  pedido: string
  /** Nome do arquivo HTML sendo editado (basename — o prompt não expõe o caminho da máquina do usuário). */
  arquivo: string
  /** Linha 1-based onde o elemento começa no arquivo; `null` quando não resolveu. */
  linhaNoArquivo: number | null
  /** Contexto de runtime + HTML do FONTE (nunca do DOM vivo). */
  ctx: ContextoComFonte
}

/**
 * Constrói o prompt final. Garantias, nesta ordem de prioridade:
 *
 * 1. O tamanho total NUNCA passa de `PROMPT_MAX_CHARS`.
 * 2. O pedido, a linha e o seletor SEMPRE sobrevivem (vivem no cabeçalho, que
 *    nunca é cortado pelo orçamento — só pelos seus próprios tetos, que são
 *    generosos).
 * 3. A instrução final de edição cirúrgica SEMPRE sobrevive (é reservada do
 *    orçamento ANTES do corpo, não depois).
 * 4. Todo corte é marcado.
 */
export function buildPrompt(entrada: PromptInput): string {
  const { ctx } = entrada
  const linha = entrada.linhaNoArquivo === null
    ? '(não foi possível resolver a linha — use o seletor e o XPath)'
    : String(entrada.linhaNoArquivo)

  const cabecalho = `# Pedido de edição cirúrgica — ZARK Pincel

## O QUE O USUÁRIO PEDIU
> ${cortar(entrada.pedido, T_PEDIDO)}

## ONDE MEXER
- arquivo: ${cortar(entrada.arquivo, T_ARQUIVO)}
- linha: ${linha} (onde a tag de abertura do elemento começa)
- seletor CSS: ${cortar(ctx.seletor, T_SELETOR)}
- XPath posicional: ${cortar(ctx.xpath, T_XPATH)}

## CONFIANÇA E ORIGEM DE CADA PISTA (leia antes de editar)
- linha, HTML do elemento e vizinhos — CONFIANÇA ALTA · origem: o ARQUIVO em disco, fatiado pelo parser. É byte a byte o que está gravado.
- XPath posicional — CONFIANÇA ALTA · origem: a posição do elemento no DOM. Desambigua irmãos idênticos ("qual dos N cards").
- seletor CSS — CONFIANÇA MÉDIA · origem: INFERIDO do id/classes do elemento. Pode atingir outros elementos além deste; confira antes de editar uma regra compartilhada.
- regras CSS listadas — CONFIANÇA ALTA sobre existirem, MÉDIA sobre qual vence: a cascata final depende de especificidade e ordem.
- fatos computados — CONFIANÇA ALTA sobre o que aparece na TELA agora, BAIXA como pista do que está ESCRITO no CSS (são valores já resolvidos pelo navegador).`

  const rodape = `## COMO EDITAR
- Edite só o necessário para atender ao pedido, no arquivo e na linha acima.
- Preserve a formatação, a indentação e a ordem dos atributos existentes.
- NÃO achate \`clamp()\`, \`var()\` ou \`calc()\` para um valor fixo — a notação do autor é intencional.
- NÃO use \`!important\`.
- Se o pedido for específico de um tamanho de tela, escreva na \`@media\` correspondente em vez de mudar a regra base.
- Se alguma pista de confiança MÉDIA/BAIXA for decisiva, diga qual e por quê antes de aplicar.`

  const blocos = [
    `## HTML DO ELEMENTO, COMO ESTÁ NO ARQUIVO
\`\`\`html
${cortar(ctx.htmlNoFonte, T_HTML)}
\`\`\``,
    `## VIZINHOS NO ARQUIVO (para desambiguar)
${cortar(ctx.htmlVizinhosNoFonte, T_VIZINHOS)}`,
    `## REGRAS CSS QUE GOVERNAM ESTE ELEMENTO
${cortar(formatarRegras(ctx), T_REGRAS)}`,
    `## FATOS COMPUTADOS (como está na tela agora)
${cortar(formatarFatos(ctx), T_FATOS)}`,
    `## BREAKPOINT ATIVO NO MOMENTO DO PEDIDO
${ctx.breakpointAtivo ? `@media ${ctx.breakpointAtivo}` : 'nenhum — a janela estava na faixa da regra base (desktop)'}`,
    `## TEXTO VISÍVEL DO ELEMENTO
${cortar(ctx.textoVisivel, T_TEXTO) || '(sem texto)'}`,
  ]

  // Orçamento do CORPO = o que sobra depois de reservar cabeçalho e rodapé.
  // É esta reserva (feita ANTES, não depois) que garante que o pedido, a
  // linha, o seletor e a instrução final nunca sejam a parte cortada.
  const separador = '\n\n'
  const orcamento = PROMPT_MAX_CHARS - cabecalho.length - rodape.length - separador.length * 2
  const corpo = cortar(blocos.join(separador), Math.max(0, orcamento))

  return [cabecalho, corpo, rodape].join(separador)
}
