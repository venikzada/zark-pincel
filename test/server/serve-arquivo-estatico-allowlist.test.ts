/**
 * Leva 2 da rota de arquivo estático: três consequências que a primeira
 * versão abriu.
 *
 * 1) `html`/`htm` fora da tabela fazia um SEGUNDO `.html` do projeto
 *    (`showcase.html` linkado do `index.html`, por exemplo) descer como
 *    `application/octet-stream` — o Chrome BAIXA o arquivo em vez de navegar
 *    (pior que o HTML carimbado repetido de antes: um download inesperado
 *    assusta mais que uma página igual).
 *
 * 2) `css` fora da tabela deixava uma folha alcançada só por `@import` (que
 *    `descobrirFontes` não segue — só olha `<style>`/`<link>`) cair na rota
 *    estática como `octet-stream`: o Chrome recusa aplicar, a página abre
 *    sem aquela folha, e o passo A+/A- volta a escalar sobre o valor errado.
 *
 * 3) A tabela de content-type, sem allowlist, deixava QUALQUER arquivo da
 *    pasta legível pela porta — `.env`, `.git/config`, nota solta. Por isso
 *    a correção trocou "extensão desconhecida vira octet-stream" por
 *    "extensão fora da lista não é servida" (cai no HTML de sempre).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve, type PincelServer } from '../../src/server/serve.js'

let dir: string, file: string, showcase: string, importado: string, env: string, chave: string, server: PincelServer

const SHOWCASE_HTML = '<!doctype html>\n<html><head></head><body><h1>vitrine</h1></body></html>\n'
const CSS_PRINCIPAL = "@import 'importado.css';\n.a { color: red }\n"
// A folha que só `@import`, de DENTRO de outra folha, alcança — `descobrirFontes`
// só olha `<style>`/`<link>` do HTML, então esta NUNCA vira `ctx.fontes`.
const CSS_IMPORTADO = '.importada { color: blue }\n'
const SEGREDO_ENV = 'API_KEY=segredo-que-nao-pode-vazar\n'
const SEGREDO_CHAVE = '-----BEGIN PRIVATE KEY-----\nnaoPodeVazar\n-----END PRIVATE KEY-----\n'

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pincel-estatico-allowlist-'))

  showcase = join(dir, 'showcase.html')
  importado = join(dir, 'importado.css')
  env = join(dir, '.env')
  // `.env` é dotfile SEM extensão de verdade (`path.extname('.env') === ''`
  // no Node) — ele já não bateria com extensão nenhuma da tabela, allowlist
  // ou não, e por isso não prova a REGRA da allowlist sozinho. `chave.pem`
  // tem uma extensão de verdade que HOJE não está na lista: é ela que prova
  // que uma extensão desconhecida é recusada porque não está na allowlist,
  // não por acaso.
  chave = join(dir, 'chave.pem')
  file = join(dir, 'index.html')

  writeFileSync(showcase, SHOWCASE_HTML, 'utf8')
  writeFileSync(importado, CSS_IMPORTADO, 'utf8')
  writeFileSync(env, SEGREDO_ENV, 'utf8')
  writeFileSync(chave, SEGREDO_CHAVE, 'utf8')
  writeFileSync(join(dir, 'principal.css'), CSS_PRINCIPAL, 'utf8')
  writeFileSync(file, `<!doctype html>
<html><head><link rel="stylesheet" href="principal.css"></head><body>
<a href="showcase.html">vitrine</a>
</body></html>
`, 'utf8')

  server = await serve({ file, overlayScript: '/* noop */', useGit: false })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const pegar = async (caminho: string): Promise<{ tipo: string; texto: string }> => {
  const r = await fetch(`http://127.0.0.1:${server.port}${caminho}`)
  return { tipo: r.headers.get('content-type') ?? '', texto: await r.text() }
}

describe('serve — leva 2: html/css avulsos na allowlist, e o resto FORA dela', () => {
  it('GET de um SEGUNDO .html do projeto devolve text/html com o conteúdo DAQUELE arquivo (não do HTML em edição)', async () => {
    const { tipo, texto } = await pegar('/showcase.html')

    expect(tipo).toContain('text/html')
    expect(texto).toBe(SHOWCASE_HTML)
    // a prova de que não é o carimbo do arquivo em EDIÇÃO
    expect(texto).not.toContain('__ZK_RULES')
    expect(texto).not.toContain('data-zk-id=')
  })

  it('GET do arquivo em EDIÇÃO continua devolvendo o HTML carimbado, com overlay — a guarda de auto-referência intacta', async () => {
    const { tipo, texto } = await pegar('/index.html')

    expect(tipo).toContain('text/html')
    expect(texto).toContain('__ZK_RULES')
    expect(texto).toContain('data-zk-id=')
  })

  it('GET de um .css que NÃO é fonte descoberta (só alcançado por @import) devolve text/css', async () => {
    const { tipo, texto } = await pegar('/importado.css')

    expect(tipo).toContain('text/css')
    expect(texto).toBe(CSS_IMPORTADO)
  })

  it('GET de arquivo com extensão FORA da allowlist (chave.pem) NÃO devolve o conteúdo dele — cai no HTML carimbado', async () => {
    const { tipo, texto } = await pegar('/chave.pem')

    expect(tipo).toContain('text/html')
    expect(texto).not.toContain(SEGREDO_CHAVE)
    expect(texto).not.toContain('PRIVATE KEY')
    expect(texto).toContain('__ZK_RULES')
  })

  it('bonus: GET de um dotfile (.env) também não devolve o conteúdo dele — cai no HTML carimbado', async () => {
    const { tipo, texto } = await pegar('/.env')

    expect(tipo).toContain('text/html')
    expect(texto).not.toContain(SEGREDO_ENV)
    expect(texto).not.toContain('API_KEY')
    expect(texto).toContain('__ZK_RULES')
  })

  it('regressão: a folha DESCOBERTA (principal.css) continua vindo pela rota de CSS de sempre', async () => {
    const { tipo, texto } = await pegar('/principal.css')

    expect(tipo).toContain('text/css')
    expect(texto).toBe(CSS_PRINCIPAL)
  })
})
