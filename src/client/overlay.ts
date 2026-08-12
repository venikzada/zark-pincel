import { activeMedia, resolveGoverning, specificityOf, applyWrittenValue, type Governing } from './cascade.js'
import { isStepAdjustable, scaleDeclaredValue, VALUE_NOT_ADJUSTABLE_MESSAGE } from './css-value.js'
import { PASSO_BASE, deltaDaTecla, estaDigitando, acaoDeDesfazer, alvoDoEvento } from './keyboard.js'
import { podeEditarTexto, iniciarEdicao } from './edit-text.js'
import { montarPainel } from './panel/index.js'
import { coletarContexto } from './handoff.js'
import type { StampedRule } from '../server/stamp.js'
import type { PatchRequest } from '../server/policy.js'

/** ↑↓ ajustam, esc limpa — a mesma dica curta em qualquer seleção ajustável. */
const DICA_TECLADO = '<div class="dica">↑ ↓ ajusta · shift ×10 · alt ÷10 · esc limpa</div>'

const CLASSES_INTERNAS = /^zk-/

/** Classe que recolhe a barra lateral pra uma aba estreita na borda. */
export const CLASSE_RECOLHIDA = 'zk-recolhida'

/** Bloco de "nenhuma seleção" — o corpo rolável começa (e volta) assim. */
const CONTEUDO_VAZIO = '<div class="zk-vazio">clique num elemento</div>'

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
  /**
   * A `ordem` da folha em que o servidor gravou. Faz parte da IDENTIDADE da
   * regra: com duas folhas declarando o mesmo seletor, seletor+media aponta
   * pra duas entradas de `__ZK_RULES` e só uma governa — ver
   * `applyWrittenValue`, em cascade.ts. Opcional porque o campo pode não vir
   * (decisão que não escreveu CSS).
   */
  fonte?: number
}

/** Respostas possíveis do servidor, na forma do protocolo descrito em serve.ts. */
export type ServerMsg =
  | { type: 'ok'; sha: string; level: number; targets: number; avisoGit?: string; rule?: RegraEscrita; podeDesfazer?: boolean }
  | { type: 'confirm'; targets: number; selector: string; level: number }
  | { type: 'conflict' }
  | { type: 'error'; message: string }
  | { type: 'handoff-ok'; linha: string; arquivo: string; prompt: string }
  | { type: 'diff-ok'; git: boolean; texto: string }
  | { type: 'undo-ok'; sha: string; descricao: string; podeDesfazer: boolean; podeRefazer: boolean }
  | { type: 'undo-vazio'; motivo: string }
  | { type: 'undo-recusado'; motivo: string }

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
    && (r.fonte === undefined || typeof r.fonte === 'number')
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
        && (m.podeDesfazer === undefined || typeof m.podeDesfazer === 'boolean')
    case 'confirm':
      return typeof m.targets === 'number' && typeof m.selector === 'string' && typeof m.level === 'number'
    case 'conflict':
      return true
    case 'error':
      return typeof m.message === 'string'
    case 'handoff-ok':
      return typeof m.linha === 'string' && typeof m.arquivo === 'string' && typeof m.prompt === 'string'
    case 'diff-ok':
      return typeof m.git === 'boolean' && typeof m.texto === 'string'
    case 'undo-ok':
      return typeof m.sha === 'string'
        && typeof m.descricao === 'string'
        && typeof m.podeDesfazer === 'boolean'
        && typeof m.podeRefazer === 'boolean'
    case 'undo-vazio':
    case 'undo-recusado':
      return typeof m.motivo === 'string'
    default:
      return false
  }
}

/**
 * Escapa texto que vai entrar por `innerHTML`. O prompt e a linha de
 * referência carregam HTML DO ARQUIVO DO USUÁRIO (`<div class="card">…`) —
 * sem escapar, esse HTML seria interpretado como marcação da barra em vez de
 * aparecer como texto no campo.
 */
function escaparHtml(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Uma frase da faixa sobre folhas que o editor não enxerga, com o id do elemento que a mostra. */
export interface FraseDeFolhaIgnorada {
  id: string
  texto: string
}

/**
 * Motivos em que a folha NÃO é do usuário: ela vive noutro servidor (CDN,
 * Google Fonts) ou fora da pasta do HTML. Não há o que consertar — a frase
 * existe só pra explicar por que aquela regra não aparece no painel.
 */
const MOTIVOS_QUE_NAO_SAO_SUAS = ['remota', 'fora-da-pasta']

/**
 * Motivos em que a folha É do usuário e mesmo assim não entrou: o `.css` dele
 * sumiu, truncou, ficou sem permissão, ou o `<link>` aponta pro próprio HTML.
 * Aqui existe SIM o que consertar, e é por isso que a frase precisa ser
 * outra: mandar o dono de um `components.css` que sumiu procurar por "CDN ou
 * arquivo fora da pasta" é mandá-lo procurar no lugar errado.
 */
const MOTIVOS_SUAS_MAS_ILEGIVEIS = ['inexistente', 'ilegivel', 'auto-referencia']

/**
 * A folha é do usuário, está lá, é legível — e mesmo assim não vale PARA A
 * TELA: `<link href="print.css" media="print">` e afins. Frase própria porque
 * as outras duas mentiriam aqui: o arquivo não é remoto nem ilegível, e
 * mandar o dono procurar problema nele seria mandá-lo procurar o que não
 * existe. O que ele precisa saber é que aquilo não muda o que ele está vendo,
 * então o editor não mexe naquilo.
 */
const MOTIVOS_QUE_NAO_SAO_PRA_TELA = ['nao-e-para-tela']

/** Soma as contagens dos motivos pedidos — motivo ausente conta zero. */
function somarMotivos(contagem: Record<string, number>, motivos: string[]): number {
  return motivos.reduce((soma, m) => soma + (contagem[m] ?? 0), 0)
}

/** Os `href` dos motivos pedidos, na ordem em que os motivos foram listados. */
function nomesDosMotivos(arquivos: Record<string, string[]>, motivos: string[]): string[] {
  return motivos.flatMap(m => arquivos[m] ?? [])
}

/**
 * As frases da faixa sobre folhas que o editor não enxerga — UMA POR CAUSA,
 * nunca uma soma de tudo com a causa de uma delas colada por cima.
 *
 * O servidor conta por motivo (`__ZK_IGNORADAS`) e diz o nome de cada folha
 * (`__ZK_IGNORADAS_ARQUIVOS`); somar os motivos e afirmar "não é sua" era
 * falso justamente no caso que mais dói — o `.css` do próprio usuário sumido
 * ou ilegível — e mandava ele procurar num CDN que não existe.
 */
export function frasesDeFolhasIgnoradas(
  contagem: Record<string, number>,
  arquivos: Record<string, string[]>,
): FraseDeFolhaIgnorada[] {
  const frases: FraseDeFolhaIgnorada[] = []

  const naoSaoSuas = somarMotivos(contagem, MOTIVOS_QUE_NAO_SAO_SUAS)
  if (naoSaoSuas > 0) {
    frases.push({
      id: 'zk-folhas-invisiveis',
      texto: naoSaoSuas === 1
        ? '1 folha de estilo não é sua (remota ou fora da pasta) — não dá pra editar por aqui'
        : `${naoSaoSuas} folhas de estilo não são suas (remotas ou fora da pasta) — não dá pra editar por aqui`,
    })
  }

  const ilegiveis = somarMotivos(contagem, MOTIVOS_SUAS_MAS_ILEGIVEIS)
  if (ilegiveis > 0) {
    // O nome é o `href` como está escrito no HTML — é o que o usuário
    // reconhece. Sem nome (não deveria acontecer), a frase sai sem a lista em
    // vez de inventar um arquivo.
    const nomes = nomesDosMotivos(arquivos, MOTIVOS_SUAS_MAS_ILEGIVEIS)
    const lista = nomes.length > 0 ? `: ${nomes.join(', ')}` : ''
    frases.push({
      id: 'zk-folhas-ilegiveis',
      texto: ilegiveis === 1
        ? `1 folha de estilo sua não deu pra ler${lista} — confira se o arquivo existe e está legível`
        : `${ilegiveis} folhas de estilo suas não deram pra ler${lista} — confira se os arquivos existem e estão legíveis`,
    })
  }

  const naoSaoPraTela = somarMotivos(contagem, MOTIVOS_QUE_NAO_SAO_PRA_TELA)
  if (naoSaoPraTela > 0) {
    const nomes = nomesDosMotivos(arquivos, MOTIVOS_QUE_NAO_SAO_PRA_TELA)
    const lista = nomes.length > 0 ? `: ${nomes.join(', ')}` : ''
    frases.push({
      id: 'zk-folhas-fora-da-tela',
      texto: naoSaoPraTela === 1
        ? `1 folha de estilo sua não vale pra tela (media de impressão ou condicional)${lista} — editar ali não mudaria o que você está vendo`
        : `${naoSaoPraTela} folhas de estilo suas não valem pra tela (media de impressão ou condicional)${lista} — editar ali não mudaria o que você está vendo`,
    })
  }

  return frases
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
    /* Barra lateral fixa do ZARK Pincel (M2 — redesenho).
       CROMO NEUTRO, roxo pontual: o fundo, as bordas, os cabeçalhos de grupo
       e o texto comum são cinzas; o roxo (--zk-accent) só aparece no botão
       principal, no preenchimento/polegar do slider, no valor numérico do
       controle em uso, no estado LIGADO de um grupo e no contorno de seleção
       na página. As razões de contraste medidas estão em
       test/client/contrast.test.ts (que assere ≥ 4.5:1) e no relatório
       .superpowers/sdd/m2/barra-lateral-report.md. */
    :host {
      --zk-bg: #0f0f11;
      --zk-superficie: #17171a;
      --zk-linha: rgba(255,255,255,.08);
      --zk-texto: #f4f4f5;
      --zk-texto-dim: #8a8a93;
      --zk-accent: #b14eff;
      --zk-accent-2: #8b2fd6;
      --zk-accent-texto: #14041f;
      /* Tom CLARO do roxo, só pro :hover do botão: --zk-accent-2 (o tom
         escuro da paleta) contra --zk-accent-texto dá 3.26:1 — reprovaria o
         mínimo de 4.5:1 justamente no estado em que o usuário está prestes a
         clicar. O hover clareia em vez de escurecer; --zk-accent-2 fica pras
         superfícies SEM texto (preenchimento do slider). */
      --zk-accent-claro: #c07aff;
      --zk-largura: 360px;
      --zk-aba: 44px;

      /* RAIO — token único de arredondamento (pedido do dono: "tudo com a
         borda pouco arredondada, um pouco mais quadrado"). Nenhum valor de
         border-radius fica cravado no CSS: todo canto da barra sai daqui, e
         mudar a régua inteira é mudar estas duas linhas. O --zk-raio-sm é
         pros elementos pequenos (trilho/polegar do slider, marcações de
         destaque), onde 4px já leria como pílula. Provado em
         test/client/estilo-barra.test.ts. */
      --zk-raio: 4px;
      --zk-raio-sm: 2px;

      /* TIPOGRAFIA — Inter primeiro, com queda pra pilha de sistema. NADA é
         baixado daqui: nenhuma regra de importação, nenhuma tag de link,
         nenhum servidor de fontes externo. A barra roda
         DENTRO da página do cliente, e carregar fonte externa daqui somaria
         uma requisição de rede à página dele e quebraria offline. Quem tem
         Inter instalada vê Inter; quem não tem cai num sans-serif decente do
         próprio sistema. Declarado no :host: herda pra TODO o Shadow DOM e
         não alcança a página (o host não tem filho de luz nenhum) — provado
         em Chrome real, ver test/aceitacao-chrome.test.ts.

         --zk-fonte-mono continua existindo pros NÚMEROS e pro código
         (.zk-valor, prompt, diff, linha de referência): dígito de largura
         fixa não faz o rótulo pular de largura enquanto o slider é
         arrastado, e diff/prompt são texto de código, onde alinhamento de
         alinhamento de coluna pesa mais que a forma da letra. */
      --zk-fonte: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      --zk-fonte-mono: ui-monospace, SFMono-Regular, Menlo, monospace;

      font-family: var(--zk-fonte);
    }
    .contorno { position: fixed; pointer-events: none; border: 2px solid var(--zk-accent); z-index: 2147483647; }

    /* A barra é FIXA e ocupa a altura inteira da janela (top:0/bottom:0),
       ancorada à direita. SOBREPÕE a página de propósito: encolher o
       conteúdo mudaria a largura efetiva do viewport e faria disparar a
       @media errada — o usuário editaria o layout de tablet achando estar no
       desktop. Nada aqui toca o <body>: position:fixed tira a barra do
       fluxo, então a página continua renderizando na largura real da janela
       (provado em test/aceitacao-chrome.test.ts, "não empurra a página"). */
    .painel { position: fixed; top: 0; right: 0; bottom: 0; width: var(--zk-largura);
              z-index: 2147483647; background: var(--zk-bg); color: var(--zk-texto);
              font: 14px/1.55 var(--zk-fonte); box-sizing: border-box;
              border-left: 1px solid var(--zk-linha); box-shadow: -18px 0 48px rgba(0,0,0,.45);
              display: flex; flex-direction: column; }
    /* Recolhida: vira uma aba estreita na borda — é como o usuário vê o que
       está atrás dela. O conteúdo continua no DOM (só não é pintado), então
       a seleção atual e o estado de cada grupo sobrevivem intactos. */
    .painel.zk-recolhida { width: var(--zk-aba); }
    .painel.zk-recolhida .zk-conteudo,
    .painel.zk-recolhida .zk-estado,
    .painel.zk-recolhida .zk-cabecalho-info { display: none; }
    /* Na aba estreita o botão ocupa a largura toda — sem isso ele estoura a
       aba (padding lateral próprio) e parte da área clicável dele fica FORA
       da janela, à direita: recolher passaria a ser um caminho sem volta. */
    .painel.zk-recolhida .zk-cabecalho { padding: 8px 4px; border-bottom: 0; }
    .painel.zk-recolhida .zk-recolher { flex: 1 1 auto; width: 100%; padding: 4px 0; }

    /* Cabeçalho FIXO no topo: o breadcrumb do elemento selecionado continua
       visível enquanto o resto rola (flex: 0 0 auto contra o .zk-conteudo,
       que é o único a rolar). */
    .zk-cabecalho { flex: 0 0 auto; display: flex; align-items: flex-start; gap: 10px;
                    padding: 16px 18px; border-bottom: 1px solid var(--zk-linha); background: var(--zk-bg); }
    .zk-cabecalho-info { flex: 1 1 auto; min-width: 0; }
    .zk-conteudo { flex: 1 1 auto; overflow-y: auto; padding: 16px 18px 24px; }
    .zk-vazio { color: var(--zk-texto-dim); }

    .painel b { color: var(--zk-texto); font-weight: 700; }
    .aviso { color: #ffb37a; }
    .dica { margin-top: 10px; color: var(--zk-texto-dim); font-size: 12px; }
    button { background: var(--zk-accent); color: var(--zk-accent-texto); border: 0; border-radius: var(--zk-raio);
             padding: 9px 14px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
             min-height: 34px; }
    button:hover { background: var(--zk-accent-claro); }

    /* Botão de recolher: cromo, não ação principal — neutro. */
    .zk-recolher { flex: 0 0 auto; background: transparent; color: var(--zk-texto-dim);
                   border: 1px solid var(--zk-linha); min-height: 30px; padding: 4px 10px; }
    .zk-recolher:hover { background: var(--zk-superficie); color: var(--zk-texto); }

    /* destaques do diálogo de N elementos: marcações no Shadow DOM, nunca no
       elemento do autor — pointer-events:none pra nunca interceptar clique. */
    .destaque { position: fixed; pointer-events: none; z-index: 2147483647; border-radius: var(--zk-raio-sm); box-sizing: border-box; }
    .destaque-selecionado { border: 2px solid var(--zk-accent); background: rgba(177,78,255,.12); }
    .destaque-outros { border: 2px dashed var(--zk-accent); animation: zk-piscar 900ms ease-in-out infinite; }
    @keyframes zk-piscar { 0%, 100% { opacity: .35; } 50% { opacity: .95; } }

    /* diálogo de confirmação: precisa parecer uma PERGUNTA aguardando
       resposta, não um erro — moldura própria, botões bem distintos entre si.
       Cromo neutro: só o botão primário é roxo. */
    .pergunta { border: 1px solid var(--zk-linha); background: var(--zk-superficie); border-radius: var(--zk-raio);
                padding: 14px 16px; margin: 0 0 14px; }
    .pergunta-titulo { font-weight: 700; color: var(--zk-texto-dim); text-transform: uppercase;
                        font-size: 12px; letter-spacing: .06em; margin-bottom: 8px; }
    .botoes-confirm { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
    .botao-primario { background: var(--zk-accent); color: var(--zk-accent-texto); }
    .botao-secundario { background: transparent; color: var(--zk-texto); border: 1px solid var(--zk-linha); }
    .botao-neutro { background: transparent; color: var(--zk-texto-dim); border: 1px solid var(--zk-linha); }
    .botao-secundario:hover, .botao-neutro:hover { background: var(--zk-superficie); }

    /* barra de ferramentas (M2): grupos colapsáveis — <details> nativo, sem
       JS de abrir/fechar. Agora com respiro: a barra é usada por minutos
       seguidos, não é um HUD de canto. */
    .zk-barra { margin-top: 16px; }
    .zk-grupo { border-top: 1px solid var(--zk-linha); padding: 12px 0; }
    .zk-grupo summary { cursor: pointer; font-weight: 600; color: var(--zk-texto-dim); font-size: 12px;
                         text-transform: uppercase; letter-spacing: .08em; padding: 4px 0; }
    /* ESTADO LIGADO da aba/grupo — um dos poucos lugares com roxo. */
    .zk-grupo[open] > summary { color: var(--zk-texto); }
    .zk-grupo[open] > summary::marker { color: var(--zk-accent); }
    .zk-controle { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 10px;
                   background: var(--zk-superficie); border-radius: var(--zk-raio); padding: 12px 14px; }
    .zk-rotulo { flex: 1 1 auto; color: var(--zk-texto-dim); font-size: 13px; }
    /* valor numérico do controle em uso — roxo pontual. */
    /* valor numérico: MONO de propósito — dígito de largura fixa não faz a
       linha do controle pular enquanto o slider é arrastado. */
    .zk-valor { flex: 0 0 auto; font-size: 13px; color: var(--zk-accent); font-weight: 700;
                font-family: var(--zk-fonte-mono); }
    .zk-controle button { padding: 6px 12px; min-width: 36px; min-height: 32px; }
    /* slider: trilho neutro, PREENCHIMENTO e POLEGAR roxos (accent-color faz
       os dois em navegador moderno) — o outro lugar do roxo pontual. */
    .zk-slider { flex: 1 1 100%; -webkit-appearance: none; appearance: none; width: 100%; height: 6px;
                 border-radius: var(--zk-raio-sm); background: var(--zk-linha); accent-color: var(--zk-accent);
                 margin: 6px 0 2px; }
    .zk-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 18px; height: 18px;
                 border-radius: var(--zk-raio-sm); background: var(--zk-accent); border: 2px solid var(--zk-accent-2); cursor: pointer; }
    .zk-select { background: var(--zk-bg); color: var(--zk-texto); border: 1px solid var(--zk-linha);
                 border-radius: var(--zk-raio); font: inherit; font-size: 13px; padding: 6px 8px; }
    .zk-aviso-controle { font-size: 12.5px; color: var(--zk-texto-dim); }
    .zk-controle-cor { align-items: flex-start; }
    .zk-pega-cor { display: flex; flex-direction: column; gap: 8px; }
    .zk-amostras { display: flex; flex-wrap: wrap; gap: 8px; }
    .zk-amostra { width: 28px; height: 28px; border-radius: var(--zk-raio); padding: 0; min-height: 28px;
                  border: 1px solid var(--zk-linha); }
    .zk-amostra-selecionada { outline: 2px solid var(--zk-accent); outline-offset: 2px; }
    .zk-escape-cor { width: 40px; height: 30px; padding: 0; border: 0; background: none; cursor: pointer; min-height: 30px; }

    /* breadcrumb pai/filho (M2) — mora no CABEÇALHO fixo: o seletor do
       elemento atual nunca sai da vista, por mais que a barra role. */
    .zk-breadcrumb { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .zk-breadcrumb-sel { color: var(--zk-texto); font-weight: 700; font-size: 15px;
                          overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .zk-breadcrumb-nav { display: flex; gap: 8px; flex: 0 0 auto; margin-top: 10px; }
    .zk-breadcrumb-nav button { padding: 5px 10px; font-size: 12px; min-height: 30px;
                                 background: transparent; color: var(--zk-texto); border: 1px solid var(--zk-linha); }
    .zk-breadcrumb-nav button:hover { background: var(--zk-superficie); }
    .zk-breadcrumb-nav button:disabled { opacity: .35; cursor: not-allowed; background: transparent; color: var(--zk-texto-dim); }
    .zk-breadcrumb-nav button:disabled:hover { background: transparent; }

    .zk-ia { display: flex; flex-direction: column; gap: 10px; margin-top: 6px; }
    .zk-ia-tx { font: inherit; font-size: 13px; background: var(--zk-bg); color: var(--zk-texto); border: 1px solid var(--zk-linha); border-radius: var(--zk-raio); padding: 10px; resize: vertical; min-height: 64px; }
    /* FAIXA DE ESTADO — permanente, no rodapé da barra. A ferramenta grava a
       cada edição; o que faltava era EVIDÊNCIA. Aqui ficam o nome do arquivo
       em edição (visível desde antes da primeira edição), a hora da última
       gravação, o contador da sessão, o aviso do git quando houver, e o
       botão "Ver alterações" — que pede ao servidor o git diff do arquivo
       desde o início da sessão. Um botão "salvar" seria mentira: não existe
       nada pendente pra salvar. */
    .zk-estado { flex: 0 0 auto; border-top: 1px solid var(--zk-linha); background: var(--zk-superficie);
                 padding: 10px 18px; font-size: 12px; color: var(--zk-texto-dim);
                 display: flex; flex-direction: column; gap: 8px; }
    .zk-estado-linha { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .zk-estado-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                     font-family: var(--zk-fonte-mono); }
    .zk-estado-salvo { color: var(--zk-texto); }
    .zk-estado button { flex: 0 0 auto; padding: 4px 10px; font-size: 12px; min-height: 28px;
                        background: transparent; color: var(--zk-texto); border: 1px solid var(--zk-linha); }
    .zk-estado button:hover { background: var(--zk-bg); }
    .zk-diff { font: 12px/1.5 var(--zk-fonte-mono); background: var(--zk-bg); color: var(--zk-texto);
               border: 1px solid var(--zk-linha); border-radius: var(--zk-raio); padding: 10px;
               height: 160px; width: 100%; box-sizing: border-box; resize: vertical;
               overflow: auto; white-space: pre; }

    /* saída do handoff: o PROMPT em destaque (o dono quer VER o que vai
       colar na IA) e, abaixo, a referência curta ao JSON da fila como
       segunda opção pra quem usa Claude Code na mesma pasta. */
    .zk-ia-saida { display: flex; flex-direction: column; gap: 8px; margin-bottom: 14px; }
    .zk-ia-titulo { font-weight: 700; color: var(--zk-texto-dim); text-transform: uppercase;
                    font-size: 12px; letter-spacing: .06em; }
    .zk-prompt { font: 12px/1.5 var(--zk-fonte-mono); background: var(--zk-superficie); color: var(--zk-texto);
                 border: 1px solid var(--zk-linha); border-radius: var(--zk-raio); padding: 10px;
                 height: 220px; width: 100%; box-sizing: border-box; resize: vertical;
                 overflow: auto; white-space: pre-wrap; }
    .zk-ia-ln { font: 12px/1.5 var(--zk-fonte-mono); background: var(--zk-superficie); border: 1px solid var(--zk-linha); border-radius: var(--zk-raio); padding: 10px; word-break: break-word; user-select: all; }
  `
  const contorno = document.createElement('div')
  contorno.className = 'contorno'
  contorno.style.display = 'none'

  // A barra é fixa e de altura total (CSS acima). A estrutura tem duas
  // partes irmãs, e a divisão é o que faz o cabeçalho ficar parado enquanto o
  // resto rola: `.zk-cabecalho` (flex: 0 0 auto) e `.zk-conteudo`
  // (flex: 1 1 auto; overflow-y: auto). Todo `innerHTML` de mensagem vai pro
  // CONTEÚDO — nunca no `.painel`, que perderia o cabeçalho junto.
  const painel = document.createElement('div')
  painel.className = 'painel'

  const cabecalho = document.createElement('div')
  cabecalho.className = 'zk-cabecalho'

  const conteudo = document.createElement('div')
  conteudo.className = 'zk-conteudo'

  // Terceiro irmão (flex: 0 0 auto, como o cabeçalho): fica parado no rodapé
  // enquanto só o `.zk-conteudo` rola. Por isso a faixa de estado nunca sai
  // da vista, por mais que a barra esteja rolada.
  const estado = document.createElement('div')
  estado.className = 'zk-estado'

  painel.append(cabecalho, conteudo, estado)
  root.append(style, contorno, painel)

  let alvo: Element | null = null
  let govAtual: Governing | null = null
  let mediaAtual: string | null = null
  let recolhida = false

  // Estado da SESSÃO, mostrado na faixa do rodapé. Nada disto é "pendente":
  // a edição já está no disco quando o `ok` chega — estes valores são o
  // recibo dela.
  const arquivoEmEdicao = (window as unknown as { __ZK_ARQUIVO?: string }).__ZK_ARQUIVO || '(arquivo)'
  /**
   * Folhas que o editor NÃO enxerga, contadas POR MOTIVO pelo servidor, e os
   * `href` de cada uma. A faixa conta a causa certa — é o que separa "a
   * ferramenta está quebrada" de "essa regra vem de um CSS que não é seu" e,
   * principalmente, de "esse CSS é seu, mas eu não consegui ler".
   */
  const ignoradasPorMotivo = (window as unknown as { __ZK_IGNORADAS?: Record<string, number> }).__ZK_IGNORADAS ?? {}
  const arquivosIgnorados = (window as unknown as { __ZK_IGNORADAS_ARQUIVOS?: Record<string, string[]> }).__ZK_IGNORADAS_ARQUIVOS ?? {}
  const frasesDasFolhasIgnoradas = frasesDeFolhasIgnoradas(ignoradasPorMotivo, arquivosIgnorados)
  let edicoesDaSessao = 0
  let horaDaUltimaGravacao: string | null = null
  let avisoGitDaSessao: string | null = null
  /** Texto do último "Ver alterações" — `null` enquanto o usuário não pediu. */
  let textoDoDiff: string | null = null
  /**
   * Existe passo pra desfazer AGORA — o servidor manda no `ok` de cada
   * gravação. É o que faz a faixa oferecer o Ctrl+Z em vez de deixar o
   * atalho existir sem ninguém saber que ele existe.
   */
  let podeDesfazerAgora = false
  /**
   * Qual das duas ações o usuário disparou por último. O servidor responde
   * `undo-ok` tanto pra desfazer quanto pra refazer (é a mesma gravação) —
   * quem sabe qual foi é quem mandou.
   */
  let ultimaAcaoDeDesfazer: 'undo' | 'redo' | null = null

  /**
   * Confirmação do desfazer que precisa ATRAVESSAR o `location.reload()`.
   * Sem isto, o usuário aperta Ctrl+Z, a página pisca, e ele não sabe o que
   * foi desfeito nem que Ctrl+Shift+Z refaz — `descricao`/`podeRefazer` são
   * descartados antes de qualquer coisa aparecer na tela. `sessionStorage`
   * (não `localStorage`): desfazer é da SESSÃO, e a aba fechada zera junto.
   */
  const CHAVE_AVISO_DESFAZER = 'zk-pincel-aviso-desfazer'

  /**
   * Lê e LIMPA o aviso na mesma passada — se ficasse guardado, um recarregamento
   * manual mais tarde repetiria a mensagem como se algo tivesse acabado de ser
   * desfeito. Tudo em `try`: `sessionStorage` estoura em contexto sem
   * armazenamento (arquivo local com restrição, modo restrito do navegador), e
   * isso não pode derrubar a barra inteira.
   */
  const consumirAvisoDeDesfazer = (): string | null => {
    try {
      const guardado = sessionStorage.getItem(CHAVE_AVISO_DESFAZER)
      if (guardado !== null) sessionStorage.removeItem(CHAVE_AVISO_DESFAZER)
      return guardado
    } catch {
      return null
    }
  }

  const guardarAvisoDeDesfazer = (texto: string): void => {
    try {
      sessionStorage.setItem(CHAVE_AVISO_DESFAZER, texto)
    } catch {
      /* sem armazenamento: o desfazer já aconteceu no arquivo, só o aviso se perde */
    }
  }

  /** Aviso do desfazer que sobreviveu ao reload — mostrado na faixa e zerado na próxima gravação. */
  let avisoDeDesfazer: string | null = consumirAvisoDeDesfazer()

  /** HH:MM local — o usuário confere contra o relógio dele, não contra um ISO. */
  const horaAgora = (): string => {
    const d = new Date()
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  /**
   * (Re)desenha a faixa de estado. É a resposta ao "quero ter certeza que
   * ficou salvo": em vez de um botão de salvar que não teria o que salvar,
   * mostra QUAL arquivo, QUANDO foi a última gravação, QUANTAS edições
   * saíram nesta sessão — e oferece a prova concreta (o diff).
   */
  const renderizarEstado = (): void => {
    const plural = edicoesDaSessao === 1 ? 'edição' : 'edições'
    const base = horaDaUltimaGravacao === null
      ? `nenhuma edição ainda · ${arquivoEmEdicao}`
      : `✓ salvo · ${arquivoEmEdicao} · ${horaDaUltimaGravacao} · ${edicoesDaSessao} ${plural}`
    // `podeDesfazer` vem do `ok` do servidor: o atalho só é anunciado quando
    // existe passo pra desfazer de verdade.
    const resumo = podeDesfazerAgora ? `${base} · Ctrl+Z desfaz` : base

    // Uma folha que a ferramenta não lê some do painel sem explicação nenhuma
    // — o usuário clica num elemento governado por ela e conclui que o editor
    // não funciona. A frase é fixa na faixa, não um aviso que passa. Uma
    // frase por CAUSA (ver `frasesDeFolhasIgnoradas`): "não é sua" e "é sua,
    // mas não deu pra ler" mandam o usuário procurar em lugares diferentes.
    const invisiveis = frasesDasFolhasIgnoradas
      .map(f => `<div class="zk-estado-txt" id="${f.id}">${escaparHtml(f.texto)}</div>`)
      .join('')

    estado.innerHTML = `
      <div class="zk-estado-linha">
        <span class="zk-estado-txt${horaDaUltimaGravacao ? ' zk-estado-salvo' : ''}">${escaparHtml(resumo)}</span>
        <button type="button" id="zk-ver-alteracoes">Ver alterações</button>
      </div>
      ${invisiveis}
      ${avisoDeDesfazer === null ? '' : `<div class="zk-estado-txt zk-estado-salvo" id="zk-aviso-desfazer">${escaparHtml(avisoDeDesfazer)}</div>`}
      ${avisoGitDaSessao ? `<div class="aviso">${escaparHtml(avisoGitDaSessao)}</div>` : ''}
      ${textoDoDiff === null ? '' : `<textarea class="zk-diff" id="zk-diff" readonly spellcheck="false">${escaparHtml(textoDoDiff)}</textarea>`}`

    root.getElementById?.('zk-ver-alteracoes')?.addEventListener('click', () => enviar({ type: 'diff' }))
  }

  /** Escreve no corpo rolável — o cabeçalho fixo continua onde está. */
  const definirConteudo = (html: string): void => { conteudo.innerHTML = html }

  /**
   * Cabeçalho fixo: botão de recolher + breadcrumb do elemento selecionado
   * (seletor atual e navegação pai/filho). Reconstruído a cada render porque
   * o destino de pai/filho muda com a seleção — o ESTADO de recolhida vive na
   * classe do `.painel`, que nunca é recriado, então recolher/reabrir não
   * depende desta função nem perde nada.
   */
  const renderizarCabecalho = (): void => {
    const paiCarimbado = alvo ? acharPaiCarimbado(alvo) : null
    const filhoCarimbado = alvo ? acharPrimeiroFilhoCarimbado(alvo) : null
    const titulo = alvo ? seletorDe(alvo) : 'ZARK Pincel'

    cabecalho.innerHTML = `
      <div class="zk-cabecalho-info">
        <div class="zk-breadcrumb"><span class="zk-breadcrumb-sel">${titulo}</span></div>
        <div class="zk-breadcrumb-nav">
          <button type="button" id="zk-nav-pai" ${paiCarimbado ? '' : 'disabled'}>↰ pai</button>
          <button type="button" id="zk-nav-filho" ${filhoCarimbado ? '' : 'disabled'}>filho ↳</button>
        </div>
      </div>
      <button type="button" id="zk-recolher" class="zk-recolher"
              title="${recolhida ? 'mostrar a barra' : 'recolher a barra'}">${recolhida ? '‹' : '›'}</button>`

    root.getElementById?.('zk-nav-pai')?.addEventListener('click', () => {
      if (paiCarimbado) selecionarElemento(paiCarimbado)
    })
    root.getElementById?.('zk-nav-filho')?.addEventListener('click', () => {
      if (filhoCarimbado) selecionarElemento(filhoCarimbado)
    })
    root.getElementById?.('zk-recolher')?.addEventListener('click', alternarRecolhida)
  }

  /**
   * Recolhe/reabre a barra. Só troca a classe do `.painel` (e o rótulo do
   * botão): nenhum nó é removido, nenhum estado é zerado — por isso a seleção
   * atual, os grupos abertos e o texto digitado no campo da IA sobrevivem ao
   * ciclo. É como o usuário vê o que está atrás da barra sem perder o que
   * estava fazendo.
   */
  function alternarRecolhida(): void {
    recolhida = !recolhida
    painel.classList.toggle(CLASSE_RECOLHIDA, recolhida)
    renderizarCabecalho()
  }

  // Estado inicial: sem seleção, cabeçalho com o botão de recolher já ativo,
  // e a faixa de estado já dizendo qual arquivo está em edição — antes de
  // qualquer edição acontecer.
  renderizarCabecalho()
  definirConteudo(CONTEUDO_VAZIO)
  renderizarEstado()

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
    definirConteudo(CONTEUDO_VAZIO)
    renderizarCabecalho()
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

    // Breadcrumb pai/filho (M2) mora no CABEÇALHO FIXO — ver
    // renderizarCabecalho. Fica visível o tempo todo, mesmo com a barra
    // rolada até o fim dos grupos.
    renderizarCabecalho()

    definirConteudo(`
      ${mensagem}
      <div>font-size: ${atualFontSize}</div>
      <div>regra: ${govAtual ? govAtual.selector : '(nenhuma — vai criar)'}</div>
      <div>${mediaAtual ? `● ${mediaAtual}` : '● desktop (regra base)'}</div>
      ${controles}`)

    // Barra de ferramentas nova (cor, resto da tipografia, espaçamento) —
    // reconstruída do zero a cada render (o `innerHTML` de cima já limpou o
    // que existia antes). Só entra se houver um zkId válido: sem ele não há
    // onde gravar nenhum patch destes grupos, mesma exigência de sempre.
    // Independente do font-size estar `bloqueado` — as outras propriedades
    // são ajustáveis à parte.
    const zkIdParaPainel = zkIdDe(elAtual)
    if (zkIdParaPainel !== null) {
      conteudo.appendChild(montarPainel(root, {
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
      alvo = null
      renderizarCabecalho()
      definirConteudo(`<span class="aviso">${pode.motivo}</span>`)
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
      definirConteudo(`<span class="aviso">${pode.motivo}</span>`)
      return
    }

    alvo = el
    mediaAtual = activeMedia(rules)
    govAtual = resolveGoverning(el, 'font-size', rules, mediaAtual)
    renderizarCabecalho()
    definirConteudo(`<div><b>${seletorDe(el)}</b></div><div class="aviso">editando texto — Enter grava, Esc cancela</div>`)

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
    // `alvoDoEvento`, não `e.target`: a textarea do "Pedir pra IA" está numa
    // shadow root, e o retargeting entregaria o HOST aqui — ver keyboard.ts.
    if (estaDigitando(alvoDoEvento(e))) return

    if (confirmPendente) {
      if (e.key === '1') { e.preventDefault(); responderMudarTodos() }
      else if (e.key === '2') { e.preventDefault(); responderSoEste() }
      else if (e.key === 'Escape') { e.preventDefault(); responderCancelar() }
      return
    }

    // Desfazer/refazer. Não exige seleção: desfazer é sobre o ARQUIVO, não
    // sobre o elemento selecionado. A guarda de `estaDigitando` já rodou na
    // primeira linha desta função — com o cursor num texto em edição, Ctrl+Z
    // é o desfazer nativo do campo, e sequestrá-lo destruiria a edição em
    // andamento em vez de ajudar.
    const desfazer = acaoDeDesfazer(e)
    if (desfazer) {
      e.preventDefault()
      // Guardado ANTES do envio: a resposta (`undo-ok`) é a mesma pras duas
      // ações, e é isto que diz se o aviso na faixa fala "desfeito" ou
      // "refeito".
      ultimaAcaoDeDesfazer = desfazer
      enviar({ type: desfazer })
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

  /**
   * Liga o botão "Copiar prompt" ao campo que ACABOU de ser desenhado. Copia
   * o `value` do próprio campo — exatamente o texto que o usuário está
   * vendo — em vez de remontar o prompt: duas montagens poderiam divergir, e
   * aí o que ele colaria na IA não seria o que ele leu na tela.
   */
  const ligarCopiarPrompt = (): void => {
    const campo = root.getElementById?.('zk-prompt')
    const botao = root.getElementById?.('zk-copiar-prompt')
    if (!campo || !botao) return

    botao.addEventListener('click', () => {
      const texto = (campo as HTMLTextAreaElement).value
      // best-effort: `navigator.clipboard` pode faltar (contexto não seguro,
      // permissão negada) e não há como saber ANTES de tentar. O campo
      // continua selecionável na tela pra copiar à mão — por isso o botão
      // conta o que aconteceu em vez de fingir sucesso.
      navigator.clipboard?.writeText(texto)
        .then(() => { botao.textContent = 'Copiado ✓' })
        .catch(() => { botao.textContent = 'não consegui copiar — selecione o texto acima' })
    })
  }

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
            applyWrittenValue(rules, {
              selector: msg.rule.selector, media: msg.rule.media, prop, value: msg.rule.value,
              // A folha em que a escrita CAIU — sem ela, a entrada atualizada
              // podia ser a de outra folha com o mesmo seletor (ver
              // `applyWrittenValue`).
              fonte: msg.rule.fonte,
            })
            govAtual = {
              selector: msg.rule.selector,
              media: msg.rule.media,
              specificity: specificityOf(msg.rule.selector),
              value: msg.rule.value,
            }
          }
        }

        // Recibo da gravação que ACABOU de acontecer no disco — a faixa do
        // rodapé é a única parte da barra que sobrevive a trocar de seleção,
        // então é nela que o histórico da sessão se acumula.
        edicoesDaSessao++
        horaDaUltimaGravacao = horaAgora()
        avisoGitDaSessao = msg.avisoGit ?? null
        podeDesfazerAgora = msg.podeDesfazer ?? podeDesfazerAgora
        // Gravação nova: o aviso do desfazer anterior deixou de ser o que
        // acabou de acontecer — some em vez de virar recibo velho na tela.
        avisoDeDesfazer = null
        renderizarEstado()

        const avisoGit = msg.avisoGit ? `<div class="aviso">${msg.avisoGit}</div>` : ''
        const plural = msg.targets === 1 ? '' : 's'
        const confirmacao = `<div>✓ salvo (${msg.targets} elemento${plural})</div>${avisoGit}`

        if (alvo) {
          // continua editável: o usuário pode clicar A+/A- de novo sem
          // precisar reselecionar o elemento na página.
          renderizarSelecao(confirmacao)
        } else {
          definirConteudo(confirmacao)
        }
        break
      }

      case 'confirm': {
        confirmPendente = true
        desenharDestaques(msg.selector)

        definirConteudo(`
          <div class="pergunta">
            <div class="pergunta-titulo">⚠ aguardando decisão</div>
            <div>essa regra atinge <b>${msg.targets}</b> elementos — o que fazer?</div>
            <div class="botoes-confirm">
              <button id="mudar-todos" class="botao-primario">mudar todos (${msg.targets})</button>
              <button id="so-este" class="botao-secundario">só este</button>
              <button id="cancelar" class="botao-neutro">cancelar</button>
            </div>
            <div class="dica">1 mudar todos · 2 só este · esc cancela</div>
          </div>`)

        root.getElementById?.('mudar-todos')?.addEventListener('click', responderMudarTodos)
        root.getElementById?.('so-este')?.addEventListener('click', responderSoEste)
        root.getElementById?.('cancelar')?.addEventListener('click', responderCancelar)
        break
      }

      case 'conflict':
        definirConteudo(`<span class="aviso">o arquivo mudou por fora — recarregue a página para continuar editando.</span>`)
        break

      case 'error':
        definirConteudo(`<span class="aviso">${msg.message}</span>`)
        break

      case 'diff-ok': {
        // O servidor manda UM texto pronto (o diff de verdade, ou a
        // explicação de por que não há histórico) — a barra só exibe. Sem
        // duas versões da mesma frase em dois lugares.
        textoDoDiff = msg.texto
        renderizarEstado()
        break
      }

      case 'handoff-ok': {
        // DUAS saídas (o pedido do dono depois de testar): o PROMPT COMPLETO
        // visível num campo somente-leitura e selecionável, com botão de
        // copiar — é o que ele cola em qualquer IA — e, abaixo, a referência
        // curta ao JSON já gravado na fila, que gasta muito menos token pra
        // quem usa Claude Code nesta mesma pasta. Nada de cópia automática
        // pra área de transferência: copiar é o clique do usuário agora, não
        // um efeito colateral surpresa.
        const msgIA = `
          <div class="zk-ia-saida">
            <div class="zk-ia-titulo">prompt pronto — cole em qualquer IA</div>
            <textarea class="zk-prompt" id="zk-prompt" readonly spellcheck="false">${escaparHtml(msg.prompt)}</textarea>
            <button type="button" id="zk-copiar-prompt">Copiar prompt</button>
            <div class="dica">usa Claude Code nesta pasta? a referência abaixo gasta menos token — o pedido inteiro já está em ${escaparHtml(msg.arquivo)}</div>
            <div class="zk-ia-ln">${escaparHtml(msg.linha)}</div>
          </div>`
        if (alvo) renderizarSelecao(msgIA)
        else definirConteudo(msgIA)
        ligarCopiarPrompt()
        break
      }

      case 'undo-ok': {
        // O reload descarta `descricao`/`podeDesfazer`/`podeRefazer` antes de
        // qualquer coisa aparecer — sem guardar isto, o usuário aperta Ctrl+Z,
        // a página pisca, e ele não sabe O QUE foi desfeito nem que dá pra
        // refazer. A faixa de estado remontada mostra e limpa (spec §4.2/§4.4).
        const refazendo = ultimaAcaoDeDesfazer === 'redo'
        guardarAvisoDeDesfazer(refazendo
          ? `refeito: ${msg.descricao} · Ctrl+Z desfaz`
          : `desfeito: ${msg.descricao} · Ctrl+Shift+Z refaz`)

        // Recarrega em vez de tentar reverter o DOM: desfazer pode ter
        // revertido texto, CSS ou (no M6) a estrutura do HTML. Só recarregar
        // garante que a tela corresponde ao arquivo.
        location.reload()
        return
      }
      case 'undo-vazio':
      case 'undo-recusado': {
        // Mesmo padrão do `handoff-ok` acima: quem tinha um elemento
        // selecionado não pode perder o painel dele por causa de um aviso —
        // o aviso entra COMO mensagem no topo da seleção, não no lugar dela.
        const avisoUndo = `<div class="aviso">${escaparHtml(msg.motivo)}</div>`
        if (alvo) renderizarSelecao(avisoUndo)
        else definirConteudo(avisoUndo)
        return
      }
    }
  }

  const destroy = (): void => {
    // Ver comentário de OverlayHandle.destroy: existe para isolamento de
    // teste, não por um caminho de produção real.
    limparDestaques()
    document.removeEventListener('mousemove', aoMoverMouse)
    document.removeEventListener('click', aoClicar, true)
    document.removeEventListener('dblclick', aoDarDuploClique, true)
    document.removeEventListener('keydown', aoTeclado)
  }

  return { handleResponse, destroy }
}
