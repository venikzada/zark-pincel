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
    depoisIndexado.root.walkRules(r => {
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
      ctx.root.walkRules(r => {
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
    expect(reindexado.root.toString()).toContain('.section-title--zk')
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
    // exatamente o erro que este produto existe para evitar (o VisBug
    // converte tudo para hsl()/hex e apaga o design system do cliente).
    expect(depoisNoDisco).toMatch(/color:\s*var\(--lava\)/)
    expect(depoisNoDisco).not.toMatch(/color:\s*#F56F10/i)

    // disco continua limpo — nada de infraestrutura do overlay vazou
    expect(depoisNoDisco).not.toContain('data-zk-id')
    expect(depoisNoDisco).not.toContain('__ZK_RULES')

    // CSS reparseia limpo
    index(depoisNoDisco)
  }, 20_000)

  it('DEFEITO 1 (m2/barra-ajustes): expandir o grupo Cor não deixa a barra cobrir o .hero h1 selecionado', async () => {
    /** Retângulo real (fixed viewport) de um seletor da PÁGINA, fora do shadow root. */
    const retanguloDaPagina = (seletor: string): Promise<{ top: number; left: number; right: number; bottom: number } | null> =>
      evaluate(cdp, `
        (() => {
          const el = document.querySelector(${JSON.stringify(seletor)});
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { top: r.top, left: r.left, right: r.right, bottom: r.bottom };
        })()
      `)

    /** Retângulo + estado de translucidez do `.painel`, dentro do shadow root do overlay. */
    const retanguloDoPainel = (): Promise<{ top: number; left: number; right: number; bottom: number; translucido: boolean } | null> =>
      evaluate(cdp, `
        (() => {
          const host = ${ACHAR_HOST};
          const el = host && host.shadowRoot.querySelector('.painel');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, translucido: el.classList.contains('zk-cobrindo') };
        })()
      `)

    const sobrepoe = (a: { top: number; left: number; right: number; bottom: number }, b: { top: number; left: number; right: number; bottom: number }): boolean =>
      !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)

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

    // ANTES de expandir qualquer grupo: mesmo invariante de sempre (nunca
    // cobre, OU — limite honesto — cobre o mínimo possível e fica
    // translúcida). Não assume "nunca cobre" cru aqui: outros testes deste
    // MESMO arquivo (ArrowUp/A+ em `.hero h1`, antes deste na suíte) já
    // aumentaram o font-size dele cumulativamente no disco compartilhado —
    // dependendo de quantas vezes isso rodou, o alvo pode já estar grande o
    // bastante pra nenhum canto escapar mesmo ANTES de qualquer grupo abrir.
    // O que este teste garante de verdade é o DEPOIS (abaixo): a correção
    // reage à MUDANÇA de tamanho da barra.
    const alvoAntes = await retanguloDaPagina('.hero h1')
    const painelAntes = await retanguloDoPainel()
    expect(alvoAntes, 'não consegui medir .hero h1').not.toBeNull()
    expect(painelAntes, 'não consegui medir o .painel no shadow root').not.toBeNull()
    if (!alvoAntes || !painelAntes) return
    expect(
      !sobrepoe(painelAntes, alvoAntes) || painelAntes.translucido,
      'a barra cobre o alvo ANTES de expandir qualquer grupo, sem estar translúcida (nem resolveu, nem assumiu o limite honesto)',
    ).toBe(true)

    // expande o grupo "Cor" — a barra cresce sem trocar de alvo. O bug do
    // DEFEITO 1: calcularPosicaoPainel só rodava na renderização da seleção
    // (antes do <details> abrir), então a posição ficava velha depois do
    // reflow. A correção (ResizeObserver em layout.ts) recalcula sozinha.
    const pontoSummaryCor = await evaluate<{ x: number; y: number } | null>(cdp, RETANGULO_DO_SUMMARY('Cor'))
    expect(pontoSummaryCor, 'não achei o <summary> do grupo Cor no shadow root').not.toBeNull()
    if (!pontoSummaryCor) return
    await clickAt(cdp, pontoSummaryCor.x, pontoSummaryCor.y)

    // confirma que o grupo de fato abriu (a amostra --lava só existe com o <details> aberto)
    await waitFor(
      () => evaluate<boolean>(cdp, `!!(${RETANGULO_NO_SHADOW('[data-var="--lava"]')})`),
      { message: 'a amostra --lava nunca apareceu depois de abrir o grupo Cor' },
    )

    // DEPOIS de expandir: espera o reposicionamento assentar — o
    // ResizeObserver dispara de forma assíncrona (depois do layout), nunca
    // no mesmo tick do clique. Sem alvo grande demais, a garantia é "nunca
    // cobre"; com alvo grande demais, o limite honesto é "translúcido".
    // FALSIFICABILIDADE: sem o ResizeObserver (código antigo), este waitFor
    // estoura o timeout — a barra continua na posição velha, cobrindo o
    // `.hero h1`, sem nunca ficar translúcida (a classe só existe na
    // correção) — e o teste falha por timeout, não por asserção solta.
    await waitFor(
      async () => {
        const alvo = await retanguloDaPagina('.hero h1')
        const painel = await retanguloDoPainel()
        if (!alvo || !painel) return false
        return !sobrepoe(painel, alvo) || painel.translucido
      },
      {
        timeoutMs: 5_000,
        message: 'a barra continuou cobrindo .hero h1 depois de expandir o grupo Cor, sem ficar translúcida (nem reposicionou, nem assumiu o limite honesto)',
      },
    )

    // Confirma explicitamente qual dos dois casos aconteceu — nunca aceita
    // silenciosamente "cobre, mas não sei se está translúcido".
    const alvoDepois = await retanguloDaPagina('.hero h1')
    const painelDepois = await retanguloDoPainel()
    expect(alvoDepois).not.toBeNull()
    expect(painelDepois).not.toBeNull()
    if (!alvoDepois || !painelDepois) return
    if (sobrepoe(painelDepois, alvoDepois)) {
      // .hero h1 grande demais pra qualquer canto escapar: limite honesto.
      expect(painelDepois.translucido, 'a barra cobre o alvo mas não está translúcida — nem resolveu, nem assumiu o limite').toBe(true)
    } else {
      expect(sobrepoe(painelDepois, alvoDepois)).toBe(false)
    }
  }, 20_000)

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

    /**
     * `.painel` tem `max-height` com scroll interno — com outros grupos
     * abertos (ex.: Espaçamento, num `<div>`), um elemento mais abaixo na
     * barra pode nascer FORA da área visível (recortada pelo overflow) ou
     * até fora do viewport da janela. `scrollIntoView` dentro do próprio
     * `.painel` traz o elemento pra dentro da parte visível antes de
     * medir/clicar — sem isso, o clique pode mirar num ponto fora da janela
     * e não acertar nada (defeito reproduzido manualmente: y calculado >
     * innerHeight, o clique não abria nem gravava nada).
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
  })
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
