// @vitest-environment node
//
// Critério de aceitação em CHROME REAL — não happy-dom. Os dois defeitos que
// motivam este arquivo (painel atrás da página por z-index, seleção pegando
// a folha inline errada) só apareceram quando um Chrome de verdade foi
// dirigido pelo DevTools Protocol e clicado; 153 testes em happy-dom
// passavam com a ferramenta inutilizável no navegador, porque happy-dom não
// tem empilhamento nem pintura. Ver .superpowers/sdd/m15-correcoes/c4-clamp-e-chrome-report.md
// pra por que este arquivo roda separado da suíte rápida (`npm run test:chrome`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Declaration } from 'postcss'
import { serve, type PincelServer } from '../src/server/serve.js'
import { initRepo } from '../src/server/git.js'
import { bundleOverlay } from '../src/server/bundle.js'
import { index } from '../src/server/load.js'
import { mediaOf } from '../src/server/convention.js'
import { findChrome, launchHeadlessChrome, type ChromeHandle } from './support/chrome.js'
import { connectToTab, evaluate, clickAt, dblClickAt, pressKey, insertText, type CdpConnection } from './support/cdp.js'
import { waitFor } from './support/wait-for.js'
import { scrollIntoViewAndSettle } from './support/scroll.js'

const fixture = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url))

// Descoberto uma vez, no carregamento do módulo — describe.skipIf precisa do
// booleano síncrono, antes de qualquer beforeAll rodar. Outra máquina pode
// não ter Chrome/Chromium instalado: a suíte PULA com mensagem clara, nunca
// falha por isso.
const chromePath = findChrome()

/** Ponto (x, y) no viewport de um elemento da PÁGINA (fora do shadow root), pelo seletor CSS. */
const RETANGULO_DE = (seletor: string): string => `
  (() => {
    const el = document.querySelector(${JSON.stringify(seletor)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()
`

// O host do overlay é o único elemento em `body *` com shadowRoot — não
// depende de posição, id ou classe (bootstrap.ts não dá nome nenhum a ele).
const ACHAR_HOST = `[...document.querySelectorAll('body *')].find(el => el.shadowRoot)`

/** Ponto (x, y) de um elemento DENTRO do shadow root do overlay, por um seletor CSS resolvido lá dentro. */
const RETANGULO_NO_SHADOW = (seletor: string): string => `
  (() => {
    const host = ${ACHAR_HOST};
    const el = host && host.shadowRoot.querySelector(${JSON.stringify(seletor)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()
`

/** Acha, dentro do shadow root, o <summary> cujo texto é exatamente `titulo`, e devolve seu ponto central. */
const RETANGULO_DO_SUMMARY = (titulo: string): string => `
  (() => {
    const host = ${ACHAR_HOST};
    const summaries = host ? [...host.shadowRoot.querySelectorAll('summary')] : [];
    const el = summaries.find(s => s.textContent === ${JSON.stringify(titulo)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()
`

describe.skipIf(!chromePath)('aceitação em Chrome real (CDP) — painel, seleção e escrita', () => {
  let dir: string
  let file: string
  let server: PincelServer
  let chrome: ChromeHandle
  let cdp: CdpConnection

  // Limpeza acumulada NA ORDEM em que os recursos foram criados — roda em
  // ordem reversa no afterAll, mesmo se o beforeAll quebrar no meio (cada
  // `push` só acontece depois que o recurso correspondente já existe) e
  // mesmo se algum `it` falhar (afterAll roda independente do resultado dos
  // testes). Cada tarefa é best-effort: uma falha de limpeza não pode
  // mascarar o erro real do teste.
  const limpeza: Array<() => void | Promise<void>> = []

  /** Texto atual do painel do overlay (dentro do shadow root). */
  const painelTexto = (): Promise<string> => evaluate<string>(cdp, `
    (() => { const host = ${ACHAR_HOST}; return host && host.shadowRoot.querySelector('.painel').textContent; })()
  `)

  /**
   * Espera uma gravação terminar olhando pros DOIS lados: o disco (o
   * servidor escreve o arquivo) e o painel do overlay (o cliente processa o
   * `ok` e re-renderiza a seleção com o novo estado — sha, `govAtual`).
   * São dois caminhos independentes — o disco muda primeiro (o servidor
   * escreve ANTES de responder pelo WebSocket), mas nada garante que o
   * CLIENTE já processou a resposta só porque o disco já mudou. Sem esperar
   * os dois, a PRÓXIMA ação que dependa do estado do cliente (o `sha` da
   * sessão) pode disparar contra um cliente ainda desatualizado e virar
   * `conflict` — não é o defeito sendo testado, é uma corrida do HARNESS de
   * teste (diagnosticada durante C9: o painel mostrava "o arquivo mudou por
   * fora — recarregue a página", ou seja, um `conflict` genuíno por causa
   * da corrida, não do produto).
   */
  const esperarGravacaoConfirmada = async (antesDisco: string, antesPainel: string, mensagem: string): Promise<string> =>
    waitFor(
      async () => {
        const atual = readFileSync(file, 'utf8')
        if (atual === antesDisco) return null
        const painelAtual = await painelTexto()
        return painelAtual !== antesPainel ? atual : null
      },
      { message: mensagem },
    )

  /**
   * `.painel` tem `max-height` com scroll interno — com outros grupos
   * abertos (ex.: Espaçamento, num `<div>`), um elemento mais abaixo na
   * barra pode nascer FORA da área visível (recortada pelo overflow) ou
   * até fora do viewport da janela. `scrollIntoView` dentro do próprio
   * `.painel` traz o elemento pra dentro da parte visível antes de
   * medir/clicar — sem isso, o clique pode mirar num ponto fora da janela
   * e não acertar nada (defeito reproduzido manualmente: y calculado >
   * innerHeight, o clique não abria nem gravava nada).
   *
   * Mora no escopo da SUÍTE (não do describe do handoff) porque o teste de
   * desfazer na textarea precisa exatamente da mesma medição — duplicá-la
   * criaria duas versões da mesma regra de clique.
   */
  const pontoClicavelNoShadow = (seletor: string): Promise<{ x: number; y: number }> =>
    waitFor(
      () => evaluate<{ x: number; y: number } | null>(cdp, `
        (() => {
          const h = ${ACHAR_HOST};
          const el = h.shadowRoot.querySelector(${JSON.stringify(seletor)});
          if (!el) return null;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return null;
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null;
          return { x, y };
        })()
      `),
      { message: `"${seletor}" nunca ficou num ponto clicável dentro da janela` },
    )

  /**
   * Espera o WebSocket da página estar de fato ABERTO — não só o overlay
   * montado. `bootstrap()` cria o socket e monta a UI no mesmo tique, mas o
   * socket ainda está CONNECTING: um `send` nesse instante estoura e a
   * mensagem se perde. Depois de um `location.reload()` (que todo `undo-ok`
   * dispara) essa janela é real, e a tecla seguinte cairia no vazio.
   *
   * A prova é um ida-e-volta de verdade pelo socket: pedir o diff pelo botão
   * da faixa e ver a resposta virar campo na tela. O clique é repetido a cada
   * volta porque o primeiro pode ter sido justamente o que se perdeu —
   * pedir o diff de novo é idempotente (é uma leitura).
   */
  const esperarSocketAberto = (): Promise<true> =>
    waitFor(
      async () => {
        const respondeu = await evaluate<boolean>(cdp, `
          !!(${ACHAR_HOST} && ${ACHAR_HOST}.shadowRoot.getElementById('zk-diff'))
        `)
        if (respondeu) return true
        const botao = await pontoClicavelNoShadow('#zk-ver-alteracoes')
        await clickAt(cdp, botao.x, botao.y)
        return null
      },
      { message: 'o WebSocket da página recarregada nunca respondeu — o socket não abriu' },
    )

  beforeAll(async () => {
    if (!chromePath) return   // describe.skipIf já pulou a suíte; nada a montar

    dir = mkdtempSync(join(tmpdir(), 'pincel-chrome-'))
    limpeza.push(() => rmSync(dir, { recursive: true, force: true }))

    file = join(dir, 'index.html')
    copyFileSync(fixture('landing.html'), file)

    const overlayScript = await bundleOverlay()
    server = await serve({ file, overlayScript, useGit: false })
    limpeza.push(() => server.close())

    const userDataDir = mkdtempSync(join(tmpdir(), 'pincel-chrome-profile-'))
    limpeza.push(() => rmSync(userDataDir, { recursive: true, force: true }))

    const url = `http://localhost:${server.port}`
    chrome = await launchHeadlessChrome(chromePath, userDataDir, url)
    limpeza.push(() => chrome.close())

    cdp = await connectToTab(chrome.port, url)
    limpeza.push(() => cdp.close())

    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')

    // Viewport fixo: o clamp do hero (`clamp(2.6rem, 7vw, 5.4rem)`) satura no
    // teto (5.4rem = 86.4px) a partir de ~1234px de largura — 1280px dá um
    // computado determinístico (86.4px) em qualquer máquina, sem depender do
    // default de janela do Chrome headless.
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    })

    // Espera por CONDIÇÃO (não um sleep fixo): __ZK_RULES só existe depois
    // que o HTML stampado carregou e o script do overlay terminou de rodar.
    await waitFor(
      () => evaluate<boolean>(cdp, `typeof window.__ZK_RULES !== 'undefined'`),
      { message: '__ZK_RULES nunca apareceu — a página/overlay não terminou de carregar' },
    )
  }, 20_000)

  afterAll(async () => {
    for (const tarefa of limpeza.reverse()) {
      try {
        await tarefa()
      } catch {
        /* limpeza best-effort — ver comentário acima de `limpeza` */
      }
    }
  })

  it('painel alcançável, seleção sobe da folha, escrita ponta a ponta e clamp preservado', async () => {
    // ── 1. seleção sobe: clicar no <em> (a FOLHA que elementFromPoint bate) ──
    // seleciona o <h1> do hero, não o próprio <em> ────────────────────────
    const pontoEm = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero h1 em'))
    expect(pontoEm, 'não achei .hero h1 em na página servida').not.toBeNull()
    if (!pontoEm) return

    // Confirma a PRÉ-condição do defeito: no ponto onde vamos clicar,
    // elementFromPoint hoje bate na folha (<em>), não no <h1> — é exatamente
    // essa folha errada que o defeito de seleção pegava sem subir.
    const antesDoClique = await evaluate<string | null>(cdp, `
      (() => { const el = document.elementFromPoint(${pontoEm.x}, ${pontoEm.y}); return el ? el.tagName : null; })()
    `)
    expect(antesDoClique).toBe('EM')

    await clickAt(cdp, pontoEm.x, pontoEm.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('.hero h1'));
        })()
      `),
      { message: 'o painel nunca mostrou a regra governante ".hero h1" depois do clique no <em>' },
    )

    const painelAposSelecao = await evaluate<string>(cdp, `
      (() => { const host = ${ACHAR_HOST}; return host.shadowRoot.querySelector('.painel').textContent; })()
    `)
    // a seleção realmente subiu pro <h1> (não ficou presa no <em>, que não
    // tem regra de font-size nenhuma declarada — só o h1 tem)
    expect(painelAposSelecao).toContain('.hero h1')

    // ── 2. painel alcançável: elementFromPoint no botão A+ devolve o HOST ──
    // do overlay, nunca um elemento da PÁGINA (defeito do z-index) ─────────
    const sondaBotao = await evaluate<{ ok: boolean; tag: string | null; x: number; y: number } | null>(cdp, `
      (() => {
        const host = ${ACHAR_HOST};
        const btn = host && host.shadowRoot.getElementById('mais');
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const el = document.elementFromPoint(cx, cy);
        return { ok: el === host, tag: el ? el.tagName : null, x: cx, y: cy };
      })()
    `)
    expect(sondaBotao, 'botão A+ não foi encontrado no shadow root depois da seleção').not.toBeNull()
    if (!sondaBotao) return
    expect(
      sondaBotao.ok,
      `elementFromPoint no botão A+ devolveu <${sondaBotao.tag}> da PÁGINA em vez do host do overlay`,
    ).toBe(true)

    // ── 3. escrita ponta a ponta: clicar A+ muda o arquivo em disco ────────
    const antesNoDisco = readFileSync(file, 'utf8')
    const antesNoPainel = await painelTexto()

    await clickAt(cdp, sondaBotao.x, sondaBotao.y)

    const depoisNoDisco = await esperarGravacaoConfirmada(
      antesNoDisco, antesNoPainel, 'o arquivo em disco nunca mudou depois do clique em A+',
    )

    // a linha alterada é a esperada: só a declaração de font-size do .hero h1
    const linhasAntes = antesNoDisco.split('\n')
    const linhasDepois = depoisNoDisco.split('\n')
    expect(linhasDepois.length, 'set-value não deveria acrescentar nem remover linha nenhuma').toBe(linhasAntes.length)

    const indicesDiferentes = linhasAntes
      .map((linha, i) => (linha !== linhasDepois[i] ? i : -1))
      .filter(i => i !== -1)
    expect(indicesDiferentes, 'mais de uma linha mudou — a escrita devia ser cirúrgica').toHaveLength(1)
    const linhaAlterada = linhasDepois[indicesDiferentes[0]!]!
    expect(linhaAlterada).toContain('font-size:')

    // ── 4. clamp preservado: o valor continua clamp(...), com as TRÊS ──────
    // unidades do autor — não um px fixo (o bug original, reproduzido em
    // Chrome real antes desta correção) ────────────────────────────────────
    const depoisIndexado = index(depoisNoDisco)
    let reguaHero: { prop: string; value: string }[] = []
    depoisIndexado.fontes[0]!.root.walkRules(r => {
      // regra da RAIZ (desktop, sem @media) — mesma checagem que o servidor
      // usa (convention.ts) pra distinguir da base do responsivo.
      if (r.selector === '.hero h1' && mediaOf(r) === null) {
        reguaHero = r.nodes
          .filter((n): n is Declaration => n.type === 'decl')
          .map(d => ({ prop: d.prop, value: d.value }))
      }
    })
    const fontSizeDepois = reguaHero.find(d => d.prop === 'font-size')?.value
    expect(fontSizeDepois, 'a regra .hero h1 não tem mais font-size declarado').toBeDefined()
    expect(fontSizeDepois).toMatch(/^clamp\(/)
    // as três unidades do autor sobrevivem (rem, vw, rem) — é isto que
    // "escalar em vez de achatar" significa na prática
    expect(fontSizeDepois).toMatch(/^clamp\(-?[\d.]+rem, -?[\d.]+vw, -?[\d.]+rem\)$/)
    // valor concreto observado com viewport fixo em 1280px (computado atual
    // 86.4px, A+ soma 2px => fator 88.4/86.4): reproduzido de propósito pra
    // travar contra qualquer regressão futura do arredondamento.
    expect(fontSizeDepois).toBe('clamp(2.66rem, 7.162vw, 5.525rem)')

    // ── 5. disco limpo: nada de infraestrutura do overlay vazou pro arquivo ─
    expect(depoisNoDisco).not.toContain('data-zk-id')
    expect(depoisNoDisco).not.toContain('__ZK_RULES')
  }, 20_000)

  it('teclado: ArrowUp com elemento selecionado muda o arquivo em disco', async () => {
    // .hero-sub é significativo por CLASSE (não precisa subir a seleção) e
    // tem font-size em clamp() — mesmo tipo de alvo do teste principal, só
    // que chegando pela tecla em vez do clique no botão A+.
    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero-sub'))
    expect(ponto, 'não achei .hero-sub na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('.hero-sub'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção de .hero-sub depois do clique' },
    )

    const antesNoDisco = readFileSync(file, 'utf8')
    const antesNoPainel = await painelTexto()

    await pressKey(cdp, 'ArrowUp')

    const depoisNoDisco = await esperarGravacaoConfirmada(
      antesNoDisco, antesNoPainel, 'o arquivo em disco nunca mudou depois do ArrowUp — a tecla não chegou a gravar nada',
    )

    // é uma escrita cirúrgica de estilo: só a linha de font-size mudou, nada
    // de infraestrutura do overlay vazou pro arquivo
    expect(depoisNoDisco).not.toBe(antesNoDisco)
    expect(depoisNoDisco).not.toContain('data-zk-id')
    expect(depoisNoDisco).not.toContain('__ZK_RULES')
  }, 20_000)

  it('C9 (defeito 1): três ArrowUp seguidos no .hero h1 gravam três valores DISTINTOS e CRESCENTES — o ajuste acumula, não congela', async () => {
    // A prova do defeito relatado por CDP: seis ArrowUp seguidos produziam
    // 88.4px na primeira, depois VOLTAVAM pra 88.352px e CONGELAVAM ali —
    // porque `govAtual`/`__ZK_RULES` nunca eram atualizados depois de um
    // `ok`, e o passo seguinte recalculava sempre a partir do valor
    // declarado do CARREGAMENTO da página. Este teste prova a acumulação em
    // Chrome REAL (não só na simulação de bootstrap.test.ts).
    //
    // O teste anterior (A+ no botão) já mudou o font-size de `.hero h1` —
    // espera o layout assentar (mesma checagem de scrollIntoViewAndSettle,
    // mesmo sem precisar rolar) antes de calcular o ponto de clique, senão a
    // medição do retângulo pode correr antes do reflow terminar.
    await scrollIntoViewAndSettle(cdp, '.hero h1')

    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero h1'))
    expect(ponto, 'não achei .hero h1 na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('.hero h1'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção de .hero h1' },
    )

    /** Lê o font-size ATUAL da regra base `.hero h1` (sem @media) direto do disco. */
    const lerFontSizeDoHeroH1 = (): string => {
      const ctx = index(readFileSync(file, 'utf8'))
      let valor: string | undefined
      ctx.fontes[0]!.root.walkRules(r => {
        if (r.selector === '.hero h1' && mediaOf(r) === null) {
          const decl = r.nodes.find((n): n is Declaration => n.type === 'decl' && n.prop === 'font-size')
          valor = decl?.value
        }
      })
      if (!valor) throw new Error('font-size de .hero h1 não encontrado no disco')
      return valor
    }

    const valores: string[] = []
    for (let i = 0; i < 3; i++) {
      const antes = readFileSync(file, 'utf8')
      const painelAntes = await painelTexto()
      await pressKey(cdp, 'ArrowUp')
      await esperarGravacaoConfirmada(antes, painelAntes, `o arquivo em disco (ou o painel) não mudou no ArrowUp #${i + 1}`)
      valores.push(lerFontSizeDoHeroH1())
    }

    // três valores DISTINTOS — é o que hoje falharia no segundo passo
    // (voltava e congelava, ver diagnóstico acima)
    expect(new Set(valores).size, `valores repetidos: ${valores.join(' | ')}`).toBe(3)

    // e CRESCENTES nos três números do clamp (rem, vw, rem) — "acumula em
    // vez de congela" significa que NENHUM dos três nunca regride
    const numeros = valores.map(v => {
      const m = /^clamp\((-?[\d.]+)rem, (-?[\d.]+)vw, (-?[\d.]+)rem\)$/.exec(v)
      if (!m) throw new Error(`valor não é um clamp reconhecível: ${v}`)
      return [Number(m[1]), Number(m[2]), Number(m[3])] as const
    })
    for (let i = 1; i < numeros.length; i++) {
      expect(numeros[i]![0], `1º número (rem) não cresceu: ${valores.join(' | ')}`).toBeGreaterThan(numeros[i - 1]![0])
      expect(numeros[i]![1], `2º número (vw) não cresceu: ${valores.join(' | ')}`).toBeGreaterThan(numeros[i - 1]![1])
      expect(numeros[i]![2], `3º número (rem) não cresceu: ${valores.join(' | ')}`).toBeGreaterThan(numeros[i - 1]![2])
    }
  }, 20_000)

  it('diálogo de N elementos: clicar num .section-title (a landing tem 4), ArrowUp, escolher "só este" — só ESSE título muda no disco', async () => {
    // .section-title aparece 4x na landing (#problema, #diferencial,
    // #como-funciona, #modos) — exatamente o cenário do defeito relatado:
    // a regra governante (`.section-title`) atinge os 4, então ArrowUp
    // dispara o diálogo de confirmação em vez de gravar direto. Clicamos no
    // SEGUNDO (#diferencial), não no primeiro — é o caso plural que garante
    // que "só este" não afeta sempre o mesmo elemento por acidente de índice.
    await scrollIntoViewAndSettle(cdp, '#diferencial .section-title')

    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('#diferencial .section-title'))
    expect(ponto, 'não achei #diferencial .section-title na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('.section-title'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção de .section-title depois do clique' },
    )

    const antesNoDisco = readFileSync(file, 'utf8')
    const ocorrenciasAntes = (antesNoDisco.match(/class="section-title reveal"/g) ?? []).length
    expect(ocorrenciasAntes, 'a landing precisa ter as 4 .section-title intactas antes do teste').toBe(4)

    await pressKey(cdp, 'ArrowUp')

    // o diálogo de N elementos apareceu — o arquivo NÃO mudou ainda
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('elementos') && !!host.shadowRoot.getElementById('so-este'));
        })()
      `),
      { message: 'o diálogo de N elementos (com o botão "só este") nunca apareceu depois do ArrowUp' },
    )
    expect(readFileSync(file, 'utf8')).toBe(antesNoDisco)   // ainda esperando decisão — nada gravado

    // os OUTROS 3 títulos estão destacados no Shadow DOM enquanto a decisão espera
    const quantidadeDeDestaques = await evaluate<number>(cdp, `
      (() => {
        const host = ${ACHAR_HOST};
        return host.shadowRoot.querySelectorAll('.destaque').length;
      })()
    `)
    expect(quantidadeDeDestaques, 'o diálogo deveria ter destacado os 4 .section-title no Shadow DOM').toBe(4)

    const sondaSoEste = await evaluate<{ x: number; y: number } | null>(cdp, `
      (() => {
        const host = ${ACHAR_HOST};
        const btn = host && host.shadowRoot.getElementById('so-este');
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()
    `)
    expect(sondaSoEste, 'botão "só este" não foi encontrado no shadow root').not.toBeNull()
    if (!sondaSoEste) return

    const antesNoPainel = await painelTexto()
    await clickAt(cdp, sondaSoEste.x, sondaSoEste.y)

    const depoisNoDisco = await esperarGravacaoConfirmada(
      antesNoDisco, antesNoPainel, 'o arquivo em disco nunca mudou depois de escolher "só este"',
    )

    // só UM dos 4 títulos ganhou a classe modificadora — os outros 3
    // continuam byte a byte com a marcação original
    const ocorrenciasDepois = (depoisNoDisco.match(/class="section-title reveal"/g) ?? []).length
    expect(ocorrenciasDepois, 'os outros 3 .section-title precisam continuar EXATAMENTE como estavam').toBe(3)
    expect(depoisNoDisco).toMatch(/class="section-title reveal section-title--zk\d+"/)
    expect((depoisNoDisco.match(/section-title--zk\d+/g) ?? []).length).toBe(2)   // 1 no seletor da regra + 1 no atributo class

    // a regra .section-title ORIGINAL continua intacta — "só este" nunca a reescreve
    expect(depoisNoDisco).toContain('.section-title {')
    expect(depoisNoDisco.slice(depoisNoDisco.indexOf('.section-title {'), depoisNoDisco.indexOf('.section-title {') + 200))
      .toContain('font-size: clamp(1.9rem, 4vw, 3.1rem);')

    // nenhuma infraestrutura do overlay vazou pro arquivo
    expect(depoisNoDisco).not.toContain('data-zk-id')
    expect(depoisNoDisco).not.toContain('__ZK_RULES')
    expect(depoisNoDisco).not.toContain('contenteditable')

    // CSS reparseia limpo — index() já roda postcss.parse por dentro; se o
    // CSS tivesse ficado malformado, esta linha já teria lançado.
    const reindexado = index(depoisNoDisco)
    expect(reindexado.fontes[0]!.root.toString()).toContain('.section-title--zk')
  }, 20_000)

  it('duplo-clique num <p>, digitar e Enter grava o texto novo no arquivo — sem contenteditable no disco', async () => {
    // #problema .eyebrow é significativo por CLASSE (não é uma folha inline
    // dentro de algo maior) e é só texto — exatamente o caso que
    // podeEditarTexto aceita. Fica abaixo da dobra (a landing revela seções
    // com IntersectionObserver): rola até ele estar realmente clicável antes
    // de medir o retângulo, senão o duplo-clique cai fora da página inteira.
    await scrollIntoViewAndSettle(cdp, '#problema .eyebrow')

    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('#problema .eyebrow'))
    expect(ponto, 'não achei #problema .eyebrow na página servida').not.toBeNull()
    if (!ponto) return

    await dblClickAt(cdp, ponto.x, ponto.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const el = document.querySelector('#problema .eyebrow');
          return !!el && el.getAttribute('contenteditable') === 'true';
        })()
      `),
      { message: 'o elemento nunca entrou em modo de edição (contenteditable) depois do duplo-clique' },
    )

    // seleciona TODO o conteúdo do elemento antes de digitar — sem isso o
    // texto novo só se somaria ao antigo, em vez de substituí-lo
    await evaluate(cdp, `
      (() => {
        const el = document.querySelector('#problema .eyebrow');
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      })()
    `)

    const antesNoDisco = readFileSync(file, 'utf8')
    expect(antesNoDisco).not.toContain('TEXTO NOVO DO TESTE DE ACEITAÇÃO')

    await insertText(cdp, 'TEXTO NOVO DO TESTE DE ACEITAÇÃO')
    // Espera o DOM realmente refletir o texto inserido antes do Enter —
    // sem isto, `Input.insertText` (CDP) e o `Enter` seguinte podiam correr
    // de perto demais, e o Enter disparava sobre o innerHTML ainda ANTIGO
    // (flakiness observada e diagnosticada em C9 — ver o mesmo padrão logo
    // abaixo, no teste do .section-title).
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const el = document.querySelector('#problema .eyebrow');
          return !!el && el.textContent.includes('TEXTO NOVO DO TESTE DE ACEITAÇÃO');
        })()
      `),
      { message: 'o texto inserido nunca apareceu no DOM antes do Enter' },
    )
    const antesNoPainel = await painelTexto()
    await pressKey(cdp, 'Enter')

    const depoisNoDisco = await esperarGravacaoConfirmada(
      antesNoDisco, antesNoPainel, 'o arquivo em disco nunca recebeu o texto novo depois do Enter',
    )

    expect(depoisNoDisco).toContain('<div class="eyebrow reveal">TEXTO NOVO DO TESTE DE ACEITAÇÃO</div>')
    // a garantia central desta parte: o contenteditable é só um estado
    // TEMPORÁRIO de edição — nunca pode vazar pro arquivo em disco
    expect(depoisNoDisco).not.toContain('contenteditable')
    expect(depoisNoDisco).not.toContain('data-zk-id')
  }, 20_000)

  it('C9 (defeito 2): duplo-clique num .section-title, editar só o texto de FORA do <em>, Enter — a frase muda no disco E o <em> continua lá', async () => {
    // #como-funciona .section-title: "Da referência ao prompt em
    // <em>quatro passos</em>." — exatamente o caso que a guarda antiga
    // bloqueava (qualquer filho elementar recusava a edição). Fica abaixo
    // da dobra — mesma rolagem que o teste do eyebrow já precisa.
    await scrollIntoViewAndSettle(cdp, '#como-funciona .section-title')

    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('#como-funciona .section-title'))
    expect(ponto, 'não achei #como-funciona .section-title na página servida').not.toBeNull()
    if (!ponto) return

    await dblClickAt(cdp, ponto.x, ponto.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const el = document.querySelector('#como-funciona .section-title');
          return !!el && el.getAttribute('contenteditable') === 'true';
        })()
      `),
      { message: 'o título nunca entrou em modo de edição (contenteditable) depois do duplo-clique — a guarda antiga recusava qualquer filho elementar, inclusive <em>' },
    )

    // caret colado no INÍCIO do elemento (antes de "Da referência..."),
    // sem selecionar nada — insertText aqui PREPENDE, nunca toca no <em>
    // que vem depois na mesma frase.
    await evaluate(cdp, `
      (() => {
        const el = document.querySelector('#como-funciona .section-title');
        const range = document.createRange();
        range.setStart(el.firstChild, 0);
        range.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      })()
    `)

    const antesNoDisco = readFileSync(file, 'utf8')
    expect(antesNoDisco).not.toContain('NOVA FRASE DO TESTE')
    expect(antesNoDisco).toContain('<em>quatro passos</em>')

    await insertText(cdp, 'NOVA FRASE DO TESTE — ')
    // Espera o DOM realmente refletir o texto inserido antes do Enter — sem
    // isto, `Input.insertText` (CDP) e o `Enter` seguinte corriam de perto
    // demais, e o Enter podia disparar sobre o innerHTML ainda ANTIGO (o
    // confirmado saía sem a frase nova, e o waitFor seguinte nunca via a
    // frase no disco).
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const el = document.querySelector('#como-funciona .section-title');
          return !!el && el.textContent.includes('NOVA FRASE DO TESTE');
        })()
      `),
      { message: 'o texto inserido nunca apareceu no DOM antes do Enter' },
    )
    const antesNoPainel = await painelTexto()
    await pressKey(cdp, 'Enter')

    const depoisNoDisco = await esperarGravacaoConfirmada(
      antesNoDisco, antesNoPainel, 'o arquivo em disco nunca recebeu a frase nova depois do Enter',
    )

    // a frase mudou...
    expect(depoisNoDisco).toContain('NOVA FRASE DO TESTE — Da referência ao prompt em')
    // ...E o <em> continua EXATAMENTE como estava — a estrutura sobreviveu
    expect(depoisNoDisco).toContain('<em>quatro passos</em>')
    // contenteditable é só estado temporário — nunca vaza pro arquivo
    expect(depoisNoDisco).not.toContain('contenteditable')
    expect(depoisNoDisco).not.toContain('data-zk-id')

    // CSS/HTML continuam reparseáveis — index() já roda postcss.parse por
    // dentro; se algo tivesse ficado malformado, esta linha já teria lançado.
    index(depoisNoDisco)
  }, 20_000)

  it('M2 — grupo de Cor: clicar na amostra --lava grava var(--lava) no disco, NUNCA o hex', async () => {
    // #diferencial .section-title: título de texto, plural (a landing tem 4
    // .section-title) — mas aqui não importa a regra ORIGINAL de font-size,
    // só o grupo de Cor, que é ortogonal a ela.
    await scrollIntoViewAndSettle(cdp, '#diferencial .section-title')

    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('#diferencial .section-title'))
    expect(ponto, 'não achei #diferencial .section-title na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('.section-title'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção de .section-title' },
    )

    // o grupo Cor começa FECHADO (ergonomia: só Tipografia/Espaçamento abrem
    // sozinhos, conforme o tipo do elemento) — clica no <summary> pra abrir
    const pontoSummaryCor = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DO_SUMMARY('Cor'))
    expect(pontoSummaryCor, 'não achei o <summary> do grupo Cor no shadow root').not.toBeNull()
    if (!pontoSummaryCor) return
    await clickAt(cdp, pontoSummaryCor.x, pontoSummaryCor.y)

    await waitFor(
      () => evaluate<boolean>(cdp, `!!(${RETANGULO_NO_SHADOW('[data-var="--lava"]')})`),
      { message: 'a amostra --lava nunca apareceu depois de abrir o grupo Cor' },
    )

    const pontoAmostraLava = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('[data-var="--lava"]'))
    expect(pontoAmostraLava, 'não achei a amostra data-var="--lava" no shadow root').not.toBeNull()
    if (!pontoAmostraLava) return

    const antesNoDisco = readFileSync(file, 'utf8')
    const antesNoPainel = await painelTexto()

    await clickAt(cdp, pontoAmostraLava.x, pontoAmostraLava.y)

    const depoisNoDisco = await esperarGravacaoConfirmada(
      antesNoDisco, antesNoPainel, 'o arquivo em disco nunca mudou depois de clicar na amostra --lava',
    )

    // a garantia central do grupo de Cor: o arquivo grava var(--lava), o
    // hex resolvido (#F56F10) NUNCA aparece como valor de "color" — é
    // exatamente o erro que este produto existe para evitar (o editor
    // converte tudo para hsl()/hex e apaga o design system do cliente).
    expect(depoisNoDisco).toMatch(/color:\s*var\(--lava\)/)
    expect(depoisNoDisco).not.toMatch(/color:\s*#F56F10/i)

    // disco continua limpo — nada de infraestrutura do overlay vazou
    expect(depoisNoDisco).not.toContain('data-zk-id')
    expect(depoisNoDisco).not.toContain('__ZK_RULES')

    // CSS reparseia limpo
    index(depoisNoDisco)
  }, 20_000)

  describe('barra lateral fixa (M2 — redesenho) em Chrome real', () => {
    it('ocupa a ALTURA DA JANELA e fica ancorada à direita (medido, não declarado)', async () => {
      const medida = await evaluate<{ position: string; altura: number; direita: number; janela: number; larguraJanela: number } | null>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const el = host && host.shadowRoot.querySelector('.painel');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {
            position: getComputedStyle(el).position,
            altura: r.height,
            direita: r.right,
            janela: window.innerHeight,
            larguraJanela: window.innerWidth,
          };
        })()
      `)
      expect(medida, 'não achei o .painel no shadow root').not.toBeNull()
      if (!medida) return

      expect(medida.position).toBe('fixed')
      // altura EXATA da janela — não "quase", não uma fração de vh.
      expect(medida.altura).toBe(medida.janela)
      // encostada na borda direita (o `right` do retângulo é a largura da janela)
      expect(medida.direita).toBeCloseTo(medida.larguraJanela, 0)
    })

    /**
     * A garantia que justifica SOBREPOR em vez de empurrar: com e sem a barra
     * montada, a página mede exatamente igual. Se a barra empurrasse (barra em
     * fluxo, ou margem/padding no <body>), a largura efetiva do viewport
     * mudaria e a @media que dispara passaria a ser a errada — o usuário
     * editaria o layout de tablet achando estar no desktop.
     *
     * O host é REMOVIDO e depois RECOLOCADO: os listeners do overlay moram em
     * `document` (não no host), e o shadow root viaja junto com o nó, então a
     * ferramenta continua funcionando para os testes seguintes desta mesma aba.
     */
    it('NÃO empurra a página: largura do <body> e posição de um elemento de referência idênticas com e sem a barra', async () => {
      await pressKey(cdp, 'Escape')

      const medir = (): Promise<{ body: number; docEl: number; refLeft: number; refWidth: number }> =>
        evaluate(cdp, `
          (() => {
            const r = document.querySelector('.hero-sub').getBoundingClientRect();
            return {
              body: document.body.getBoundingClientRect().width,
              docEl: document.documentElement.clientWidth,
              refLeft: r.left,
              refWidth: r.width,
            };
          })()
        `)

      const comBarra = await medir()

      const removeu = await evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          if (!host) return false;
          window.__zkHostGuardado = host;
          host.remove();
          return true;
        })()
      `)
      expect(removeu, 'não achei o host do overlay pra remover').toBe(true)

      const semBarra = await medir()

      await evaluate(cdp, `document.body.append(window.__zkHostGuardado); delete window.__zkHostGuardado;`)

      expect(semBarra).toEqual(comBarra)

      // A comparação acima pega a barra que ocupa espaço NO FLUXO; esta linha
      // pega o outro jeito de empurrar, que ela sozinha NÃO pegaria: mexer no
      // <body> (margem/padding/largura). O box do body tem que preencher a
      // largura inteira do viewport — se a ferramenta abrisse espaço pra si
      // encolhendo a página, a @media que dispara passaria a ser a de uma
      // janela menor do que a real. Falsificação medida: com
      // `document.body.style.marginRight = '360px'` no bootstrap, esta
      // asserção falha (920 ≠ 1280) enquanto o `toEqual` acima continua
      // passando — foi ela que fechou esse buraco.
      expect(comBarra.body).toBe(comBarra.docEl)
      // e a barra de fato ocupava um pedaço da janela (senão o teste acima
      // seria verdadeiro por vacuidade — nada sobrepondo, nada a provar)
      const larguraDaBarra = await evaluate<number>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          return host.shadowRoot.querySelector('.painel').getBoundingClientRect().width;
        })()
      `)
      expect(larguraDaBarra).toBeGreaterThan(300)
    })

    it('rola por dentro: com todos os grupos abertos a barra não passa da janela e o cabeçalho continua visível', async () => {
      await scrollIntoViewAndSettle(cdp, '#problema .eyebrow')
      const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('#problema .eyebrow'))
      expect(ponto, 'não achei #problema .eyebrow na página servida').not.toBeNull()
      if (!ponto) return

      await clickAt(cdp, ponto.x, ponto.y)
      await waitFor(
        () => evaluate<boolean>(cdp, `
          (() => {
            const host = ${ACHAR_HOST};
            const sel = host && host.shadowRoot.querySelector('.zk-breadcrumb-sel');
            return !!sel && sel.textContent.includes('.eyebrow');
          })()
        `),
        { message: 'o cabeçalho da barra nunca mostrou a seleção de .eyebrow' },
      )

      // abre TODOS os grupos — o conteúdo passa da altura da janela de longe.
      // O estado de cada `<details>` é LEMBRADO pela sessão (panel/index.ts),
      // então guardamos o estado anterior e devolvemos no fim: este teste não
      // pode mudar a barra com que os testes seguintes desta mesma aba
      // trabalham.
      const abertosAntes = await evaluate<boolean[]>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const ds = [...host.shadowRoot.querySelectorAll('details')];
          const antes = ds.map(d => d.open);
          for (const d of ds) d.open = true;
          return antes;
        })()
      `)

      const antes = await evaluate<{ alturaPainel: number; janela: number; corpoRola: boolean } | null>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host.shadowRoot.querySelector('.painel');
          const corpo = host.shadowRoot.querySelector('.zk-conteudo');
          return {
            alturaPainel: painel.getBoundingClientRect().height,
            janela: window.innerHeight,
            corpoRola: corpo.scrollHeight > corpo.clientHeight,
          };
        })()
      `)
      expect(antes).not.toBeNull()
      if (!antes) return

      // a barra NUNCA ultrapassa a janela — quem transborda é o corpo interno
      expect(antes.alturaPainel).toBe(antes.janela)
      expect(antes.corpoRola, 'com todos os grupos abertos o corpo deveria transbordar — senão este teste não prova rolagem nenhuma').toBe(true)

      // rola o CORPO até o fim
      const depois = await evaluate<{ scrollTop: number; cabecalhoTopo: number; cabecalhoVisivel: boolean; seletor: string } | null>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const corpo = host.shadowRoot.querySelector('.zk-conteudo');
          corpo.scrollTop = corpo.scrollHeight;
          const cab = host.shadowRoot.querySelector('.zk-cabecalho');
          const r = cab.getBoundingClientRect();
          return {
            scrollTop: corpo.scrollTop,
            cabecalhoTopo: r.top,
            cabecalhoVisivel: r.top >= 0 && r.bottom <= window.innerHeight && r.height > 0,
            seletor: host.shadowRoot.querySelector('.zk-breadcrumb-sel').textContent,
          };
        })()
      `)
      expect(depois).not.toBeNull()
      if (!depois) return

      expect(depois.scrollTop, 'o corpo não rolou — a rolagem interna não está ligada').toBeGreaterThan(0)
      // rolou o corpo, o cabeçalho ficou parado no topo da barra E a seleção continua
      expect(depois.cabecalhoTopo).toBe(0)
      expect(depois.cabecalhoVisivel).toBe(true)
      expect(depois.seletor).toContain('.eyebrow')

      await evaluate(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const antes = ${JSON.stringify(abertosAntes)};
          const ds = [...host.shadowRoot.querySelectorAll('details')];
          ds.forEach((d, i) => { d.open = antes[i] ?? false; });
        })()
      `)
      await pressKey(cdp, 'Escape')
    }, 20_000)

    it('recolher e reabrir: a barra vira uma aba estreita e a seleção sobrevive', async () => {
      await scrollIntoViewAndSettle(cdp, '#problema .eyebrow')
      const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('#problema .eyebrow'))
      expect(ponto, 'não achei #problema .eyebrow na página servida').not.toBeNull()
      if (!ponto) return
      await clickAt(cdp, ponto.x, ponto.y)
      await waitFor(
        () => evaluate<boolean>(cdp, `
          (() => {
            const host = ${ACHAR_HOST};
            const sel = host && host.shadowRoot.querySelector('.zk-breadcrumb-sel');
            return !!sel && sel.textContent.includes('.eyebrow');
          })()
        `),
        { message: 'o cabeçalho da barra nunca mostrou a seleção de .eyebrow' },
      )

      const larguraAberta = await evaluate<number>(cdp, `
        (() => { const h = ${ACHAR_HOST}; return h.shadowRoot.querySelector('.painel').getBoundingClientRect().width; })()
      `)

      const pontoRecolher = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('#zk-recolher'))
      expect(pontoRecolher, 'não achei o botão de recolher no shadow root').not.toBeNull()
      if (!pontoRecolher) return
      await clickAt(cdp, pontoRecolher.x, pontoRecolher.y)

      const larguraRecolhida = await waitFor(
        async () => {
          const l = await evaluate<number>(cdp, `
            (() => { const h = ${ACHAR_HOST}; return h.shadowRoot.querySelector('.painel').getBoundingClientRect().width; })()
          `)
          return l < larguraAberta ? l : null
        },
        { message: 'a barra nunca encolheu depois de clicar em recolher' },
      )
      expect(larguraRecolhida).toBeLessThan(60)

      const pontoReabrir = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('#zk-recolher'))
      expect(pontoReabrir, 'o botão de recolher sumiu quando a barra recolheu — não haveria como reabrir').not.toBeNull()
      if (!pontoReabrir) return
      await clickAt(cdp, pontoReabrir.x, pontoReabrir.y)

      await waitFor(
        async () => {
          const l = await evaluate<number>(cdp, `
            (() => { const h = ${ACHAR_HOST}; return h.shadowRoot.querySelector('.painel').getBoundingClientRect().width; })()
          `)
          return Math.abs(l - larguraAberta) < 0.5 ? true : null
        },
        { message: 'a barra nunca voltou à largura original depois de reabrir' },
      )

      // a seleção sobreviveu ao ciclo inteiro
      const seletor = await evaluate<string>(cdp, `
        (() => { const h = ${ACHAR_HOST}; return h.shadowRoot.querySelector('.zk-breadcrumb-sel').textContent; })()
      `)
      expect(seletor).toContain('.eyebrow')

      await pressKey(cdp, 'Escape')
    }, 20_000)

  })

  it('breadcrumb (M2): selecionar o <em> dentro de um título via "filho" e voltar via "pai" seleciona o título — o painel mostra a regra CSS dele', async () => {
    // .hero h1 tem um <em> sem classe própria ("...IA <em>entende de
    // verdade</em>.") — clicar diretamente nesse <em> na página sobe pro h1
    // (mesmo comportamento provado no primeiro teste desta suíte: <em> sem
    // classe não é "significativo" por si só). O jeito real de selecionar o
    // <em> COMO ALVO é descer até ele pelo breadcrumb — exatamente o caminho
    // que este teste percorre: clica no h1 (seleção normal), desce pro <em>
    // via "filho", confirma que a seleção agora É o <em>, sobe de volta via
    // "pai", confirma que voltou pro h1 — e que o painel mostra a regra CSS
    // dele (".hero h1"), não mais nenhum vestígio do <em>.
    await scrollIntoViewAndSettle(cdp, '.hero h1')
    const pontoTitulo = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero h1'))
    expect(pontoTitulo, 'não achei .hero h1 na página servida').not.toBeNull()
    if (!pontoTitulo) return

    await clickAt(cdp, pontoTitulo.x, pontoTitulo.y)
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const painel = host && host.shadowRoot.querySelector('.painel');
          return !!(painel && painel.textContent.includes('.hero h1'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção de .hero h1 depois do clique' },
    )

    // botão "filho" precisa estar HABILITADO — .hero h1 tem o <em> carimbado
    // como descendente (stamp.ts carimba `body *`, mesmo sem classe própria).
    const filhoHabilitado = await evaluate<boolean>(cdp, `
      (() => { const host = ${ACHAR_HOST}; const b = host.shadowRoot.getElementById('zk-nav-filho'); return !!b && !b.disabled; })()
    `)
    expect(filhoHabilitado, 'o botão "filho" deveria estar habilitado — .hero h1 tem um <em> carimbado dentro').toBe(true)

    const pontoFilho = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('#zk-nav-filho'))
    expect(pontoFilho, 'não achei o botão "filho" no shadow root').not.toBeNull()
    if (!pontoFilho) return
    await clickAt(cdp, pontoFilho.x, pontoFilho.y)

    // a seleção agora é o próprio <em> — o breadcrumb mostra "em" (sem id/classe própria, cai no nome da tag)
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const sel = host.shadowRoot.querySelector('.zk-breadcrumb-sel');
          return !!sel && sel.textContent === 'em';
        })()
      `),
      { message: 'a seleção nunca desceu pro <em> depois de clicar em "filho"' },
    )

    // botão "pai" precisa estar habilitado agora (o <em> tem o h1 como ancestral carimbado)
    const paiHabilitado = await evaluate<boolean>(cdp, `
      (() => { const host = ${ACHAR_HOST}; const b = host.shadowRoot.getElementById('zk-nav-pai'); return !!b && !b.disabled; })()
    `)
    expect(paiHabilitado, 'o botão "pai" deveria estar habilitado a partir do <em>').toBe(true)

    const pontoPai = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('#zk-nav-pai'))
    expect(pontoPai, 'não achei o botão "pai" no shadow root').not.toBeNull()
    if (!pontoPai) return
    await clickAt(cdp, pontoPai.x, pontoPai.y)

    // a seleção voltou a ser o elemento PAI (h1) — E o painel mostra a regra CSS dele
    const painelFinal = await painelTexto()
    expect(painelFinal, 'depois de "pai", o painel deveria mostrar a regra CSS do <h1>, não mais do <em>').toContain('.hero h1')

    const breadcrumbFinal = await evaluate<string | null>(cdp, `
      (() => {
        const host = ${ACHAR_HOST};
        return host.shadowRoot.querySelector('.zk-breadcrumb-sel')?.textContent ?? null;
      })()
    `)
    expect(breadcrumbFinal, 'o breadcrumb deveria mostrar o seletor do <h1> depois de voltar via "pai"').not.toBe('em')

    // Limpa a seleção — a barra ganhou breadcrumb/sliders (M2) e fica mais
    // alta/larga que o painel mínimo do M1; deixá-la aberta arriscaria cobrir
    // elementos que os testes SEGUINTES (handoff pra IA, mais abaixo nesta
    // mesma página/aba compartilhada) precisam clicar depois de rolar a
    // página. `Escape` volta o painel ao canto padrão fixo do CSS (ver
    // limparPosicaoPainel em layout.ts), do mesmo jeito que um usuário real
    // fecharia a seleção.
    await pressKey(cdp, 'Escape')
  }, 20_000)

  /**
   * Ajustes pedidos pelo dono depois de testar: cantos pouco arredondados a
   * partir de UM token, e Inter na barra sem baixar fonte nenhuma.
   * test/client/estilo-barra.test.ts lê o TEXTO do CSS entregue; só aqui,
   * com pintura de verdade, dá pra ler o VALOR COMPUTADO — e provar que a
   * família da barra não escorre pra página do cliente.
   *
   * O discriminador do vazamento: a landing do fixture declara `'Inter',
   * sans-serif` (a fonte dela, com <link> dela), e a barra declara
   * `Inter, ui-sans-serif, system-ui, …`. As duas strings computadas são
   * DIFERENTES — se a nossa vazasse, `ui-sans-serif` apareceria no
   * computado de um elemento da página. Não aparece.
   */
  it('barra em Inter e cantos pequenos do token, sem vazar a família nem a folha pra página', async () => {
    const m = await evaluate<{
      barra: string; pagina: string; raioBotao: string; raioCampo: string; folhasNossasNaPagina: number
    }>(cdp, `
      (() => {
        const host = ${ACHAR_HOST};
        const raiz = host.shadowRoot;
        return {
          barra: getComputedStyle(raiz.querySelector('.painel')).fontFamily,
          pagina: getComputedStyle(document.body).fontFamily,
          raioBotao: getComputedStyle(raiz.getElementById('zk-ver-alteracoes')).borderRadius,
          raioCampo: getComputedStyle(raiz.querySelector('.zk-estado')).borderTopWidth,
          folhasNossasNaPagina: [...document.querySelectorAll('style')]
            .filter(s => (s.textContent || '').includes('--zk-raio')).length,
        };
      })()
    `)

    // a barra usa a NOSSA pilha, começando em Inter
    expect(m.barra.startsWith('Inter')).toBe(true)
    expect(m.barra).toContain('ui-sans-serif')

    // a página continua com a família DELA — nada de ui-sans-serif nela
    expect(m.pagina).not.toContain('ui-sans-serif')

    // e nenhuma folha nossa foi parar na árvore de luz
    expect(m.folhasNossasNaPagina).toBe(0)

    // cantos: o botão da faixa arredonda pelo token (pouco, não zero)
    expect(m.raioBotao).toBe('4px')
  }, 20_000)

  describe('handoff pra IA (M2/parte 4) — em Chrome real', () => {
    /** Abre (se preciso) o grupo "Pedir pra IA" da barra e devolve o ponto central do botão. */
    /** `<details>` FECHADO ainda tem os filhos no DOM (só não os pinta) — por isso a checagem de "já aberto" olha `details.open`, nunca só a presença do elemento. */
    const grupoIAAberto = (): Promise<boolean> =>
      evaluate<boolean>(cdp, `
        (() => {
          const h = ${ACHAR_HOST};
          const ta = h.shadowRoot.querySelector('.zk-ia-tx');
          return !!(ta && ta.closest('details')?.open);
        })()
      `)

    const abrirGrupoIAEAcharBotao = async (): Promise<{ x: number; y: number }> => {
      if (!(await grupoIAAberto())) {
        const pontoSummary = await pontoClicavelNoShadow('.zk-grupo:has(.zk-ia) summary')
        await clickAt(cdp, pontoSummary.x, pontoSummary.y)
        await waitFor(grupoIAAberto, { message: 'o grupo "Pedir pra IA" nunca abriu depois de clicar no <summary>' })
      }
      return pontoClicavelNoShadow('.zk-ia > button')
    }

    /** Escreve `pedido` no textarea do grupo "Pedir pra IA" via JS direto (equivalente a digitar, sem precisar simular tecla a tecla um <textarea> comum). */
    const escreverPedido = (pedido: string): Promise<void> =>
      evaluate(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const ta = host.shadowRoot.querySelector('.zk-ia-tx');
          ta.value = ${JSON.stringify(pedido)};
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        })()
      `)

    /** document.evaluate real (Chrome) resolvendo o XPath posicional de volta pro elemento — happy-dom não implementa document.evaluate, por isso esta prova só existe aqui. */
    const resolverXPath = (xpath: string): Promise<string | null> =>
      evaluate(cdp, `
        (() => {
          const r = document.evaluate(${JSON.stringify(xpath)}, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
          const el = r.singleNodeValue;
          return el ? (el.getAttribute('data-zk-id') ?? '') : null;
        })()
      `)

    /** Faz o fluxo completo (clicar no elemento, escrever o pedido, clicar em "Pedir pra IA") e devolve o JSON gravado + a linha de confirmação mostrada no painel. */
    const pedirHandoffPara = async (seletorDoAlvo: string, pedido: string): Promise<{ json: Record<string, unknown>; linhaNoPainel: string; arquivo: string }> => {
      // Limpa qualquer seleção/estado deixado por um teste anterior ANTES de
      // rolar: a barra (M2) cresceu (breadcrumb + sliders) e, com uma seleção
      // anterior ainda aberta num canto, pode cobrir uma área grande da
      // viewport — inclusive o card que este teste está prestes a rolar até
      // o centro da tela. `Escape` sem seleção não faz nada (aoTeclado only
      // age com `alvo` presente), então é seguro chamar sempre, mesmo no
      // primeiro teste deste describe. Isso não muda NENHUMA asserção deste
      // teste — só garante que `scrollIntoViewAndSettle` consegue medir o
      // card sem a barra de uma seleção anterior no caminho.
      await pressKey(cdp, 'Escape')
      await scrollIntoViewAndSettle(cdp, seletorDoAlvo)
      const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE(seletorDoAlvo))
      expect(ponto, `não achei ${seletorDoAlvo} na página servida`).not.toBeNull()
      if (!ponto) throw new Error('inalcançável')

      await clickAt(cdp, ponto.x, ponto.y)
      await waitFor(
        () => evaluate<boolean>(cdp, `!!(${RETANGULO_DO_SUMMARY('Pedir pra IA')})`),
        { message: `a barra nunca mostrou o grupo "Pedir pra IA" depois de selecionar ${seletorDoAlvo}` },
      )

      const botao = await abrirGrupoIAEAcharBotao()
      await escreverPedido(pedido)

      // Identifica o JSON novo por DIFERENÇA no diretório de pedidos (nunca
      // por regex no texto do painel — a confirmação e o link markdown
      // repetem o caminho, e um regex ganancioso capturaria do primeiro ao
      // ÚLTIMO ".json" da tela, atravessando o texto do meio).
      const pastaPedidos = join(dir, '.zark-pincel', 'pedidos')
      const antes = new Set(existsSync(pastaPedidos) ? readdirSync(pastaPedidos) : [])

      await clickAt(cdp, botao.x, botao.y)

      const nomeNovo = await waitFor(
        () => {
          if (!existsSync(pastaPedidos)) return null
          const novos = readdirSync(pastaPedidos).filter(f => !antes.has(f))
          return novos[0] ?? null
        },
        { message: `nenhum JSON novo apareceu em ${pastaPedidos} depois de clicar em "Pedir pra IA" (pedido: ${pedido})` },
      )
      const arquivo = `.zark-pincel/pedidos/${nomeNovo}`

      const linhaNoPainel = await waitFor(
        async () => {
          const atual = await painelTexto()
          return atual.includes(arquivo) ? atual : null
        },
        { message: `o painel nunca mostrou a confirmação com o caminho ${arquivo}` },
      )

      const json = JSON.parse(readFileSync(join(dir, arquivo), 'utf8'))
      return { json, linhaNoPainel, arquivo }
    }

    it('selecionar um card, escrever um pedido, clicar em "Pedir pra IA": o JSON no disco tem a linha do arquivo e o XPath, e pendentes.md ganhou a entrada', async () => {
      const { json, arquivo } = await pedirHandoffPara('#diferencial .cards .card:nth-child(2)', 'põe um selo de novo no canto B')

      expect(json.pedido).toBe('põe um selo de novo no canto B')
      expect(typeof json.linhaNoArquivo).toBe('number')
      expect(json.linhaNoArquivo).toBeGreaterThan(0)
      expect(typeof json.xpath).toBe('string')
      expect(json.xpath as string).toMatch(/div\[\d+\]$/)

      // document.evaluate REAL (não a simulação de happy-dom) resolve o
      // XPath gravado de volta pro MESMO elemento (mesmo data-zk-id).
      const zkIdResolvido = await resolverXPath(json.xpath as string)
      expect(zkIdResolvido).toBe(String(json.zkId))

      const pendentes = readFileSync(join(dir, '.zark-pincel', 'pendentes.md'), 'utf8')
      expect(pendentes).toContain('põe um selo de novo no canto B')
      expect(pendentes).toContain(arquivo)
    }, 20_000)

    it('plural: pedir em DOIS cards diferentes (B e D) gera dois JSONs com XPaths DISTINTOS, cada um resolvendo — via document.evaluate real — pro card certo', async () => {
      const b = await pedirHandoffPara('#diferencial .cards .card:nth-child(2)', 'pedido no card B')
      const d = await pedirHandoffPara('#diferencial .cards .card:nth-child(4)', 'pedido no card D')

      expect(b.json.xpath).not.toBe(d.json.xpath)
      expect(b.arquivo).not.toBe(d.arquivo)

      const zkIdB = await resolverXPath(b.json.xpath as string)
      const zkIdD = await resolverXPath(d.json.xpath as string)
      expect(zkIdB).toBe(String(b.json.zkId))
      expect(zkIdD).toBe(String(d.json.zkId))
      expect(zkIdB).not.toBe(zkIdD)

      // a fila acumulou os DOIS pedidos — nenhum sobrescreveu o outro
      const arquivosGravados = readdirSync(join(dir, '.zark-pincel', 'pedidos'))
      expect(arquivosGravados.length).toBeGreaterThanOrEqual(2)
      const pendentes = readFileSync(join(dir, '.zark-pincel', 'pendentes.md'), 'utf8')
      expect(pendentes).toContain('pedido no card B')
      expect(pendentes).toContain('pedido no card D')
    }, 20_000)

    /**
     * O defeito original (ver handoff-fonte-report.md): editar o estilo de
     * um elemento faz `overlay.ts` aplicar um PREVIEW via
     * `style.setProperty` diretamente no elemento (feedback visual — nunca
     * escrito no arquivo). Este teste edita o estilo de `.hero-sub` de
     * verdade (ArrowUp, gravação confirmada em disco E o preview aplicado no
     * DOM), e SÓ DEPOIS pede o handoff pro MESMO elemento — provando, em
     * Chrome real, que o JSON gravado não carrega nem o `data-zk-id` do
     * carimbo nem o `style="…"` do preview que está, nesse momento, de fato
     * no DOM da página.
     */
    it('elemento com estilo editado (preview ativo no DOM): o JSON do handoff não tem data-zk-id nem o style do preview', async () => {
      // testes anteriores (cards, plural) rolaram a página pra baixo — sem
      // rolar de volta, .hero-sub pode estar fora do viewport e o clique
      // (ou a leitura do retângulo) mira em coordenada errada/negativa.
      await scrollIntoViewAndSettle(cdp, '.hero-sub')
      const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero-sub'))
      expect(ponto, 'não achei .hero-sub na página servida').not.toBeNull()
      if (!ponto) return

      await clickAt(cdp, ponto.x, ponto.y)
      await waitFor(
        () => evaluate<boolean>(cdp, `
          (() => {
            const host = ${ACHAR_HOST};
            const painel = host && host.shadowRoot.querySelector('.painel');
            return !!(painel && painel.textContent.includes('.hero-sub'));
          })()
        `),
        { message: 'o painel nunca mostrou a seleção de .hero-sub' },
      )

      const antesNoDisco = readFileSync(file, 'utf8')
      const antesNoPainel = await painelTexto()
      await pressKey(cdp, 'ArrowUp')
      await esperarGravacaoConfirmada(
        antesNoDisco, antesNoPainel, 'o ArrowUp em .hero-sub nunca gravou nada — sem preview aplicado, o teste não prova o defeito',
      )

      // confirma a PRÉ-condição: o preview de fato está no DOM agora —
      // senão o teste provaria uma ausência trivial (nunca existiu preview
      // nenhum pra vazar).
      const previewNoDom = await evaluate<string>(cdp, `
        (() => { const el = document.querySelector('.hero-sub'); return el.getAttribute('style') || ''; })()
      `)
      expect(previewNoDom, '.hero-sub deveria ter um style inline de preview depois do ArrowUp').toContain('font-size')

      const { json, arquivo } = await pedirHandoffPara('.hero-sub', 'revisa o tamanho do subtítulo')
      const bruto = readFileSync(join(dir, arquivo), 'utf8')

      expect(bruto).not.toContain('data-zk-id')
      expect(bruto).not.toContain(previewNoDom)
      expect(json.htmlNoFonte as string).not.toContain('style=')
      expect(json.htmlNoFonte as string).not.toContain('data-zk-id')
    }, 20_000)

    /**
     * O ajuste pedido pelo dono: antes o fluxo só copiava uma linha de
     * referência ao JSON; agora o PROMPT COMPLETO aparece na tela, com botão
     * de copiar. Este teste confere, em Chrome real, que o prompt está
     * visível, que a linha citada nele é a MESMA linha do arquivo em disco
     * (não um número inventado), e que o carimbo não vai junto.
     */
    it('o PROMPT aparece na tela com a linha correta do arquivo, botão de copiar, e sem o carimbo', async () => {
      const { json } = await pedirHandoffPara('#diferencial .cards .card:nth-child(3)', 'aumenta o respiro do card C')

      const visto = await evaluate<{ prompt: string | null; temBotao: boolean; referencia: string | null }>(cdp, `
        (() => {
          const raiz = ${ACHAR_HOST}.shadowRoot;
          const campo = raiz.getElementById('zk-prompt');
          const ref = raiz.querySelector('.zk-ia-ln');
          return {
            prompt: campo ? campo.value : null,
            temBotao: !!raiz.getElementById('zk-copiar-prompt'),
            referencia: ref ? ref.textContent : null,
          };
        })()
      `)

      expect(visto.prompt, 'o campo do prompt deveria estar na tela').not.toBeNull()
      const prompt = visto.prompt as string

      expect(prompt).toContain('aumenta o respiro do card C')
      expect(prompt).toContain(`linha: ${json.linhaNoArquivo as number}`)
      expect(prompt).toContain('index.html')
      expect(prompt).toContain(json.xpath as string)
      expect(prompt).not.toContain('data-zk-id')

      // a linha citada no prompt é a linha REAL do arquivo em disco — lida
      // do arquivo aqui, não repetida do que o produto disse.
      const linhasDoArquivo = readFileSync(file, 'utf8').split('\n')
      const linhaCitada = linhasDoArquivo[(json.linhaNoArquivo as number) - 1] ?? ''
      expect(linhaCitada, `linha ${json.linhaNoArquivo} do arquivo`).toContain('card')

      // botão de copiar presente, e a referência curta continua como 2ª opção
      expect(visto.temBotao).toBe(true)
      expect(visto.referencia).toContain('.zark-pincel/pedidos/')
    }, 20_000)
  })

  describe('desfazer em Chrome real', () => {
    it('editar, Ctrl+Z, e o arquivo em disco volta ao conteúdo INTEGRAL anterior', async () => {
      const antesDeTudo = readFileSync(file, 'utf8')

      // o teste anterior desta suíte (handoff pra IA) deixa a página rolada
      // para uma seção abaixo — reassenta em .hero h1 antes de medir o
      // retângulo, senão o clique cai fora do viewport (mesmo padrão de
      // scrollIntoViewAndSettle usado nos outros testes deste arquivo).
      await scrollIntoViewAndSettle(cdp, '.hero h1')

      const alvo = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero h1'))
      if (!alvo) throw new Error('.hero h1 não foi encontrado na página')
      await clickAt(cdp, alvo.x, alvo.y)
      await waitFor(async () => (await painelTexto()).includes('h1') ? true : null,
        { message: 'o painel não mostrou a seleção do .hero h1' })

      const painelAntes = await painelTexto()
      await pressKey(cdp, 'ArrowUp')
      const depoisDaEdicao = await esperarGravacaoConfirmada(
        antesDeTudo, painelAntes, 'o ArrowUp não gravou nada no disco',
      )
      expect(depoisDaEdicao).not.toBe(antesDeTudo)

      // SEGUNDA edição, pra que o segundo Ctrl+Z tenha o que desfazer.
      const painelDepoisDaPrimeira = await painelTexto()
      await pressKey(cdp, 'ArrowUp')
      const depoisDaSegunda = await esperarGravacaoConfirmada(
        depoisDaEdicao, painelDepoisDaPrimeira, 'o segundo ArrowUp não gravou nada no disco',
      )
      expect(depoisDaSegunda).not.toBe(depoisDaEdicao)

      // Marca o documento ATUAL: quando esta marca some e `__ZK_RULES` volta,
      // a página recarregou de verdade e o overlay remontou — sem isso, a
      // checagem de `__ZK_RULES` poderia passar no documento VELHO, ainda
      // antes do reload começar, e o segundo Ctrl+Z sairia pela conexão antiga
      // (justamente o que este teste existe pra não deixar acontecer).
      await evaluate(cdp, `window.__zkAntesDoReload = true`)
      await pressKey(cdp, 'z', { ctrl: true })

      // A resposta `undo-ok` recarrega a página; o disco volta antes disso.
      await waitFor(
        async () => (readFileSync(file, 'utf8') === depoisDaEdicao ? true : null),
        { message: 'o Ctrl+Z não devolveu o arquivo ao conteúdo anterior' },
      )

      // SEGUNDO Ctrl+Z — e este é o ponto: o `undo-ok` anterior recarregou a
      // página, então esta tecla chega por uma conexão WebSocket NOVA. A pilha
      // vive no closure de serve(), não por conexão; sem este passo, um refator
      // que a movesse pra dentro de `wss.on('connection')` passaria em toda a
      // suíte e quebraria o produto no segundo Ctrl+Z.
      await waitFor(
        () => evaluate<boolean>(cdp, `
          typeof window.__zkAntesDoReload === 'undefined' && typeof window.__ZK_RULES !== 'undefined'
        `),
        { message: 'a página não recarregou (ou o overlay não remontou) depois do primeiro Ctrl+Z' },
      )
      await esperarSocketAberto()
      await pressKey(cdp, 'z', { ctrl: true })

      const voltou = await waitFor(
        async () => (readFileSync(file, 'utf8') === antesDeTudo ? true : null),
        { message: 'o segundo Ctrl+Z (por uma conexão nova) não desfez a primeira edição' },
      )
      expect(voltou).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe(antesDeTudo)
    }, 60_000)

    it('Ctrl+Z com o cursor DENTRO de um texto em edição não desfaz a gravação anterior', async () => {
      // espera o overlay remontar depois do reload do teste anterior
      await waitFor(async () => (await painelTexto()) !== null ? true : null,
        { message: 'o overlay não remontou depois do reload' })

      const alvo = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero h1'))
      if (!alvo) throw new Error('.hero h1 não foi encontrado na página')
      await clickAt(cdp, alvo.x, alvo.y)
      const painelAntes = await painelTexto()
      const antesDaEdicao = readFileSync(file, 'utf8')

      await pressKey(cdp, 'ArrowUp')
      const comEdicao = await esperarGravacaoConfirmada(
        antesDaEdicao, painelAntes, 'o ArrowUp não gravou nada no disco',
      )

      // entra em edição de texto em OUTRO elemento
      const paragrafo = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero-sub'))
      if (!paragrafo) throw new Error('.hero-sub não foi encontrado na página')
      await dblClickAt(cdp, paragrafo.x, paragrafo.y)
      await waitFor(
        async () => (await evaluate<boolean>(cdp, `!!document.querySelector('[contenteditable="true"]')`)) ? true : null,
        { message: 'o duplo-clique não entrou em edição de texto' },
      )

      await pressKey(cdp, 'z', { ctrl: true })

      // Dá tempo de um desfazer indevido chegar ao disco antes de afirmar que não chegou.
      await new Promise(r => setTimeout(r, 1500))
      expect(readFileSync(file, 'utf8')).toBe(comEdicao)
    }, 40_000)

    it('Ctrl+Z com o cursor na textarea de "Pedir pra IA" não desfaz nem recarrega — o pedido digitado sobrevive', async () => {
      // Este caso SÓ aparece em Chrome real: a textarea vive numa shadow root
      // aberta, e o retargeting faz `e.target`, visto do `document`, ser o
      // HOST (uma div comum) — não a textarea. happy-dom não implementa
      // retargeting, então a suíte rápida garante o oposto do comportamento
      // real. Só `composedPath()[0]` entrega o elemento de verdade.
      await pressKey(cdp, 'Escape')   // sai da edição de texto do teste anterior

      await scrollIntoViewAndSettle(cdp, '.hero h1')
      const alvo = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero h1'))
      if (!alvo) throw new Error('.hero h1 não foi encontrado na página')
      await clickAt(cdp, alvo.x, alvo.y)
      await waitFor(async () => (await painelTexto()).includes('h1') ? true : null,
        { message: 'o painel não mostrou a seleção do .hero h1' })

      // Precisa existir algo pra desfazer: sem isso o Ctrl+Z sequestrado
      // responderia `undo-vazio` e o teste passaria sem provar nada.
      const painelAntes = await painelTexto()
      const antesDaEdicao = readFileSync(file, 'utf8')
      await pressKey(cdp, 'ArrowUp')
      const comEdicao = await esperarGravacaoConfirmada(
        antesDaEdicao, painelAntes, 'o ArrowUp não gravou nada no disco',
      )
      expect(comEdicao).not.toBe(antesDaEdicao)

      // abre o grupo "Pedir pra IA" (só clica se estiver fechado — clicar num
      // <details> já aberto o FECHARIA). `<details>` fechado ainda tem os
      // filhos no DOM, então a checagem olha `details.open`, não a presença.
      const grupoAberto = (): Promise<boolean> => evaluate<boolean>(cdp, `
        (() => {
          const h = ${ACHAR_HOST};
          const ta = h.shadowRoot.querySelector('.zk-ia-tx');
          return !!(ta && ta.closest('details')?.open);
        })()
      `)
      if (!(await grupoAberto())) {
        const summary = await pontoClicavelNoShadow('.zk-grupo:has(.zk-ia) summary')
        await clickAt(cdp, summary.x, summary.y)
        await waitFor(grupoAberto, { message: 'o grupo "Pedir pra IA" não abriu' })
      }

      // clica DENTRO da textarea e digita o pedido
      const campo = await pontoClicavelNoShadow('.zk-ia-tx')
      await clickAt(cdp, campo.x, campo.y)
      const PEDIDO = 'quero mais respiro entre os cards'
      await insertText(cdp, PEDIDO)

      const valorDaTextarea = (): Promise<string | null> => evaluate<string | null>(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const t = host && host.shadowRoot.querySelector('.zk-ia-tx');
          return t ? t.value : null;
        })()
      `)
      expect(await valorDaTextarea(), 'o texto não entrou na textarea').toBe(PEDIDO)

      await pressKey(cdp, 'z', { ctrl: true })

      // Dá tempo de um desfazer indevido chegar ao disco (e do reload que ele
      // dispara acontecer) antes de afirmar que nada disso aconteceu.
      await new Promise(r => setTimeout(r, 1500))
      expect(readFileSync(file, 'utf8'), 'o Ctrl+Z na textarea reverteu o arquivo').toBe(comEdicao)
      // o pedido continuar na tela é a prova de que a página NÃO recarregou
      expect(await valorDaTextarea(), 'a página recarregou e apagou o pedido digitado').toBe(PEDIDO)
      // Timeout FOLGADO de propósito. Medido com marcas de tempo: tudo até o
      // Ctrl+Z leva ~350ms, e depois dele o canal CDP inteiro fica lento por
      // dezenas de segundos (um `1+1` via Runtime.evaluate chegou a levar 20s)
      // — o próprio `setTimeout` de 1500ms do Node passa a demorar ~4s. É uma
      // degradação do CANAL de automação depois de uma tecla de edição no
      // <textarea>, não do produto: as duas afirmações do teste (disco intacto,
      // pedido preservado) valem em todas as execuções.
    }, 120_000)
  })
})

/**
 * Evidência de gravação em Chrome real, com o git LIGADO — suíte própria
 * porque a de cima roda com `useGit: false` de propósito (não quer commit a
 * cada tecla), e "Ver alterações" só tem o que mostrar onde há histórico.
 */
describe.skipIf(!chromePath)('aceitação em Chrome real — "Ver alterações" prova a gravação (git ligado)', () => {
  let dir: string
  let file: string
  let server: PincelServer
  let chrome: ChromeHandle
  let cdp: CdpConnection
  const limpeza: Array<() => void | Promise<void>> = []

  beforeAll(async () => {
    if (!chromePath) return

    dir = mkdtempSync(join(tmpdir(), 'pincel-chrome-git-'))
    limpeza.push(() => rmSync(dir, { recursive: true, force: true }))

    file = join(dir, 'index.html')
    copyFileSync(fixture('landing.html'), file)
    initRepo(dir)   // a sessão precisa de uma marca d'água pra comparar contra

    const overlayScript = await bundleOverlay()
    server = await serve({ file, overlayScript })   // git LIGADO (padrão)
    limpeza.push(() => server.close())

    const userDataDir = mkdtempSync(join(tmpdir(), 'pincel-chrome-git-profile-'))
    limpeza.push(() => rmSync(userDataDir, { recursive: true, force: true }))

    const url = `http://localhost:${server.port}`
    chrome = await launchHeadlessChrome(chromePath, userDataDir, url)
    limpeza.push(() => chrome.close())

    cdp = await connectToTab(chrome.port, url)
    limpeza.push(() => cdp.close())

    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await waitFor(
      () => evaluate<boolean>(cdp, `!!(${ACHAR_HOST})`),
      { message: 'o overlay nunca montou o shadow root na página servida' },
    )
  }, 30_000)

  afterAll(async () => {
    for (const tarefa of [...limpeza].reverse()) {
      try { await tarefa() } catch { /* limpeza é best-effort: nunca mascara o erro real do teste */ }
    }
  })

  const textoDaFaixa = (): Promise<string> => evaluate<string>(cdp, `
    (() => { const h = ${ACHAR_HOST}; return h.shadowRoot.querySelector('.zk-estado').textContent; })()
  `)

  it('a faixa mostra o arquivo em edição antes de qualquer edição', async () => {
    const texto = await textoDaFaixa()
    expect(texto).toContain('index.html')
    expect(texto).toContain('nenhuma edição ainda')
  }, 20_000)

  it('depois de editar de verdade, a faixa vira "salvo" com contador — e "Ver alterações" mostra a edição feita', async () => {
    await scrollIntoViewAndSettle(cdp, '.hero-sub')
    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.hero-sub'))
    expect(ponto, 'não achei .hero-sub na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const p = ${ACHAR_HOST}.shadowRoot.querySelector('.painel');
          return !!(p && p.textContent.includes('.hero-sub'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção de .hero-sub' },
    )

    const antes = readFileSync(file, 'utf8')
    await pressKey(cdp, 'ArrowUp')
    const depois = await waitFor(
      () => { const atual = readFileSync(file, 'utf8'); return atual === antes ? null : atual },
      { message: 'o ArrowUp nunca gravou nada no arquivo' },
    )
    expect(depois).not.toBe(antes)

    // a faixa virou recibo: salvo, com o arquivo, a hora e o contador
    const faixa = await waitFor(
      async () => { const t = await textoDaFaixa(); return t.includes('✓ salvo') ? t : null },
      { message: 'a faixa de estado nunca virou "✓ salvo" depois da gravação' },
    )
    expect(faixa).toContain('index.html')
    expect(faixa).toContain('1 edição')
    expect(faixa).toMatch(/\d{2}:\d{2}/)

    // "Ver alterações": a prova concreta
    const botao = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('#zk-ver-alteracoes'))
    expect(botao, 'não achei o botão "Ver alterações" na faixa').not.toBeNull()
    if (!botao) return
    await clickAt(cdp, botao.x, botao.y)

    const diff = await waitFor(
      () => evaluate<string | null>(cdp, `
        (() => { const c = ${ACHAR_HOST}.shadowRoot.getElementById('zk-diff'); return c ? c.value : null; })()
      `),
      { message: 'o campo do diff nunca apareceu depois de clicar em "Ver alterações"' },
    )

    expect(diff).toContain('index.html')
    expect(diff).toContain('font-size')
    // o diff mostra uma linha ADICIONADA de verdade (não é texto genérico)
    expect(diff).toMatch(/^\+.*font-size/m)
  }, 30_000)
})

/**
 * O CRITÉRIO DO MILESTONE M5 em Chrome real: o documento do design system —
 * `index.html` sem NENHUM `<style>`, CSS em `tokens.css` + `components.css`,
 * mais um `<link>` remoto do Google Fonts.
 *
 * Os testes de servidor provam a mecânica da gravação; estes provam que o
 * caminho INTEIRO funciona no navegador: a página carrega com o CSS externo,
 * o overlay monta, o clique seleciona, a tecla grava — e o que muda no disco
 * é SÓ a folha que governa o elemento.
 */
describe.skipIf(!chromePath)('aceitação em Chrome real — M5: HTML sem <style>, CSS em folha externa', () => {
  let dir: string
  let file: string
  let tokens: string
  let components: string
  let server: PincelServer
  let chrome: ChromeHandle
  let cdp: CdpConnection
  const limpeza: Array<() => void | Promise<void>> = []

  const FIXTURE_EXTERNO = fileURLToPath(new URL('./fixtures/externo', import.meta.url))

  beforeAll(async () => {
    if (!chromePath) return

    dir = mkdtempSync(join(tmpdir(), 'pincel-chrome-externo-'))
    limpeza.push(() => rmSync(dir, { recursive: true, force: true }))

    file = join(dir, 'index.html')
    tokens = join(dir, 'tokens.css')
    components = join(dir, 'components.css')
    for (const nome of ['index.html', 'tokens.css', 'components.css']) {
      copyFileSync(join(FIXTURE_EXTERNO, nome), join(dir, nome))
    }

    const overlayScript = await bundleOverlay()
    server = await serve({ file, overlayScript, useGit: false })
    limpeza.push(() => server.close())

    const userDataDir = mkdtempSync(join(tmpdir(), 'pincel-chrome-externo-profile-'))
    limpeza.push(() => rmSync(userDataDir, { recursive: true, force: true }))

    const url = `http://localhost:${server.port}`
    chrome = await launchHeadlessChrome(chromePath, userDataDir, url)
    limpeza.push(() => chrome.close())

    cdp = await connectToTab(chrome.port, url)
    limpeza.push(() => cdp.close())

    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    })
    await waitFor(
      () => evaluate<boolean>(cdp, `typeof window.__ZK_RULES !== 'undefined'`),
      { message: '__ZK_RULES nunca apareceu — a página/overlay não terminou de carregar' },
    )
  }, 30_000)

  afterAll(async () => {
    for (const tarefa of [...limpeza].reverse()) {
      try { await tarefa() } catch { /* limpeza best-effort: nunca mascara o erro real do teste */ }
    }
  })

  const textoDaFaixa = (): Promise<string> => evaluate<string>(cdp, `
    (() => { const h = ${ACHAR_HOST}; return h.shadowRoot.querySelector('.zk-estado').textContent; })()
  `)

  it('a barra informa que existe 1 folha que ela não enxerga (a remota do Google Fonts)', async () => {
    const texto = await textoDaFaixa()

    expect(texto).toContain('index.html')
    expect(texto).toContain('1 folha de estilo não é sua')
    // é UMA, não duas: as duas folhas locais são enxergadas normalmente
    expect(texto).not.toContain('2 folhas')
  }, 20_000)

  /**
   * O teste que prova que o CAMINHO DO NAVEGADOR funciona: não basta o
   * servidor mandar `__ZK_RULES` com as regras das folhas locais — o Chrome
   * precisa ter BAIXADO e APLICADO os `.css`.
   *
   * Enquanto o servidor respondia o HTML carimbado (como `text/html`) a
   * QUALQUER URL, `/components.css` chegava como HTML e o Chrome, em
   * standards mode, recusava aplicar: a página abria sem estilo nenhum. Todas
   * as propriedades conferidas aqui só podem vir das folhas externas — nenhum
   * default do navegador produz padding 24px num `div`.
   */
  it('o CSS externo está de fato APLICADO na página — getComputedStyle prova o que só o `.css` poderia produzir', async () => {
    const computado = await evaluate<{ padding: string; fundo: string; larguraMax: string; folhas: number }>(cdp, `
      (() => {
        const card = document.querySelector('.card');
        const pagina = document.querySelector('.pagina');
        const c = getComputedStyle(card);
        return {
          padding: c.paddingTop,
          fundo: c.backgroundColor,
          larguraMax: getComputedStyle(pagina).maxWidth,
          folhas: [...document.styleSheets].filter(f => { try { return f.cssRules.length > 0 } catch { return false } }).length,
        };
      })()
    `)

    // components.css: só ele declara padding no .card (default de div é 0px)
    expect(computado.padding).toBe('24px')
    // components.css + tokens.css juntos: background: var(--cor-cartao)
    expect(computado.fundo).toBe('rgb(242, 242, 242)')
    // components.css: max-width no container (default de main é none)
    expect(computado.larguraMax).toBe('960px')
    // e as DUAS folhas locais entraram de verdade no documento
    expect(computado.folhas).toBeGreaterThanOrEqual(2)
  }, 20_000)

  it('clicar no título e apertar ArrowUp grava em components.css — index.html e tokens.css ficam byte a byte idênticos', async () => {
    // as regras das DUAS folhas locais chegaram ao cliente
    const seletores = await evaluate<string[]>(cdp, `window.__ZK_RULES.map(r => r.selector)`)
    expect(seletores).toContain('body')      // tokens.css
    expect(seletores).toContain('.titulo')   // components.css

    const htmlAntes = readFileSync(file, 'utf8')
    const tokensAntes = readFileSync(tokens, 'utf8')
    const componentsAntes = readFileSync(components, 'utf8')
    expect(componentsAntes).toContain('font-size: 32px;')

    await scrollIntoViewAndSettle(cdp, '.titulo')
    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.titulo'))
    expect(ponto, 'não achei o .titulo na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const p = ${ACHAR_HOST}.shadowRoot.querySelector('.painel');
          return !!(p && p.textContent.includes('.titulo'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção do .titulo depois do clique' },
    )

    await pressKey(cdp, 'ArrowUp')

    const componentsDepois = await waitFor(
      () => { const atual = readFileSync(components, 'utf8'); return atual === componentsAntes ? null : atual },
      { message: 'o ArrowUp nunca gravou nada em components.css' },
    )

    // a folha que governa o elemento mudou, e mudou no lugar certo — com o
    // valor EXATO: 32px declarado + o passo de 2 do ArrowUp. Um regex que
    // aceitasse qualquer número passaria mesmo com a página sem estilo.
    expect(componentsDepois).not.toContain('font-size: 32px;')
    expect(componentsDepois).toMatch(/\.titulo \{\n  font-size: 34px;/)
    // e nada de carimbo do servidor vazou pro arquivo do usuário
    expect(componentsDepois).not.toContain('data-zk-id')

    // os outros dois arquivos não foram tocados — byte a byte
    expect(readFileSync(file, 'utf8')).toBe(htmlAntes)
    expect(readFileSync(tokens, 'utf8')).toBe(tokensAntes)
  }, 30_000)

  /**
   * O teste anterior usa `.titulo`, um `<h1>` cujo valor declarado (32px) é
   * IGUAL ao default do navegador (2em) — estilizado ou não, o número gravado
   * sairia o mesmo, e ele não distingue os dois mundos.
   *
   * Este usa `.card h2`: 20px declarado contra 24px (1.5em) do default de
   * `<h2>`. O passo A+/A- escala a notação do autor por
   * `desejado / computedAtual`, então o número que vai pro disco DENUNCIA qual
   * computado o navegador tinha na hora:
   *   - com o `.css` aplicado:  20 × (22/20) = 22px
   *   - sem o `.css` aplicado:  20 × (26/24) = 21.667px
   * É o mesmo defeito do Critical 1 visto pela ponta da gravação.
   */
  it('num alvo cujo declarado DIFERE do default do navegador, o número gravado é exato: 22px (e nunca 21.667px)', async () => {
    const componentsAntes = readFileSync(components, 'utf8')
    expect(componentsAntes).toContain('font-size: 20px;')   // .card h2

    // pré-condição: o navegador está com o valor DECLARADO, não com o default
    const computadoAntes = await evaluate<string>(cdp, `getComputedStyle(document.querySelector('.card h2')).fontSize`)
    expect(computadoAntes, 'o <h2> não está com o valor do components.css — o CSS externo não foi aplicado').toBe('20px')

    await scrollIntoViewAndSettle(cdp, '.card h2')
    const ponto = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DE('.card h2'))
    expect(ponto, 'não achei o .card h2 na página servida').not.toBeNull()
    if (!ponto) return

    await clickAt(cdp, ponto.x, ponto.y)
    await waitFor(
      () => evaluate<boolean>(cdp, `
        (() => {
          const p = ${ACHAR_HOST}.shadowRoot.querySelector('.painel');
          return !!(p && p.textContent.includes('h2'));
        })()
      `),
      { message: 'o painel nunca mostrou a seleção do h2 depois do clique' },
    )

    await pressKey(cdp, 'ArrowUp')

    // `.card h2` atinge os DOIS cartões: o diálogo de N elementos aparece
    // antes de qualquer gravação — respondemos "mudar todos".
    const botaoTodos = await waitFor(
      () => evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_NO_SHADOW('#mudar-todos')),
      { message: 'o diálogo de N elementos nunca apareceu depois do ArrowUp no h2' },
    )
    expect(readFileSync(components, 'utf8')).toBe(componentsAntes)   // ainda nada gravado
    await clickAt(cdp, botaoTodos.x, botaoTodos.y)

    const componentsDepois = await waitFor(
      () => { const atual = readFileSync(components, 'utf8'); return atual === componentsAntes ? null : atual },
      { message: 'o "mudar todos" nunca gravou nada em components.css' },
    )

    expect(componentsDepois).toMatch(/\.card h2 \{\n  font-size: 22px;/)
    // o número que sairia se a página estivesse SEM o CSS externo aplicado
    expect(componentsDepois).not.toContain('21.667px')
  }, 30_000)
})


// Sem Chrome/Chromium instalado, `describe.skipIf` acima já pula a suíte
// inteira (aparece como "skipped" no relatório, com o nome descritivo da
// suíte — não como falha nem como "sumiu"). Ver findChrome() em
// test/support/chrome.ts pros caminhos procurados, e ZK_CHROME_PATH no
// ambiente pra apontar um caminho customizado.
if (!chromePath) {
  console.warn(
    '[aceitacao-chrome] nenhum Chrome/Chromium encontrado — suíte pulada. ' +
    'Defina ZK_CHROME_PATH ou instale Chrome/Chromium pra rodá-la.',
  )
}
