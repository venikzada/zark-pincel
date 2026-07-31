import { activeMedia, resolveGoverning, specificityOf, applyWrittenValue, type Governing } from './cascade.js'
import { isStepAdjustable, scaleDeclaredValue, VALUE_NOT_ADJUSTABLE_MESSAGE } from './css-value.js'
import { PASSO_BASE, deltaDaTecla, estaDigitando } from './keyboard.js'
import { podeEditarTexto, iniciarEdicao } from './edit-text.js'
import { montarPainel } from './panel/index.js'
import { reposicionarPainel, limparPosicaoPainel, observarRedimensionamentoPainel } from './panel/layout.js'
import { coletarContexto } from './handoff.js'
import type { StampedRule } from '../server/stamp.js'
import type { PatchRequest } from '../server/policy.js'

/** ↑↓ ajustam, esc limpa — a mesma dica curta em qualquer seleção ajustável. */
const DICA_TECLADO = '<div class="dica">↑ ↓ ajusta · shift ×10 · alt ÷10 · esc limpa</div>'

const CLASSES_INTERNAS = /^zk-/

/**
 * Só é editável o que existe no arquivo fonte. Elemento criado por JavaScript
 * não tem data-zk-id, logo não tem onde ser gravado — e nós dizemos isso na cara
 * do usuário em vez de fingir que funcionou.
 */
export function selecionavel(el: Element): { ok: true } | { ok: false; motivo: string } {
  return el.hasAttribute('data-zk-id')
    ? { ok: true }
    : { ok: false, motivo: 'Este elemento foi criado por JavaScript e não existe no arquivo. Não há onde gravar a edição.' }
}

/**
 * Um elemento é "significativo" (candidato real a alvo de edição) quando tem
 * id, tem classe do AUTOR (não interna do pincel), ou é bloco. `em`/`span`/`a`
 * sem classe são só marcação de texto dentro de algo maior — quem clicou não
 * "percebeu" ter clicado neles, percebeu ter clicado no parágrafo/título.
 */
function elementoSignificativo(el: Element): boolean {
  if (el.id) return true
  if ([...el.classList].some(c => !CLASSES_INTERNAS.test(c))) return true

  // display computado: string vazia é o caso do happy-dom pra tags que a
  // folha de estilo padrão dele não define explicitamente (em, strong, span,
  // a, etc. — happy-dom só define display pra tags de bloco conhecidas). O
  // valor INICIAL da propriedade CSS `display` é `inline`, e é isso que
  // tratamos como fallback: não é um jeito de "passar no teste", é a mesma
  // semântica que um navegador real aplicaria a uma tag sem regra própria.
  const display = getComputedStyle(el).display || 'inline'
  return display !== 'inline'
}

/**
 * Sobe da folha devolvida por `elementFromPoint` até achar um ancestral
 * significativo E carimbado — nunca passa de `body`. Também nunca escolhe um
 * ancestral que ocupe mais de 40% do viewport no meio do caminho: se o PRÓXIMO
 * candidato for grande demais, para no último candidato menor (mesmo que ele
 * não seja "significativo" por si só) — subir até um container gigante seria
 * pior do que ficar na folha.
 */
function subirAteSignificativo(el: Element, viewportArea: number): Element {
  let atual = el
  while (atual !== document.body) {
    if (elementoSignificativo(atual) && atual.hasAttribute('data-zk-id')) break

    const pai = atual.parentElement
    if (!pai) break

    const r = pai.getBoundingClientRect()
    if (r.width * r.height > viewportArea * 0.4) break   // teto: não sobe pro candidato grande demais

    atual = pai
  }
  return atual
}

/** Se o candidato ocupa mais de 40% do viewport, ele é container: desce para o filho. */
export function escolherAlvo(el: Element, viewportArea: number, ponto?: { x: number; y: number }): Element {
  let atual = subirAteSignificativo(el, viewportArea)
  for (let i = 0; i < 4; i++) {
    const r = atual.getBoundingClientRect()
    if (r.width * r.height <= viewportArea * 0.4) break

    const carimbados = [...atual.children].filter(c => c.hasAttribute('data-zk-id'))
    if (carimbados.length === 0) break

    // Desce só para o filho SOB O CURSOR. Sem ponto, ou sem filho no ponto,
    // para no atual — pegar um irmão arbitrário selecionaria o elemento errado.
    const filho = ponto
      ? carimbados.find(c => {
          const b = c.getBoundingClientRect()
          return ponto.x >= b.left && ponto.x <= b.right && ponto.y >= b.top && ponto.y <= b.bottom
        })
      : undefined

    if (!filho) break
    atual = filho
  }
  return atual
}

/**
 * Lê o carimbo `data-zk-id` como número — é o índice que text.ts usa no
 * servidor para achar o elemento (mesma ordem de stamp.ts). `null` quando o
 * atributo não existe ou não é um inteiro válido; quem chama já garantiu
 * `podeEditarTexto` antes, então isto só protegeria contra um estado
 * inconsistente, não é um caminho esperado em uso normal.
 */
function zkIdDe(el: Element): number | null {
  const bruto = el.getAttribute('data-zk-id')
  if (bruto === null) return null
  const n = Number(bruto)
  return Number.isInteger(n) ? n : null
}

/** Seletor estável para o elemento: id > classes do autor > tag. */
export function seletorDe(el: Element): string {
  if (el.id) return `#${el.id}`

  const classes = [...el.classList].filter(c => !CLASSES_INTERNAS.test(c))
  if (classes.length) return classes.map(c => `.${c}`).join('')

  return el.tagName.toLowerCase()
}

/**
 * Breadcrumb pai/filho (M2) — sobe do elemento selecionado até o primeiro
 * ANCESTRAL carimbado (`data-zk-id`), pulando qualquer elemento no meio que
 * não tenha o atributo (não é editável, não é um destino válido). NUNCA
 * sobe além de `<body>`: o laço para antes de examinar `document.body`
 * (`atual !== document.body` falha exatamente quando `atual` é o body, e o
 * laço termina sem nunca chamar `hasAttribute` nele) — mesmo que `<body>`
 * por algum acidente tivesse o atributo, esta função nunca o devolveria como
 * destino de navegação.
 */
export function acharPaiCarimbado(el: Element): Element | null {
  let atual: Element | null = el.parentElement
  while (atual !== null && atual !== document.body) {
    if (atual.hasAttribute('data-zk-id')) return atual
    atual = atual.parentElement
  }
  return null
}

/**
 * Desce para o PRIMEIRO descendente carimbado, em ORDEM DE DOCUMENTO —
 * `querySelector` já garante essa ordem nativamente (busca em pré-ordem,
 * de cima pra baixo, esquerda pra direita), então com múltiplos
 * `data-zk-id` na subárvore o resultado é sempre o mesmo, determinístico,
 * não importa a ordem em que os elementos foram inseridos no DOM.
 */
export function acharPrimeiroFilhoCarimbado(el: Element): Element | null {
  return el.querySelector('[data-zk-id]')
}

/**
 * Envelope enviado ao servidor a cada edição — espelha estruturalmente o
 * `ClientMsg` interno de serve.ts (não importado daqui porque não é
 * exportado por aquele módulo; os dois lados só combinam por JSON).
 * `onlyThis` é o terceiro caminho do diálogo de N elementos ("só este") —
 * ortogonal a `confirmMultiple` (o cliente nunca manda os dois juntos).
 */
interface PatchEnvelope {
  type: 'patch'
  req: PatchRequest
  sha: string
  confirmMultiple?: boolean
  onlyThis?: boolean
}

/**
 * Regra que a gravação afetou, ecoada pelo servidor no `ok` de um patch de
 * ESTILO — ausente pra patch de texto (não passa pela cascata CSS). É o que
 * permite o cliente atualizar `__ZK_RULES`/o governante da seleção atual em
 * vez de ficar preso pra sempre no valor do carregamento da página (C9,
 * defeito 1 — ver comentário em `handleResponse`, caso 'ok').
 */
interface RegraEscrita {
  selector: string
  media: string | null
  value: string
}

/** Respostas possíveis do servidor, na forma do protocolo descrito em serve.ts. */
export type ServerMsg =
  | { type: 'ok'; sha: string; level: number; targets: number; avisoGit?: string; rule?: RegraEscrita }
  | { type: 'confirm'; targets: number; selector: string; level: number }
  | { type: 'conflict' }
  | { type: 'error'; message: string }
  | { type: 'handoff-ok'; linha: string; arquivo: string }

/**
 * Guarda de tipo real na fronteira que recebe dado do WebSocket (mensagem do
 * servidor). O `as Record<string, unknown>` só acontece depois de já termos
 * confirmado via `typeof`/`null` que o valor é objeto — mesmo padrão do
 * `ehPatch` em serve.ts, no lado inverso do protocolo.
 */
function ehRegraEscrita(v: unknown): v is RegraEscrita {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return typeof r.selector === 'string'
    && (r.media === null || typeof r.media === 'string')
    && typeof r.value === 'string'
}

function ehRespostaServidor(v: unknown): v is ServerMsg {
  if (typeof v !== 'object' || v === null) return false
  const m = v as Record<string, unknown>
  switch (m.type) {
    case 'ok':
      return typeof m.sha === 'string'
        && typeof m.level === 'number'
        && typeof m.targets === 'number'
        && (m.avisoGit === undefined || typeof m.avisoGit === 'string')
        && (m.rule === undefined || ehRegraEscrita(m.rule))
    case 'confirm':
      return typeof m.targets === 'number' && typeof m.selector === 'string' && typeof m.level === 'number'
    case 'conflict':
      return true
    case 'error':
      return typeof m.message === 'string'
    case 'handoff-ok':
      return typeof m.linha === 'string' && typeof m.arquivo === 'string'
    default:
      return false
  }
}

/** Alça devolvida por montarOverlay — bootstrap.ts usa para repassar cada mensagem que chega do WebSocket. */
export interface OverlayHandle {
  handleResponse(msg: unknown): void
  /**
   * Remove os listeners montados em `document`. Não existe caminho de
   * produção que chame isto — bootstrap() roda uma vez por carregamento de
   * página, não há remontagem real. Existe só para isolar testes: cada
   * chamada de teste a `bootstrap()`/`montarOverlay()` registra seus próprios
   * listeners de 'click'/'mousemove' em `document`; sem removê-los entre
   * testes, um listener de uma montagem anterior pode classificar um clique
   * do teste seguinte como "clique na página" e chamar stopPropagation(),
   * abortando a propagação antes do teste atual alcançar seu próprio botão.
   */
  destroy(): void
}

/**
 * Monta a UI dentro do shadow root. Chamado só no navegador (por
 * bootstrap.ts, que cria o host/shadow root e o WebSocket).
 *
 * Recebe só o ShadowRoot — não um parâmetro extra de host — porque
 * `ShadowRoot.host` já é a referência nativa e sempre presente ao elemento
 * hospedeiro (toda shadow root criada por `attachShadow` tem host); duplicar
 * isso como segundo parâmetro só criaria uma segunda fonte de verdade que
 * poderia divergir da primeira.
 */
export function montarOverlay(root: ShadowRoot, enviar: (m: unknown) => void): OverlayHandle {
  const host = root.host

  const rules = (window as unknown as { __ZK_RULES: StampedRule[] }).__ZK_RULES
  // sha mutável: o servidor devolve o sha novo em cada `ok` e o cliente
  // precisa acompanhar — senão a segunda edição da sessão sempre vira
  // `conflict` porque comparamos contra um sha que já ficou velho.
  let sha = (window as unknown as { __ZK_SHA: string }).__ZK_SHA

  const style = document.createElement('style')
  style.textContent = `
    /* Identidade visual roxa do ZARK Pincel (M2 — redesenho da barra).
       Paleta medida quanto a contraste em .superpowers/sdd/m2/barra-roxa-report.md:
       --zk-accent-texto é o texto ESCURO usado sobre --zk-accent (botão
       principal) — a razão de contraste real está documentada lá, não aqui,
       pra não duplicar o número em dois lugares que podem divergir. */
    :host {
      --zk-bg: #0d0b12;
      --zk-superficie: #17131f;
      --zk-linha: rgba(240,235,250,.10);
      --zk-accent: #b14eff;
      --zk-accent-2: #8b2fd6;
      --zk-texto: #f2eef7;
      --zk-texto-dim: #9d95ab;
      --zk-accent-texto: #1a0a26;
    }
    .contorno { position: fixed; pointer-events: none; border: 2px solid var(--zk-accent); z-index: 2147483647; }
    .painel { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; background: var(--zk-bg); color: var(--zk-texto);
              font: 13px/1.4 ui-monospace, monospace; padding: 12px 14px; border-radius: 14px;
              border: 1px solid var(--zk-linha); min-width: 260px;
              /* box-sizing: border-box — layout.ts fixa style.width no valor
                 já medido por getBoundingClientRect/offsetWidth (o total,
                 padding+borda inclusos) pra parar o loop de reflow do
                 DEFEITO 1 (ver comentário de reposicionarPainel). Em
                 content-box (o padrão), width é só o miolo — cada vez que
                 fixássemos nele o valor medido, padding+borda (30px) eram
                 SOMADOS de novo por cima, e o próximo disparo do
                 ResizeObserver media essa largura já inflada e fixava de
                 novo: um crescimento sem fim, medido durante o diagnóstico
                 (30px por frame, indefinidamente). border-box faz width
                 significar a MESMA coisa que offsetWidth já mede. */
              box-sizing: border-box; max-height: 84vh; overflow-y: auto; }
    .painel b { color: var(--zk-accent); }
    .aviso { color: #ffb37a; }
    .dica { margin-top: 6px; opacity: .6; font-size: 11px; }
    button { background: var(--zk-accent); color: var(--zk-accent-texto); border: 0; border-radius: 6px;
             padding: 6px 10px; font: inherit; font-weight: 600; cursor: pointer; }
    button:hover { background: var(--zk-accent-2); }

    /* destaques do diálogo de N elementos: marcações no Shadow DOM, nunca no
       elemento do autor — pointer-events:none pra nunca interceptar clique. */
    .destaque { position: fixed; pointer-events: none; z-index: 2147483647; border-radius: 3px; box-sizing: border-box; }
    .destaque-selecionado { border: 2px solid var(--zk-accent); background: rgba(177,78,255,.12); }
    .destaque-outros { border: 2px dashed var(--zk-accent); animation: zk-piscar 900ms ease-in-out infinite; }
    @keyframes zk-piscar { 0%, 100% { opacity: .35; } 50% { opacity: .95; } }

    /* diálogo de confirmação: precisa parecer uma PERGUNTA aguardando
       resposta, não um erro — moldura própria, botões bem distintos entre si. */
    .pergunta { border: 1px solid var(--zk-accent); background: rgba(177,78,255,.10); border-radius: 8px;
                padding: 10px 12px; margin: 0 0 10px; }
    .pergunta-titulo { font-weight: 700; color: var(--zk-accent); text-transform: uppercase;
                        font-size: 11px; letter-spacing: .06em; margin-bottom: 6px; }
    .botoes-confirm { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .botao-primario { background: var(--zk-accent); color: var(--zk-accent-texto); }
    .botao-secundario { background: transparent; color: var(--zk-accent); border: 1px solid var(--zk-accent); }
    .botao-neutro { background: transparent; color: var(--zk-texto-dim); border: 1px solid var(--zk-linha); }

    /* barra de ferramentas (M2): grupos colapsáveis — <details> nativo, sem
       JS de abrir/fechar. Compacta por padrão mesmo com muito mais controle
       que o painel do M1; o reposicionamento (layout.ts) garante que, aberta
       ou não, ela nunca cobre o elemento selecionado. */
    .zk-barra { margin-top: 10px; max-height: 46vh; overflow-y: auto; }
    .zk-grupo { border-top: 1px solid var(--zk-linha); padding: 6px 0; }
    .zk-grupo summary { cursor: pointer; font-weight: 600; color: var(--zk-accent); font-size: 11px;
                         text-transform: uppercase; letter-spacing: .06em; }
    .zk-controle { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px;
                   background: var(--zk-superficie); border-radius: 8px; padding: 6px 8px; }
    .zk-rotulo { flex: 1 1 auto; color: var(--zk-texto-dim); }
    .zk-valor { flex: 0 0 auto; font-size: 11px; color: var(--zk-accent); font-weight: 600; }
    .zk-controle button { padding: 2px 8px; }
    .zk-slider { flex: 1 1 100%; -webkit-appearance: none; appearance: none; width: 100%; height: 4px;
                 border-radius: 2px; background: var(--zk-linha); accent-color: var(--zk-accent); }
    .zk-select { background: var(--zk-bg); color: var(--zk-texto); border: 1px solid var(--zk-linha);
                 border-radius: 4px; font: inherit; }
    .zk-aviso-controle { font-size: 11px; color: var(--zk-texto-dim); }
    .zk-controle-cor { align-items: flex-start; }
    .zk-pega-cor { display: flex; flex-direction: column; gap: 4px; }
    .zk-amostras { display: flex; flex-wrap: wrap; gap: 4px; }
    .zk-amostra { width: 20px; height: 20px; border-radius: 4px; padding: 0;
                  border: 1px solid var(--zk-linha); }
    .zk-amostra-selecionada { outline: 2px solid var(--zk-accent); outline-offset: 1px; }
    .zk-escape-cor { width: 28px; height: 22px; padding: 0; border: 0; background: none; cursor: pointer; }

    /* breadcrumb pai/filho (M2) — seletor do elemento atual em destaque à
       esquerda, navegação a um clique à direita. */
    .zk-breadcrumb { display: flex; align-items: center; justify-content: space-between; gap: 8px;
                      margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--zk-linha); }
    .zk-breadcrumb-sel { color: var(--zk-accent); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .zk-breadcrumb-nav { display: flex; gap: 6px; flex: 0 0 auto; }
    .zk-breadcrumb-nav button { padding: 3px 8px; font-size: 11px; }
    .zk-breadcrumb-nav button:disabled { opacity: .35; cursor: not-allowed; background: var(--zk-superficie); color: var(--zk-texto-dim); }
    .zk-breadcrumb-nav button:disabled:hover { background: var(--zk-superficie); }

    /* limite honesto (layout.ts): elemento selecionado grande demais — nenhum
       canto da barra escapa dele por completo. Em vez de fingir que resolveu,
       ela fica translúcida (menos interferência com o que está por baixo) e
       volta ao normal assim que o ponteiro entra nela pra interagir. */
    .painel.zk-cobrindo { opacity: .55; transition: opacity .12s ease; }
    .painel.zk-cobrindo:hover { opacity: 1; }

    .zk-ia { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
    .zk-ia-tx { font: inherit; background: var(--zk-bg); color: var(--zk-texto); border: 1px solid var(--zk-linha); border-radius: 6px; padding: 6px; resize: vertical; min-height: 44px; }
    .zk-ia-ln { font: 11px/1.4 ui-monospace, monospace; background: var(--zk-superficie); border: 1px solid var(--zk-linha); border-radius: 6px; padding: 6px; word-break: break-word; user-select: all; }
  `
  const contorno = document.createElement('div')
  contorno.className = 'contorno'
  contorno.style.display = 'none'

  const painel = document.createElement('div')
  painel.className = 'painel'
  painel.textContent = 'clique num elemento'

  root.append(style, contorno, painel)

  let alvo: Element | null = null
  let govAtual: Governing | null = null
  let mediaAtual: string | null = null

  // DEFEITO 1 (m2/barra-ajustes): o `<details>` de um grupo abre/fecha sem
  // trocar de alvo — muda só o TAMANHO da barra — e a posição calculada na
  // última `renderizarSelecao` fica velha. O ResizeObserver recalcula contra
  // o retângulo ATUAL do alvo (via closure, nunca um retângulo capturado no
  // momento do render) toda vez que a barra muda de tamanho, e os listeners
  // de resize/scroll cobrem o outro jeito do retângulo do alvo mudar: a
  // janela ou a página se moverem embaixo dele.
  const pararDeObservarPainel = observarRedimensionamentoPainel(
    painel,
    () => (alvo ? alvo.getBoundingClientRect() : null),
  )
  // Guarda o último patch efetivamente enviado — precisa para (1) reenviar
  // com confirmMultiple:true/onlyThis:true quando o servidor pede confirmação
  // e (2) para aplicar o feedback visual imediato quando a resposta `ok` chega.
  let ultimoEnvio: PatchEnvelope | null = null
  // true enquanto o diálogo de N elementos está na tela aguardando resposta —
  // é o que liga 1/2/Esc no teclado aos três botões (defeito c).
  let confirmPendente = false
  // Marcações do Shadow DOM que destacam os elementos que a regra atinge,
  // enquanto o diálogo de N elementos está aberto — nunca tocam o DOM da
  // página (defeito a).
  let destaques: HTMLElement[] = []

  /** Remove todas as marcações de destaque — chamado ao responder, cancelar, ou trocar de seleção. */
  const limparDestaques = (): void => {
    for (const d of destaques) d.remove()
    destaques = []
  }

  /**
   * Marca no Shadow DOM todos os elementos que `selector` atinge — o
   * SELECIONADO com contorno sólido, os outros piscando em laranja
   * tracejado, pra virar decisão informada em vez de aviso abstrato. Nunca
   * `setAttribute`/`classList` no elemento do autor: cada marcação é uma
   * `<div>` nossa, posicionada por cima via `getBoundingClientRect`, com
   * `pointer-events: none` (nunca intercepta clique). Com mais de 20
   * elementos, marca só os visíveis na viewport agora — não vale o custo de
   * marcar uma lista grande inteira fora da tela.
   */
  const desenharDestaques = (selector: string): void => {
    limparDestaques()
    let elementos: Element[]
    try {
      elementos = [...document.querySelectorAll(selector)]
    } catch {
      return   // seletor que o navegador não aceita: nada a destacar
    }

    const dentroDaViewport = (el: Element): boolean => {
      const r = el.getBoundingClientRect()
      return r.bottom >= 0 && r.top <= window.innerHeight && r.right >= 0 && r.left <= window.innerWidth
    }
    const alvos = elementos.length > 20 ? elementos.filter(dentroDaViewport) : elementos

    for (const el of alvos) {
      const r = el.getBoundingClientRect()
      const marca = document.createElement('div')
      marca.className = el === alvo ? 'destaque destaque-selecionado' : 'destaque destaque-outros'
      Object.assign(marca.style, {
        top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px`,
      })
      root.append(marca)
      destaques.push(marca)
    }
  }

  /** Limpa a seleção — usado pelo `Escape` do teclado. Sem alvo, nada é editável. */
  const limparSelecao = (): void => {
    alvo = null
    govAtual = null
    mediaAtual = null
    confirmPendente = false
    limparDestaques()
    contorno.style.display = 'none'
    painel.textContent = 'clique num elemento'
    limparPosicaoPainel(painel)   // volta ao canto padrão fixo do CSS
  }

  /**
   * Envia um passo de ajuste de font-size sobre o elemento selecionado — o
   * MESMO cálculo usado pelos botões A+/A- e pelas setas do teclado (nenhum
   * dos dois duplica esta lógica, os dois só chamam esta função com um
   * `delta` diferente). Lê `alvo`/`govAtual`/`mediaAtual` do escopo — não
   * captura um elemento "congelado" no momento da renderização, então
   * funciona igual seja chamado pelo clique no botão ou pela tecla, a
   * qualquer momento em que exista seleção. Devolve `true` só quando de fato
   * enviou um patch — quem chama usa isso para decidir `preventDefault`.
   */
  const enviarPasso = (delta: number): boolean => {
    if (!alvo) return false
    const elAtual = alvo
    const valorDeclarado = govAtual?.value ?? null

    // Sem data-zk-id válido não há onde gravar — não deveria acontecer
    // (selecionavel já exigiu o atributo antes de `alvo` ser definido), mas
    // recusamos explicitamente em vez de mandar um zkId inventado.
    const zkId = zkIdDe(elAtual)
    if (zkId === null) return false

    // Notação não escalável (var/calc/min/max): nunca inventa uma
    // transformação — mesma recusa que já impedia os botões de existir.
    if (valorDeclarado !== null && !isStepAdjustable(valorDeclarado)) return false

    const computedAtual = parseFloat(getComputedStyle(elAtual).fontSize)
    const desejado = computedAtual + delta

    // O passo é aplicado sobre a NOTAÇÃO do autor (clamp/simples),
    // preservando a unidade de cada número — nunca sobre o computado. O
    // fator vem só da razão entre computado desejado e computado atual.
    let value: string
    if (valorDeclarado !== null) {
      const resultado = scaleDeclaredValue(valorDeclarado, desejado / computedAtual)
      if (!resultado.ok) return false
      value = resultado.value
    } else {
      value = `${Math.round(desejado)}px`
    }

    const req: PatchRequest = {
      kind: 'style',
      selector: govAtual?.selector ?? seletorDe(elAtual),
      prop: 'font-size',
      value,
      zkId,
      media: mediaAtual,
      targetSelector: govAtual?.selector ?? seletorDe(elAtual),
    }
    ultimoEnvio = { type: 'patch', sha, req }
    enviar(ultimoEnvio)
    return true
  }

  /**
   * Handoff pra IA (a dor original do produto): coleta o contexto cirúrgico
   * do elemento selecionado (handoff.ts) e manda junto com o pedido em
   * português. Reaproveita `sha`/`ultimoEnvio`? Não — a resposta
   * (`handoff-ok`) não tem `sha` novo nem afeta a política de gravação de
   * estilo, então esta mensagem fica fora do envelope `PatchEnvelope`.
   */
  const enviarHandoff = (pedido: string): void => {
    if (!alvo) return
    const contexto = coletarContexto(alvo, rules)
    enviar({ type: 'handoff', ctx: contexto, pedido })
  }

  /**
   * (Re)desenha o painel de seleção normal — usado após clicar num elemento,
   * ao cancelar um `confirm`, e ao receber `ok` (mantendo os botões A-/A+
   * ativos: a edição é um stepper, o usuário espera poder continuar
   * ajustando o mesmo elemento sem precisar clicar nele de novo).
   * `mensagem` é um bloco HTML opcional prefixado no topo (confirmação/aviso).
   */
  const renderizarSelecao = (mensagem = ''): void => {
    if (!alvo) return
    const elAtual = alvo
    const atualFontSize = getComputedStyle(elAtual).fontSize

    // Valor CRU declarado pelo autor pra font-size, na regra governante —
    // null quando não há regra conhecida (vai criar do zero) ou (raro) uma
    // regra sem `values` (literal de teste antigo). Sem uma notação
    // conhecida pra preservar, o passo cai no comportamento de sempre: px
    // absoluto a partir do computado (nível 2/3 da política de gravação, que
    // nunca tem notação prévia pra respeitar).
    const valorDeclarado = govAtual?.value ?? null
    const bloqueado = valorDeclarado !== null && !isStepAdjustable(valorDeclarado)

    const controles = bloqueado
      ? `<div class="aviso" style="margin-top:8px">${VALUE_NOT_ADJUSTABLE_MESSAGE}</div>`
      : `<div style="margin-top:8px"><button id="menos">A−</button> <button id="mais">A+</button></div>${DICA_TECLADO}`

    // Breadcrumb pai/filho (M2): sobe pro primeiro ANCESTRAL carimbado (nunca
    // além de <body>) ou desce pro primeiro DESCENDENTE carimbado em ordem de
    // documento — ver acharPaiCarimbado/acharPrimeiroFilhoCarimbado. Cada
    // botão nasce `disabled` quando não há destino, em vez de escondido —
    // o usuário vê que a navegação existe mesmo quando não há pra onde ir.
    const paiCarimbado = acharPaiCarimbado(elAtual)
    const filhoCarimbado = acharPrimeiroFilhoCarimbado(elAtual)
    const breadcrumb = `
      <div class="zk-breadcrumb">
        <span class="zk-breadcrumb-sel">${seletorDe(elAtual)}</span>
        <span class="zk-breadcrumb-nav">
          <button type="button" id="zk-nav-pai" ${paiCarimbado ? '' : 'disabled'}>↰ pai</button>
          <button type="button" id="zk-nav-filho" ${filhoCarimbado ? '' : 'disabled'}>filho ↳</button>
        </span>
      </div>`

    painel.innerHTML = `
      ${mensagem}
      ${breadcrumb}
      <div>font-size: ${atualFontSize}</div>
      <div>regra: ${govAtual ? govAtual.selector : '(nenhuma — vai criar)'}</div>
      <div>${mediaAtual ? `● ${mediaAtual}` : '● desktop (regra base)'}</div>
      ${controles}`

    root.getElementById?.('zk-nav-pai')?.addEventListener('click', () => {
      if (paiCarimbado) selecionarElemento(paiCarimbado)
    })
    root.getElementById?.('zk-nav-filho')?.addEventListener('click', () => {
      if (filhoCarimbado) selecionarElemento(filhoCarimbado)
    })

    // Barra de ferramentas nova (cor, resto da tipografia, espaçamento) —
    // reconstruída do zero a cada render (o `innerHTML` de cima já limpou o
    // que existia antes). Só entra se houver um zkId válido: sem ele não há
    // onde gravar nenhum patch destes grupos, mesma exigência de sempre.
    // Independente do font-size estar `bloqueado` — as outras propriedades
    // são ajustáveis à parte.
    const zkIdParaPainel = zkIdDe(elAtual)
    if (zkIdParaPainel !== null) {
      painel.appendChild(montarPainel(root, {
        el: elAtual,
        rules,
        mediaAtual,
        zkId: zkIdParaPainel,
        seletorPadrao: seletorDe(elAtual),
        enviar: req => {
          ultimoEnvio = { type: 'patch', sha, req }
          enviar(ultimoEnvio)
        },
        enviarHandoff,
      }))
    }

    // O painel cresceu bastante (grupos de cor/tipografia/espaçamento) —
    // reposiciona pra nunca cobrir o elemento que está sendo editado.
    reposicionarPainel(painel, elAtual.getBoundingClientRect())

    // Notação não escalável: nenhum botão A+/A- foi renderizado — não há o
    // que religar, e nenhum patch de font-size pode sair daqui (a única
    // forma de enviar é pelo clique nesses botões, ou pela tecla — e
    // `enviarPasso` recusa pelo mesmo motivo). Os outros grupos continuam
    // funcionando normalmente (já anexados acima).
    if (bloqueado) return

    root.getElementById?.('mais')?.addEventListener('click', () => enviarPasso(PASSO_BASE))
    root.getElementById?.('menos')?.addEventListener('click', () => enviarPasso(-PASSO_BASE))
  }

  /**
   * Seleciona `el` como se o usuário tivesse clicado nele diretamente —
   * atualiza o contorno na página, o estado interno (`alvo`/`govAtual`/
   * `mediaAtual`) e o painel. Usado tanto pelo clique normal (`aoClicar`)
   * quanto pela navegação pai/filho do breadcrumb (M2): a MESMA função nos
   * dois casos garante que navegar produz exatamente o mesmo resultado que
   * clicar produziria — não uma segunda implementação que pode divergir.
   */
  const selecionarElemento = (el: Element): void => {
    confirmPendente = false
    limparDestaques()

    alvo = el
    mediaAtual = activeMedia(rules)
    govAtual = resolveGoverning(el, 'font-size', rules, mediaAtual)

    const r = el.getBoundingClientRect()
    Object.assign(contorno.style, {
      display: 'block', top: `${r.top}px`, left: `${r.left}px`,
      width: `${r.width}px`, height: `${r.height}px`,
    })

    renderizarSelecao()
  }

  const aoMoverMouse = (e: MouseEvent): void => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    // document.elementFromPoint faz retarget para o HOST quando o ponto cai
    // dentro do shadow root — e o host é PAI do shadow root, não descendente,
    // então `root.contains(host)` seria sempre falso. `host.contains(sob)`
    // cobre os dois casos: sob === host (contains inclui o próprio nó) e
    // qualquer elemento nosso dentro do host.
    if (!sob || host.contains(sob)) return
    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight, { x: e.clientX, y: e.clientY })
    const r = el.getBoundingClientRect()
    Object.assign(contorno.style, {
      display: 'block', top: `${r.top}px`, left: `${r.left}px`,
      width: `${r.width}px`, height: `${r.height}px`,
    })
  }
  document.addEventListener('mousemove', aoMoverMouse)

  const aoClicar = (e: MouseEvent): void => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    if (!sob || host.contains(sob)) return
    e.preventDefault()
    e.stopPropagation()

    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight, { x: e.clientX, y: e.clientY })
    const pode = selecionavel(el)
    if (!pode.ok) {
      // Trocar de seleção (mesmo pra uma recusa) abandona qualquer diálogo
      // pendente — os destaques da regra anterior não fazem mais sentido.
      confirmPendente = false
      limparDestaques()
      painel.innerHTML = `<span class="aviso">${pode.motivo}</span>`
      alvo = null
      return
    }

    selecionarElemento(el)
  }
  document.addEventListener('click', aoClicar, true)

  /**
   * Envia a edição de texto confirmada — reaproveita `sha`/`ultimoEnvio` do
   * mesmo jeito que `enviarPasso` faz para estilo, então a resposta `ok` e o
   * fluxo de confirmação na tela funcionam igual para as duas famílias de
   * patch. `zkId` vem do próprio carimbo do elemento; `podeEditarTexto` já
   * garantiu que ele existe antes de chegar aqui.
   */
  const enviarPatchDeTexto = (el: Element, texto: string): void => {
    const zkId = zkIdDe(el)
    if (zkId === null) return   // não deveria acontecer: podeEditarTexto exige data-zk-id
    const req: PatchRequest = { kind: 'text', zkId, texto }
    ultimoEnvio = { type: 'patch', sha, req }
    enviar(ultimoEnvio)
  }

  /**
   * Duplo-clique entra em edição de texto no lugar, em vez de disparar a
   * seleção normal — por isso o `stopPropagation`/`preventDefault` aqui, no
   * mesmo padrão de `aoClicar`. Elemento inelegível (sem carimbo, ou com
   * filhos elementares) mostra o motivo no painel, sem entrar em edição.
   */
  const aoDarDuploClique = (e: MouseEvent): void => {
    const sob = document.elementFromPoint(e.clientX, e.clientY)
    if (!sob || host.contains(sob)) return
    e.preventDefault()
    e.stopPropagation()

    confirmPendente = false
    limparDestaques()

    const el = escolherAlvo(sob, window.innerWidth * window.innerHeight, { x: e.clientX, y: e.clientY })
    const pode = podeEditarTexto(el)
    if (!pode.ok) {
      painel.innerHTML = `<span class="aviso">${pode.motivo}</span>`
      return
    }

    alvo = el
    mediaAtual = activeMedia(rules)
    govAtual = resolveGoverning(el, 'font-size', rules, mediaAtual)
    painel.innerHTML = `<div><b>${seletorDe(el)}</b></div><div class="aviso">editando texto — Enter grava, Esc cancela</div>`
    reposicionarPainel(painel, el.getBoundingClientRect())

    iniciarEdicao(el as HTMLElement, texto => enviarPatchDeTexto(el, texto))
  }
  document.addEventListener('dblclick', aoDarDuploClique, true)

  /**
   * As três respostas ao diálogo de N elementos — compartilhadas pelo clique
   * no botão (case 'confirm' de handleResponse, abaixo) E pelo teclado
   * (aoTeclado, logo a seguir), pra não duplicar a lógica de cada caminho em
   * dois lugares.
   */
  const responderMudarTodos = (): void => {
    confirmPendente = false
    limparDestaques()
    if (!ultimoEnvio) return
    const reenvio: PatchEnvelope = { ...ultimoEnvio, confirmMultiple: true }
    ultimoEnvio = reenvio
    enviar(reenvio)
  }
  const responderSoEste = (): void => {
    confirmPendente = false
    limparDestaques()
    if (!ultimoEnvio) return
    const reenvio: PatchEnvelope = { ...ultimoEnvio, onlyThis: true }
    ultimoEnvio = reenvio
    enviar(reenvio)
  }
  const responderCancelar = (): void => {
    confirmPendente = false
    limparDestaques()
    renderizarSelecao()
  }

  /**
   * `ArrowUp`/`ArrowDown` ajustam o valor do elemento selecionado — só
   * quando HÁ seleção (sem `alvo`, nada é capturado: a página continua
   * rolando normalmente com as setas) e nunca quando o usuário está
   * digitando (input/textarea/contenteditable — inclui o próprio elemento em
   * edição de texto). `Escape` limpa a seleção. `preventDefault` só quando
   * de fato agimos, pelo mesmo motivo: não quebrar o comportamento padrão do
   * navegador nos demais casos.
   *
   * Com o diálogo de N elementos na tela (`confirmPendente`), o teclado
   * responde a ELE em vez de tentar ajustar o valor — o usuário já está com
   * a mão nas setas, mas aqui quem faz sentido é 1 (mudar todos), 2 (só
   * este) e Esc (cancelar); nenhuma outra tecla faz nada enquanto a
   * pergunta está pendente, pra não disparar um ajuste por engano.
   */
  const aoTeclado = (e: KeyboardEvent): void => {
    if (estaDigitando(e.target)) return

    if (confirmPendente) {
      if (e.key === '1') { e.preventDefault(); responderMudarTodos() }
      else if (e.key === '2') { e.preventDefault(); responderSoEste() }
      else if (e.key === 'Escape') { e.preventDefault(); responderCancelar() }
      return
    }

    if (e.key === 'Escape') {
      if (!alvo) return
      e.preventDefault()
      limparSelecao()
      return
    }

    const delta = deltaDaTecla(e.key, e)
    if (delta === null) return
    if (!alvo) return   // sem seleção: não captura nada, a página rola normal

    if (enviarPasso(delta)) e.preventDefault()
  }
  document.addEventListener('keydown', aoTeclado)

  const handleResponse = (msg: unknown): void => {
    if (!ehRespostaServidor(msg)) return   // mensagem que não reconhecemos: ignora, não quebra a UI

    switch (msg.type) {
      case 'ok': {
        sha = msg.sha   // atualiza o sha da sessão — a próxima edição usa este, não o inicial

        if (ultimoEnvio && ultimoEnvio.req.kind === 'style') {
          // Feedback visual imediato, só para o usuário VER a mudança: estilo
          // inline no elemento do autor. É a ÚNICA exceção a "não sujar o DOM
          // da página" e é removível (basta remover a propriedade inline) —
          // não é um atributo ou classe permanente. Edição de TEXTO não passa
          // por aqui: o contenteditable já mostrou a mudança ao vivo, na tela,
          // antes mesmo do servidor confirmar.
          //
          // "só este" gravou SÓ no elemento `zkId` (classe modificadora) —
          // aplicar em todo `targetSelector` mostraria a mudança em elementos
          // que o arquivo não alterou. Sem onlyThis, o comportamento de
          // sempre continua: todo mundo que a regra atinge muda junto.
          const { prop, value, targetSelector, zkId } = ultimoEnvio.req
          const alvosVisiveis = ultimoEnvio.onlyThis
            ? document.querySelectorAll(`[data-zk-id="${zkId}"]`)
            : document.querySelectorAll(targetSelector)
          for (const alvoVisivel of alvosVisiveis) {
            // querySelectorAll devolve Element genérico; sabemos que são
            // elementos de marcação HTML do documento servido (stamp.ts
            // carimba `body *`), não SVG — cast seguro para acessar .style.
            const comoHtml = alvoVisivel as HTMLElement
            comoHtml.style.setProperty(prop, value)
          }

          // C9 (defeito 1): o servidor ecoa a regra que ACABOU de escrever —
          // sem isto, o próximo A+/A- (ou seta) recalcularia a partir do
          // valor declarado do CARREGAMENTO da página (`govAtual`/`rules`
          // nunca mudavam depois de uma gravação), convergindo pra um ponto
          // fixo em vez de acumular. Atualiza tanto `rules` (pra qualquer
          // seleção futura do mesmo elemento) quanto `govAtual` (pra
          // continuar editável AGORA, sem precisar reselecionar).
          //
          // No "só este" (nível 5), `msg.rule.selector` é a classe
          // MODIFICADORA nova, não o seletor original — trocar `govAtual`
          // pra ela é o que faz o passo seguinte editar só este elemento,
          // em vez de voltar a mexer na regra base.
          if (msg.rule) {
            applyWrittenValue(rules, { selector: msg.rule.selector, media: msg.rule.media, prop, value: msg.rule.value })
            govAtual = {
              selector: msg.rule.selector,
              media: msg.rule.media,
              specificity: specificityOf(msg.rule.selector),
              value: msg.rule.value,
            }
          }
        }

        const avisoGit = msg.avisoGit ? `<div class="aviso">${msg.avisoGit}</div>` : ''
        const plural = msg.targets === 1 ? '' : 's'
        const confirmacao = `<div>✓ salvo (${msg.targets} elemento${plural})</div>${avisoGit}`

        if (alvo) {
          // continua editável: o usuário pode clicar A+/A- de novo sem
          // precisar reselecionar o elemento na página.
          renderizarSelecao(confirmacao)
        } else {
          painel.innerHTML = confirmacao
        }
        break
      }

      case 'confirm': {
        confirmPendente = true
        desenharDestaques(msg.selector)

        painel.innerHTML = `
          <div class="pergunta">
            <div class="pergunta-titulo">⚠ aguardando decisão</div>
            <div>essa regra atinge <b>${msg.targets}</b> elementos — o que fazer?</div>
            <div class="botoes-confirm">
              <button id="mudar-todos" class="botao-primario">mudar todos (${msg.targets})</button>
              <button id="so-este" class="botao-secundario">só este</button>
              <button id="cancelar" class="botao-neutro">cancelar</button>
            </div>
            <div class="dica">1 mudar todos · 2 só este · esc cancela</div>
          </div>`

        root.getElementById?.('mudar-todos')?.addEventListener('click', responderMudarTodos)
        root.getElementById?.('so-este')?.addEventListener('click', responderSoEste)
        root.getElementById?.('cancelar')?.addEventListener('click', responderCancelar)
        if (alvo) reposicionarPainel(painel, alvo.getBoundingClientRect())
        break
      }

      case 'conflict':
        painel.innerHTML = `<span class="aviso">o arquivo mudou por fora — recarregue a página para continuar editando.</span>`
        break

      case 'error':
        painel.innerHTML = `<span class="aviso">${msg.message}</span>`
        break

      case 'handoff-ok': {
        // Copia pra área de transferência — best-effort: `navigator.clipboard`
        // pode faltar (sem permissão, contexto não seguro) e não temos como
        // saber ANTES de tentar. A linha continua visível no painel (marcada
        // `user-select: all` no CSS) pra copiar manualmente se isso falhar —
        // por isso o aviso avisa dos dois jeitos, nunca assume que o
        // clipboard funcionou.
        navigator.clipboard?.writeText(msg.linha).catch(() => {})
        const msgIA = `<div>✓ salvo em ${msg.arquivo}</div><div class="zk-ia-ln">${msg.linha}</div><div class="dica">copiado — cole ou copie acima</div>`
        if (alvo) renderizarSelecao(msgIA)
        else painel.innerHTML = msgIA
        break
      }
    }
  }

  const destroy = (): void => {
    // Ver comentário de OverlayHandle.destroy: existe para isolamento de
    // teste, não por um caminho de produção real.
    limparDestaques()
    pararDeObservarPainel()
    document.removeEventListener('mousemove', aoMoverMouse)
    document.removeEventListener('click', aoClicar, true)
    document.removeEventListener('dblclick', aoDarDuploClique, true)
    document.removeEventListener('keydown', aoTeclado)
  }

  return { handleResponse, destroy }
}
