/**
 * Monta a barra de ferramentas completa (cor, tipografia, espaçamento) a
 * partir dos dados declarativos de `typography.ts`/`spacing.ts`/`color.ts` —
 * nenhum `if (prop === 'font-size') ... else if (prop === 'margin-top')`
 * aqui: dois motores genéricos (`passo` e `opcoes`) leem os `Controle[]` e
 * decidem tudo a partir do campo `tipo`.
 *
 * Ergonomia: os três grupos entram como `<details>` colapsáveis — zero JS
 * extra pro colapsar/expandir (nativo do navegador, leve pro bundle) — e só
 * o grupo relevante ao TIPO do elemento clicado abre sozinho (texto abre
 * Tipografia; container abre Espaçamento; Cor fica sempre alcançável, um
 * clique de distância). Isso mantém a barra pequena por padrão mesmo tendo
 * muito mais controle que o painel do M1 — e o reposicionamento de
 * `layout.ts` garante que, aberta ou não, ela nunca cobre o elemento.
 */
import type { StampedRule } from '../../server/stamp.js'
import type { PatchRequest } from '../../server/policy.js'
import { resolveGoverning } from '../cascade.js'
import { stepDeclaredValue, scaleDeclaredValue, isClampValue, parseDeclaredNumber, unitScale } from '../css-value.js'
import { fatorDoPasso } from '../keyboard.js'
import { variaveisDeCor, montarPegaCor } from './color.js'
import { TIPOGRAFIA, type Controle } from './typography.js'
import { ESPACAMENTO } from './spacing.js'

export interface ContextoDoPainel {
  el: Element
  rules: StampedRule[]
  mediaAtual: string | null
  zkId: number
  /** `seletorDe(el)` já calculado por quem chama — evita import circular com overlay.ts. */
  seletorPadrao: string
  enviar: (req: PatchRequest) => void
  /** Handoff pra IA (grupo "Pedir pra IA") — envia o pedido em português já com o contexto coletado. Ver overlay.ts. */
  enviarHandoff: (pedido: string) => void
}

/** `line-height: normal` é o valor inicial de verdade — tratamos como 1 (o mesmo que a maioria dos navegadores renderiza). */
function valorComputadoNormalizado(el: Element, prop: string): string {
  const bruto = getComputedStyle(el).getPropertyValue(prop).trim()
  return bruto === 'normal' ? '1' : bruto
}

function pedidoDeEstilo(ctx: ContextoDoPainel, prop: string, value: string): PatchRequest {
  const gov = resolveGoverning(ctx.el, prop, ctx.rules, ctx.mediaAtual)
  const selector = gov?.selector ?? ctx.seletorPadrao
  return { kind: 'style', selector, prop, value, media: ctx.mediaAtual, targetSelector: selector, zkId: ctx.zkId }
}

/** Valor de referência pro controle: o declarado na regra governante, senão o computado (senão um zero na unidade do controle). */
function valorDeReferencia(ctx: ContextoDoPainel, c: Controle): string {
  const gov = resolveGoverning(ctx.el, c.prop, ctx.rules, ctx.mediaAtual)
  if (gov?.value) return gov.value
  const computado = valorComputadoNormalizado(ctx.el, c.prop)
  return computado || `0${c.unidade ?? ''}`
}

/**
 * Converte o NÚMERO de um valor declarado (`dim.num`, na unidade que o autor
 * usou) pro equivalente na `unidadeBase` em que o CONTROLE calibrou sua
 * `faixa` (ex.: margem sempre pensa a faixa em px, mesmo quando o autor
 * escreveu `1rem`). Mesma tabela de `stepDeclaredValue` — não é conversão
 * física exata, é a escala CALIBRADA pra que a régua do slider faça sentido
 * visual em qualquer unidade que o autor tenha usado.
 */
function paraUnidadeBase(dim: { num: number; unit: string }, unidadeBase: string): number {
  return dim.num * (unitScale(unidadeBase || '') / unitScale(dim.unit))
}

/**
 * Slider (M2) — substitui a exploração "às cegas" dos botões A−/A+ por
 * arrastar até o valor certo. Dois caminhos, escolhidos por `ehClamp`:
 *
 * - Aditivo (valor simples, ex. `16px`, `1.2rem`): a faixa do slider é
 *   ABSOLUTA na `unidadeBase` do controle (ex. margem sempre em px, 0–200);
 *   a posição atual do valor declarado é convertida pra essa mesma escala
 *   (`paraUnidadeBase`), e mover o slider vira um DELTA passado pro mesmo
 *   `stepDeclaredValue` que os botões A−/A+ já usam — a unidade do autor
 *   nunca muda, só o número.
 * - Multiplicativo (`clamp(...)`): não existe leitura óbvia de "deslocar
 *   um clamp por X unidades" (a intenção do autor é a FORMA da curva, não
 *   um deslocamento uniforme — mesmo motivo que bloqueia o passo aditivo
 *   pra clamp em `stepDeclaredValue`). O slider aqui controla a ESCALA:
 *   `scaleDeclaredValue` multiplica os três argumentos do clamp pelo fator
 *   entre o valor alvo e o computado atual — o mesmo cálculo que o A+/A- de
 *   font-size já faz em overlay.ts (`enviarPasso`), generalizado pra
 *   qualquer propriedade aqui.
 *
 * GRAVAÇÃO SÓ AO SOLTAR: arrastar dispara um evento `input` por frame de
 * movimento — dezenas por arraste. Gravar em CADA `input` geraria dezenas de
 * commits git e escritas em disco por um único gesto do usuário (o problema
 * que motivou trocar os botões de passo por slider começaria de novo, só que
 * pior). O preview (texto de `.zk-valor`) atualiza a cada `input` — só o
 * `change` (soltar o mouse/dedo, ou mover com as setas do teclado com o
 * slider focado) chama `ctx.enviar`. Prova: test/client/panel.test.ts,
 * "slider grava só ao soltar" — simula vários `input` seguidos de um
 * `change` e conta exatamente um patch enviado.
 */
function montarSlider(
  ctx: ContextoDoPainel,
  c: Controle,
  candidato: string,
  unidadeBase: string,
  valorAtual: HTMLElement,
  ehClamp: boolean,
): HTMLInputElement {
  const faixa = c.faixa!
  const slider = document.createElement('input')
  slider.type = 'range'
  slider.className = 'zk-slider'
  slider.min = String(faixa.min)
  slider.max = String(faixa.max)
  slider.step = String(faixa.step)

  const computarValor = (posicao: number): string | null => {
    if (ehClamp) {
      const computado = parseFloat(valorComputadoNormalizado(ctx.el, c.prop))
      if (!Number.isFinite(computado) || computado === 0) return null
      const r = scaleDeclaredValue(candidato, posicao / computado)
      return r.ok ? r.value : null
    }
    const dim = parseDeclaredNumber(candidato)
    const baseAtual = dim ? paraUnidadeBase(dim, unidadeBase) : 0
    const r = stepDeclaredValue(candidato, posicao - baseAtual, unidadeBase)
    return r.ok ? r.value : null
  }

  const posicaoInicial = ehClamp
    ? parseFloat(valorComputadoNormalizado(ctx.el, c.prop))
    : (() => {
        const dim = parseDeclaredNumber(candidato)
        return dim ? paraUnidadeBase(dim, unidadeBase) : 0
      })()
  const posicaoValida = Number.isFinite(posicaoInicial) ? posicaoInicial : 0
  slider.value = String(Math.min(faixa.max, Math.max(faixa.min, posicaoValida)))

  // Preview local a cada arrasto — NUNCA envia ao servidor (ver comentário acima).
  slider.addEventListener('input', () => {
    const valor = computarValor(Number(slider.value))
    if (valor !== null) valorAtual.textContent = valor
  })

  // Só aqui o patch sai — ao soltar (mouse/touch) ou mover com teclado focado no slider.
  slider.addEventListener('change', () => {
    const valor = computarValor(Number(slider.value))
    if (valor !== null) ctx.enviar(pedidoDeEstilo(ctx, c.prop, valor))
  })

  return slider
}

function montarControlePasso(ctx: ContextoDoPainel, c: Controle): HTMLElement {
  const linha = document.createElement('div')
  linha.className = 'zk-controle'
  linha.setAttribute('data-prop', c.prop)

  const rotulo = document.createElement('span')
  rotulo.className = 'zk-rotulo'
  rotulo.textContent = c.rotulo
  linha.append(rotulo)

  const candidato = valorDeReferencia(ctx, c)
  const passo = c.passo ?? 1
  // Unidade em que `c.passo` foi CALIBRADO (ex.: ESPAÇAMENTO pensa em px) —
  // stepDeclaredValue reescala o passo quando o valor declarado está numa
  // unidade diferente (rem/em/%/sem unidade/vw/vh), pra nunca aplicar o
  // mesmo número de px cru a um rem (16px virando 80px). Sem `c.unidade`
  // (line-height, opacity), a calibração é "sem unidade" — a mesma notação
  // fracionária de sempre.
  const unidadeBase = c.unidade ?? ''

  // checagem de ajustabilidade sem mudar nada (passo 0 = mesma notação de volta)
  const checagem = stepDeclaredValue(candidato, 0, unidadeBase)
  // clamp() é bloqueado por stepDeclaredValue de propósito (o passo aditivo
  // não tem leitura óbvia sobre os três argumentos) mas TEM um caminho vivo
  // aqui: o slider multiplicativo (ver montarSlider). Só calc()/var() (e
  // qualquer outra notação sem parse) ficam de fato bloqueados.
  const ehClamp = !checagem.ok && isClampValue(candidato)

  if (!checagem.ok && !ehClamp) {
    const aviso = document.createElement('span')
    aviso.className = 'aviso zk-aviso-controle'
    aviso.textContent = checagem.message
    linha.append(aviso)
    return linha
  }

  const valorAtual = document.createElement('span')
  valorAtual.className = 'zk-valor'
  valorAtual.textContent = candidato
  linha.append(valorAtual)

  // Botões A−/A+ (passo fino, clique único) só existem no caminho aditivo —
  // clamp não tem "passo uniforme" com leitura óbvia, mesma decisão de
  // stepDeclaredValue. O slider (abaixo) cobre a exploração de clamp.
  if (!ehClamp) {
    const botaoMenos = document.createElement('button')
    botaoMenos.type = 'button'
    botaoMenos.className = 'zk-menos'
    botaoMenos.textContent = '−'
    botaoMenos.addEventListener('click', (e: MouseEvent) => {
      const r = stepDeclaredValue(candidato, -passo, unidadeBase, fatorDoPasso(e))
      if (r.ok) { valorAtual.textContent = r.value; ctx.enviar(pedidoDeEstilo(ctx, c.prop, r.value)) }
    })

    const botaoMais = document.createElement('button')
    botaoMais.type = 'button'
    botaoMais.className = 'zk-mais'
    botaoMais.textContent = '+'
    botaoMais.addEventListener('click', (e: MouseEvent) => {
      const r = stepDeclaredValue(candidato, passo, unidadeBase, fatorDoPasso(e))
      if (r.ok) { valorAtual.textContent = r.value; ctx.enviar(pedidoDeEstilo(ctx, c.prop, r.value)) }
    })

    linha.append(botaoMenos, botaoMais)
  }

  // Slider: só quando o controle declarou uma `faixa` (nem toda propriedade
  // tem um intervalo prático óbvio — omissão deliberada, ver typography.ts).
  if (c.faixa) {
    linha.append(montarSlider(ctx, c, candidato, unidadeBase, valorAtual, ehClamp))
  }

  return linha
}

function montarControleOpcoes(ctx: ContextoDoPainel, c: Controle): HTMLElement {
  const linha = document.createElement('div')
  linha.className = 'zk-controle'
  linha.setAttribute('data-prop', c.prop)

  const rotulo = document.createElement('span')
  rotulo.className = 'zk-rotulo'
  rotulo.textContent = c.rotulo
  linha.append(rotulo)

  const gov = resolveGoverning(ctx.el, c.prop, ctx.rules, ctx.mediaAtual)
  const atual = gov?.value ?? valorComputadoNormalizado(ctx.el, c.prop)

  const select = document.createElement('select')
  select.className = 'zk-select'
  for (const opcao of c.opcoes ?? []) {
    const optEl = document.createElement('option')
    optEl.value = opcao
    optEl.textContent = opcao
    if (opcao === atual) optEl.selected = true
    select.append(optEl)
  }
  select.addEventListener('change', () => ctx.enviar(pedidoDeEstilo(ctx, c.prop, select.value)))
  linha.append(select)
  return linha
}

function montarControle(ctx: ContextoDoPainel, c: Controle): HTMLElement {
  return c.tipo === 'opcoes' ? montarControleOpcoes(ctx, c) : montarControlePasso(ctx, c)
}

const RÓTULOS_COR: Record<string, string> = {
  color: 'Texto', 'background-color': 'Fundo', 'border-color': 'Borda',
}

function montarGrupoCor(root: ShadowRoot, ctx: ContextoDoPainel): HTMLElement {
  const vars = variaveisDeCor(ctx.rules)
  const container = document.createElement('div')
  container.className = 'zk-grupo-cor'

  for (const prop of ['color', 'background-color', 'border-color']) {
    const gov = resolveGoverning(ctx.el, prop, ctx.rules, ctx.mediaAtual)
    const atual = gov?.value ?? valorComputadoNormalizado(ctx.el, prop)

    const linha = document.createElement('div')
    linha.className = 'zk-controle zk-controle-cor'
    linha.setAttribute('data-prop', prop)

    const rotulo = document.createElement('span')
    rotulo.className = 'zk-rotulo'
    rotulo.textContent = RÓTULOS_COR[prop] ?? prop
    linha.append(rotulo)

    linha.append(montarPegaCor(root, vars, atual, v => ctx.enviar(pedidoDeEstilo(ctx, prop, v))))
    container.append(linha)
  }
  return container
}

/**
 * Estado que o usuário deixou cada grupo NA ÚLTIMA VEZ que mexeu nele —
 * módulo (não por elemento): trocar de seleção reconstrói a barra do zero
 * (`innerHTML` limpo em `renderizarSelecao`), então sem isto o grupo "Cor"
 * sempre voltaria fechado mesmo que o usuário acabasse de abri-lo pra editar
 * o elemento anterior. Observação de uso do relatório
 * .superpowers/sdd/m2/barra-ajustes-report.md: mudar uma cor custava 3
 * cliques (selecionar, abrir Cor, clicar na amostra) porque o grupo sempre
 * nascia fechado — lembrar a ÚLTIMA escolha do usuário elimina o clique de
 * abrir de novo pras próximas seleções na mesma sessão, sem inventar
 * heurística nova por tipo de elemento (que já existe e continua sendo o
 * PONTO DE PARTIDA — isto só entra depois que o usuário toca o `<details>`
 * pela primeira vez). Escopo de sessão (recarregar a página esquece) — nunca
 * vai ao disco, é só UI.
 */
const estadoLembradoDoGrupo = new Map<string, boolean>()

/** `<details>` colapsável — `aberto` decide o estado inicial (heurística por tipo de elemento), a não ser que o usuário já tenha decidido diferente nesta sessão (ver `estadoLembradoDoGrupo`). */
function montarGrupo(titulo: string, conteudo: HTMLElement, aberto: boolean): HTMLElement {
  const details = document.createElement('details')
  details.className = 'zk-grupo'
  details.open = estadoLembradoDoGrupo.get(titulo) ?? aberto

  const summary = document.createElement('summary')
  summary.textContent = titulo
  details.append(summary, conteudo)
  details.addEventListener('toggle', () => estadoLembradoDoGrupo.set(titulo, details.open))
  return details
}

/**
 * Grupo "Pedir pra IA" — a função que resolve a dor original: em vez de
 * descrever a seção em texto pra IA (e gastar cinco prompts até acertar), o
 * usuário aponta o elemento, escreve o pedido aqui, e a ferramenta gera o
 * contexto cirúrgico sozinha. Sem motor genérico de passo/opções — é um
 * campo de texto e um botão, não um controle de estilo.
 */
function montarGrupoHandoff(ctx: ContextoDoPainel): HTMLElement {
  const c = document.createElement('div')
  c.className = 'zk-ia'

  const t = document.createElement('textarea')
  t.className = 'zk-ia-tx'
  t.placeholder = 'o que você quer aqui?'
  t.rows = 2

  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = 'Pedir pra IA'
  b.addEventListener('click', () => {
    const p = t.value.trim()
    if (p) ctx.enviarHandoff(p)
  })

  c.append(t, b)
  return c
}

const TAGS_DE_TEXTO = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'em', 'strong', 'b', 'i', 'li'])

/**
 * Qual grupo abre sozinho — só um, pra manter a barra pequena por padrão
 * mesmo com muito mais controle que o painel do M1. Texto abre Tipografia
 * (é o que se edita primeiro num título/parágrafo); qualquer outra coisa
 * (div, section, article...) abre Espaçamento, mais relevante pra um
 * container. Cor nunca abre sozinha — cabe ao usuário pedir, mas continua a
 * um clique.
 */
function grupoRelevantePara(el: Element): 'tipografia' | 'espacamento' {
  return TAGS_DE_TEXTO.has(el.tagName.toLowerCase()) ? 'tipografia' : 'espacamento'
}

/**
 * Monta a barra inteira: Cor (sempre primeiro — o grupo mais fácil de
 * errar, então fica logo à mão), Tipografia e Espaçamento. `font-size` fica
 * de fora do grupo de Tipografia aqui: continua coberto pelo stepper A+/A-
 * histórico (overlay.ts), que já resolve o mesmo caso — duas UIs pra
 * mexer na mesma propriedade só confundiria.
 */
export function montarPainel(root: ShadowRoot, ctx: ContextoDoPainel): HTMLElement {
  const barra = document.createElement('div')
  barra.className = 'zk-barra'

  const relevante = grupoRelevantePara(ctx.el)

  const tipografiaSemFontSize = TIPOGRAFIA.filter(c => c.prop !== 'font-size')
  const conteudoTipografia = document.createElement('div')
  for (const c of tipografiaSemFontSize) conteudoTipografia.append(montarControle(ctx, c))

  const conteudoEspacamento = document.createElement('div')
  for (const c of ESPACAMENTO) conteudoEspacamento.append(montarControle(ctx, c))

  barra.append(
    montarGrupo('Cor', montarGrupoCor(root, ctx), false),
    montarGrupo('Tipografia', conteudoTipografia, relevante === 'tipografia'),
    montarGrupo('Espaçamento', conteudoEspacamento, relevante === 'espacamento'),
    montarGrupo('Pedir pra IA', montarGrupoHandoff(ctx), false),
  )

  return barra
}

export { TIPOGRAFIA, ESPACAMENTO }
export type { Controle }
