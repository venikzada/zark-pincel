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

  it('landing.html é o arquivo real e é desktop-first', () => {
    const html = read('landing.html')
    expect(html.split('\n').length).toBeGreaterThan(500)
    expect((html.match(/<style/g) ?? []).length).toBe(1)
    expect(html).toContain('@media (max-width: 760px)')
  })
})
