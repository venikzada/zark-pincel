import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { serve, type PincelServer } from '../../src/server/serve.js'
import { load } from '../../src/server/load.js'
import { initRepo } from '../../src/server/git.js'

/**
 * O CRITÉRIO DO MILESTONE M5, no formato exato do `design-system-apps/html`
 * do usuário: um `index.html` SEM NENHUM `<style>`, um `<link>` remoto
 * (Google Fonts) e duas folhas locais — `tokens.css` com as variáveis e
 * `components.css` com os componentes e um `@media`.
 *
 * Até a parte 1 desta branch esse documento nem ABRIA ("Nenhum CSS
 * editável"); entre as Tasks 3 e 4 ele abria mas recusava gravar. Aqui ele
 * abre E recebe a edição na folha que governa o elemento.
 *
 * Toda gravação é conferida LENDO O DISCO DE VOLTA — `ok` do servidor nunca
 * é prova de nada — e os arquivos que a edição não tinha por que tocar são
 * comparados byte a byte com o original.
 */

const FIXTURE = fileURLToPath(new URL('../fixtures/externo', import.meta.url))
const ARQUIVOS = ['index.html', 'tokens.css', 'components.css'] as const

let dir: string, file: string, tokens: string, components: string, server: PincelServer | null

/** Copia o fixture inteiro para uma pasta temporária (o teste grava de verdade). */
function montarPasta(prefixo: string): string {
  const destino = mkdtempSync(join(tmpdir(), prefixo))
  for (const nome of ARQUIVOS) copyFileSync(join(FIXTURE, nome), join(destino, nome))
  return destino
}

/** Conteúdo original de cada arquivo do fixture — a régua do "não foi tocado". */
const ORIGINAL = Object.fromEntries(
  ARQUIVOS.map(nome => [nome, readFileSync(join(FIXTURE, nome), 'utf8')]),
) as Record<(typeof ARQUIVOS)[number], string>

beforeEach(() => {
  dir = montarPasta('pincel-folha-certa-')
  file = join(dir, 'index.html')
  tokens = join(dir, 'tokens.css')
  components = join(dir, 'components.css')
  server = null
})

afterEach(async () => {
  await server?.close()
  server = null
  rmSync(dir, { recursive: true, force: true })
})

const abrir = async (useGit = false): Promise<PincelServer> => {
  server = await serve({ file, overlayScript: '/* noop */', useGit })
  return server
}

const conectar = (): Promise<WebSocket> =>
  new Promise(res => {
    const ws = new WebSocket(`ws://localhost:${server!.port}`)
    ws.on('open', () => res(ws))
  })

const trocar = (ws: WebSocket, msg: unknown): Promise<Record<string, unknown>> =>
  new Promise(res => {
    ws.once('message', d => res(JSON.parse(String(d)) as Record<string, unknown>))
    ws.send(JSON.stringify(msg))
  })

const shaAtual = async (): Promise<string> =>
  (JSON.parse(await (await fetch(`http://localhost:${server!.port}/__zk/state`)).text()) as { sha: string }).sha

/** Manda um pedido de estilo já com o sha atual, e devolve a resposta. */
const editar = async (
  req: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<Record<string, unknown>> => {
  const ws = await conectar()
  const r = await trocar(ws, {
    type: 'patch', sha: await shaAtual(),
    req: { kind: 'style', media: null, ...req },
    ...extra,
  })
  ws.close()
  return r
}

/** O trecho do CSS dentro do bloco `@media (max-width: 760px)`. */
const blocoMobile = (css: string): string => {
  const i = css.indexOf('@media (max-width: 760px)')
  expect(i, 'o fixture perdeu o @media de 760px').toBeGreaterThanOrEqual(0)
  return css.slice(i)
}

describe('M5 — o documento do design system abre', () => {
  it('CRITÉRIO DO MILESTONE: index.html sem NENHUM <style> abre, com as duas folhas locais como fontes', async () => {
    expect(ORIGINAL['index.html']).not.toContain('<style')

    const ctx = load(file)

    expect(ctx.fontes).toHaveLength(2)
    // `endsWith` porque `arquivo` é o caminho REAL (no macOS, /tmp resolve
    // pra /private/tmp) — a ordem e a identidade das folhas é o que importa
    expect(ctx.fontes[0]?.arquivo.endsWith('/tokens.css')).toBe(true)
    expect(ctx.fontes[1]?.arquivo.endsWith('/components.css')).toBe(true)
    expect(ctx.fontes.map(f => f.tipo)).toEqual(['arquivo', 'arquivo'])
    // a remota é contada como invisível, não como erro
    expect(ctx.ignoradas).toEqual([
      { href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap', motivo: 'remota' },
    ])
  })

  it('e o servidor SERVE esse documento: HTML carimbado, com as regras das DUAS folhas e a contagem de invisíveis', async () => {
    await abrir()
    const html = await (await fetch(`http://localhost:${server!.port}/`)).text()

    expect(html).toContain('data-zk-id')
    // regra da folha 0 (tokens) e da folha 1 (components) chegam ao cliente
    expect(html).toContain('"selector":"body"')
    expect(html).toContain('"selector":".card"')
    expect(html).toContain('"fonte":0')
    expect(html).toContain('"fonte":1')
    // e a folha remota vira contagem, não silêncio
    expect(html).toContain('window.__ZK_IGNORADAS = {"remota":1}')
    // o disco continua limpo: o carimbo só existe na cópia servida
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
  })
})

describe('M5 — a edição cai na folha que governa o elemento', () => {
  it('editar `.card` grava em components.css; index.html e tokens.css ficam byte a byte idênticos', async () => {
    await abrir()

    const r = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)

    const css = readFileSync(components, 'utf8')
    expect(css).toContain('padding: 40px;')
    expect(css).not.toContain('padding: 24px;')
    // o `.card` do @media (outro valor, outra regra) não pode ter sido tocado
    expect(blocoMobile(css)).toContain('padding: 12px;')

    // as duas pontas do "não tocou": byte a byte
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
  })

  it('e se a propriedade ainda não existir na regra? nível 2 na MESMA folha, sem tocar nas outras', async () => {
    await abrir()

    const r = await editar(
      { selector: '.card', prop: 'gap', value: '12px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )

    expect(r.type).toBe('ok')
    expect(r.level).toBe(2)

    const css = readFileSync(components, 'utf8')
    expect(css).toContain('gap: 12px;')
    // entrou na regra `.card` da raiz, não na do @media
    expect(blocoMobile(css)).not.toContain('gap')
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
  })

  it('editar em largura mobile grava no @media DO components.css e o desktop fica intacto', async () => {
    await abrir()

    const r = await editar(
      {
        selector: '.card', prop: 'padding', value: '2px',
        media: '(max-width: 760px)', targetSelector: '.card', zkId: 2,
      },
      { confirmMultiple: true },
    )

    expect(r.type).toBe('ok')
    expect(r.level).toBe(1)

    const css = readFileSync(components, 'utf8')
    // o valor novo está DENTRO do bloco de 760
    expect(blocoMobile(css)).toContain('padding: 2px;')
    // e o desktop — a regra `.card` da raiz — continua exatamente como estava
    expect(css.slice(0, css.indexOf('@media'))).toContain('padding: 24px;')
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
  })

  it('e se o breakpoint ainda não existir? o @media novo nasce no components.css, na ordem desktop-first', async () => {
    await abrir()

    const r = await editar(
      {
        selector: '.card', prop: 'padding', value: '1px',
        media: '(max-width: 480px)', targetSelector: '.card', zkId: 2,
      },
      { confirmMultiple: true },
    )

    expect(r.type).toBe('ok')
    expect(r.level).toBe(3)

    const css = readFileSync(components, 'utf8')
    const i760 = css.indexOf('@media (max-width: 760px)')
    const i480 = css.indexOf('@media (max-width: 480px)')
    expect(i480).toBeGreaterThan(i760)   // desktop-first: o mais estreito vem depois
    expect(css.slice(i480)).toContain('padding: 1px;')
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
  })

  it('edição de TEXTO grava no index.html e nenhuma folha é tocada — o HTML não precisa de <style> para receber escrita', async () => {
    await abrir()

    const ws = await conectar()
    const r = await trocar(ws, {
      type: 'patch', sha: await shaAtual(),
      req: { kind: 'text', zkId: 1, texto: 'Meus cartões' },   // o <h1 class="titulo">
    })
    ws.close()

    expect(r.type).toBe('ok')
    expect(readFileSync(file, 'utf8')).toContain('>Meus cartões<')
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
    expect(readFileSync(components, 'utf8')).toBe(ORIGINAL['components.css'])
  })
})

describe('M5 — nível 3: a regra nova nasce na folha de ORDEM MAIOR', () => {
  it('com duas folhas, a regra nova vai para components.css (ordem 1), nunca para tokens.css (ordem 0)', async () => {
    await abrir()

    // `.card p` não existe em NENHUMA das duas folhas
    const r = await editar({ selector: '.card p', prop: 'color', value: 'green', targetSelector: '.card p', zkId: 4 }, { confirmMultiple: true })

    expect(r.type).toBe('ok')
    expect(r.level).toBe(3)

    const css = readFileSync(components, 'utf8')
    expect(css).toContain('.card p { color: green; }')
    // regra base nova entra ANTES do @media, senão venceria o responsivo por
    // ordem de origem
    expect(css.indexOf('.card p')).toBeLessThan(css.indexOf('@media'))
    // a folha de ordem menor não recebe nada
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
  })

  it('e se a ORDEM dos <link> for invertida? a regra nova segue a ordem do DOCUMENTO, não o nome do arquivo', async () => {
    // Mesmo par de folhas, `components.css` declarado ANTES: agora quem vence
    // a cascata (e quem recebe a regra nova) é `tokens.css`.
    writeFileSync(file, ORIGINAL['index.html']
      .replace('<link rel="stylesheet" href="tokens.css">\n', '')
      .replace('<link rel="stylesheet" href="components.css">', '<link rel="stylesheet" href="components.css">\n<link rel="stylesheet" href="tokens.css">'), 'utf8')
    const htmlInvertido = readFileSync(file, 'utf8')
    await abrir()

    const r = await editar({ selector: '.card p', prop: 'color', value: 'green', targetSelector: '.card p', zkId: 4 }, { confirmMultiple: true })

    expect(r.type).toBe('ok')
    expect(readFileSync(tokens, 'utf8')).toContain('.card p { color: green; }')
    expect(readFileSync(components, 'utf8')).toBe(ORIGINAL['components.css'])
    expect(readFileSync(file, 'utf8')).toBe(htmlInvertido)
  })
})

describe('M5 — nível 5 ("só este"): a modificadora nasce na MESMA folha da regra original', () => {
  it('a regra original vive em components.css: a classe modificadora nasce LÁ, e só a classe entra no HTML', async () => {
    await abrir()

    // zkId 5 é o SEGUNDO `.card` (main=0, h1=1, card A=2, h2=3, p=4, card B=5)
    const r = await editar(
      { selector: '.card', prop: 'padding', value: '48px', targetSelector: '.card', zkId: 5 },
      { onlyThis: true },
    )

    expect(r.type).toBe('ok')
    expect(r.level).toBe(5)

    const css = readFileSync(components, 'utf8')
    const html = readFileSync(file, 'utf8')

    // a modificadora está em components.css, logo DEPOIS da regra original
    const iOriginal = css.indexOf('.card {')
    const iModificadora = css.indexOf('.card--zk5')
    expect(iModificadora).toBeGreaterThan(iOriginal)
    expect(css).toContain('.card--zk5 { padding: 48px; }')
    // e antes do @media, no mesmo container da original
    expect(iModificadora).toBeLessThan(css.indexOf('@media'))

    // no HTML, só o SEGUNDO cartão ganhou a classe
    expect(html).toContain('<div class="card card--zk5">')
    expect((html.match(/class="card"/g) ?? []).length).toBe(1)
    // tokens.css não tinha nada a ver com esta edição
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
  })

  it('e se o "só este" for pedido DUAS vezes no mesmo elemento? a mesma classe é reaproveitada — nunca duplicada no HTML', async () => {
    await abrir()

    const primeira = await editar(
      { selector: '.card', prop: 'padding', value: '48px', targetSelector: '.card', zkId: 5 },
      { onlyThis: true },
    )
    expect(primeira.type).toBe('ok')

    const segunda = await editar(
      { selector: '.card', prop: 'padding', value: '64px', targetSelector: '.card', zkId: 5 },
      { onlyThis: true },
    )
    expect(segunda.type).toBe('ok')

    const html = readFileSync(file, 'utf8')
    const css = readFileSync(components, 'utf8')
    expect((html.match(/card--zk5/g) ?? []).length).toBe(1)
    expect((css.match(/\.card--zk5 \{/g) ?? []).length).toBe(1)
    expect(css).toContain('.card--zk5 { padding: 64px; }')
  })
})

describe('M5 — trava de sha POR FOLHA', () => {
  it('folha mexida por fora entre o carregamento e a gravação: conflict, e nenhum arquivo alterado', async () => {
    await abrir()
    // o servidor já carregou o documento; agora outro agente mexe na folha
    const mexidoPorFora = ORIGINAL['components.css'].replace('padding: 24px;', 'padding: 30px;')
    writeFileSync(components, mexidoPorFora, 'utf8')

    const r = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )

    expect(r.type).toBe('conflict')
    // o trabalho do outro agente continua lá, intocado — e o nosso não entrou
    expect(readFileSync(components, 'utf8')).toBe(mexidoPorFora)
    expect(readFileSync(components, 'utf8')).not.toContain('40px')
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
  })

  it('e se a folha mexida for OUTRA (não a que ia receber a escrita)? também é conflict — a cascata lida já não existe', async () => {
    await abrir()
    const tokensMexido = ORIGINAL['tokens.css'].replace('--espaco: 16px;', '--espaco: 24px;')
    writeFileSync(tokens, tokensMexido, 'utf8')

    const r = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )

    expect(r.type).toBe('conflict')
    expect(readFileSync(components, 'utf8')).toBe(ORIGINAL['components.css'])
    expect(readFileSync(tokens, 'utf8')).toBe(tokensMexido)
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
  })

  it('depois do conflito, a edição volta a funcionar com o sha novo — a recusa não trava a sessão', async () => {
    await abrir()
    writeFileSync(components, ORIGINAL['components.css'].replace('padding: 24px;', 'padding: 30px;'), 'utf8')

    const recusada = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )
    expect(recusada.type).toBe('conflict')

    // o servidor recarregou o documento no conflito: a próxima tentativa passa
    const aceita = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )
    expect(aceita.type).toBe('ok')
    expect(readFileSync(components, 'utf8')).toContain('padding: 40px;')
  })
})

describe('M5 — uma edição, um commit, ainda que toque dois arquivos', () => {
  const log = (): string[] =>
    execFileSync('git', ['log', '--pretty=%s'], { cwd: dir, encoding: 'utf8' }).trim().split('\n')

  it('o "só este" toca components.css E index.html: UM commit, com os dois arquivos dentro', async () => {
    initRepo(dir)
    await abrir(true)
    const commitsAntes = log().length

    const r = await editar(
      { selector: '.card', prop: 'padding', value: '48px', targetSelector: '.card', zkId: 5 },
      { onlyThis: true },
    )
    expect(r.type).toBe('ok')
    expect(r.avisoGit).toBeUndefined()

    const depois = log()
    expect(depois.length).toBe(commitsAntes + 1)
    expect(depois[0]).toContain('pincel: .card padding')

    // o commit único carrega os DOIS arquivos
    const tocados = execFileSync('git', ['show', '--pretty=', '--name-only', 'HEAD'], { cwd: dir, encoding: 'utf8' })
      .trim().split('\n').sort()
    expect(tocados).toEqual(['components.css', 'index.html'])

    // e a árvore de trabalho ficou limpa: nada da edição sobrou fora do commit
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('')
  })

  it('e a edição que toca UM arquivo só? continua sendo um commit, com só aquele arquivo', async () => {
    initRepo(dir)
    await abrir(true)
    const commitsAntes = log().length

    const r = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )
    expect(r.type).toBe('ok')

    expect(log().length).toBe(commitsAntes + 1)
    const tocados = execFileSync('git', ['show', '--pretty=', '--name-only', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    expect(tocados).toBe('components.css')
  })
})

describe('M5 — desfazer uma edição que caiu na folha externa', () => {
  it('Ctrl+Z devolve o components.css ao conteúdo original — não regrava um HTML que a edição nem tocou', async () => {
    await abrir()

    const r = await editar(
      { selector: '.card', prop: 'padding', value: '40px', targetSelector: '.card', zkId: 2 },
      { confirmMultiple: true },
    )
    expect(r.type).toBe('ok')
    expect(readFileSync(components, 'utf8')).toContain('padding: 40px;')

    const ws = await conectar()
    const desfeito = await trocar(ws, { type: 'undo' })
    ws.close()

    expect(desfeito.type).toBe('undo-ok')
    // a prova é o disco: o arquivo voltou ao byte
    expect(readFileSync(components, 'utf8')).toBe(ORIGINAL['components.css'])
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL['index.html'])
    expect(readFileSync(tokens, 'utf8')).toBe(ORIGINAL['tokens.css'])
  })
})
