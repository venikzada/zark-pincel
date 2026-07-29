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
import { mkdtempSync, copyFileSync, readFileSync, rmSync } from 'node:fs'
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

    await clickAt(cdp, sondaBotao.x, sondaBotao.y)

    const depoisNoDisco = await waitFor(
      () => {
        const atual = readFileSync(file, 'utf8')
        return atual !== antesNoDisco ? atual : null
      },
      { message: 'o arquivo em disco nunca mudou depois do clique em A+' },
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

    await pressKey(cdp, 'ArrowUp')

    const depoisNoDisco = await waitFor(
      () => {
        const atual = readFileSync(file, 'utf8')
        return atual !== antesNoDisco ? atual : null
      },
      { message: 'o arquivo em disco nunca mudou depois do ArrowUp — a tecla não chegou a gravar nada' },
    )

    // é uma escrita cirúrgica de estilo: só a linha de font-size mudou, nada
    // de infraestrutura do overlay vazou pro arquivo
    expect(depoisNoDisco).not.toBe(antesNoDisco)
    expect(depoisNoDisco).not.toContain('data-zk-id')
    expect(depoisNoDisco).not.toContain('__ZK_RULES')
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

    await clickAt(cdp, sondaSoEste.x, sondaSoEste.y)

    const depoisNoDisco = await waitFor(
      () => {
        const atual = readFileSync(file, 'utf8')
        return atual !== antesNoDisco ? atual : null
      },
      { message: 'o arquivo em disco nunca mudou depois de escolher "só este"' },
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
          return !!el && el.getAttribute('contenteditable') === 'plaintext-only';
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
    await pressKey(cdp, 'Enter')

    const depoisNoDisco = await waitFor(
      () => {
        const atual = readFileSync(file, 'utf8')
        return atual.includes('TEXTO NOVO DO TESTE DE ACEITAÇÃO') ? atual : null
      },
      { message: 'o arquivo em disco nunca recebeu o texto novo depois do Enter' },
    )

    expect(depoisNoDisco).toContain('<div class="eyebrow reveal">TEXTO NOVO DO TESTE DE ACEITAÇÃO</div>')
    // a garantia central desta parte: o contenteditable é só um estado
    // TEMPORÁRIO de edição — nunca pode vazar pro arquivo em disco
    expect(depoisNoDisco).not.toContain('contenteditable')
    expect(depoisNoDisco).not.toContain('data-zk-id')
  }, 20_000)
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
