import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8')

describe('fixtures', () => {
  it('minimo.html tem os quatro casos que o motor precisa tratar', () => {
    const html = read('minimo.html')
    expect(html).toContain('clamp(2rem, 5vw, 4rem)')
    expect(html).toContain('padding: 4px 8px }')      // sem ; final
    expect((html.match(/class="card"/g) ?? []).length).toBe(2)
    expect((html.match(/@media/g) ?? []).length).toBe(2)
  })

  it('externo/ reproduz o design-system-apps: HTML sem <style>, uma folha remota e duas locais', () => {
    const html = read('externo/index.html')
    // a propriedade que define este fixture — se um <style> aparecer aqui, o
    // critério do milestone deixa de ser exercitado
    expect(html).not.toContain('<style')
    expect(html).toContain('href="https://fonts.googleapis.com/')
    expect(html).toContain('href="tokens.css"')
    expect(html).toContain('href="components.css"')
    // duas folhas locais: tokens declara variáveis, components as usa
    expect(read('externo/tokens.css')).toContain('--espaco:')
    const components = read('externo/components.css')
    expect(components).toContain('var(--raio)')
    expect(components).toContain('@media (max-width: 760px)')
    // e mais de um `.card` no documento: o caso plural é o normal aqui
    expect((html.match(/class="card"/g) ?? []).length).toBe(2)
  })

  it('landing.html é o arquivo real e é desktop-first', () => {
    const html = read('landing.html')
    expect(html.split('\n').length).toBeGreaterThan(500)
    expect((html.match(/<style/g) ?? []).length).toBe(1)
    expect(html).toContain('@media (max-width: 760px)')
  })
})
