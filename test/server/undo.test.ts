import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PilhaDeDesfazer } from '../../src/server/undo.js'

/**
 * Um passo de UM arquivo — a forma mais simples de `PassoDeEdicao`, que
 * agora descreve todos os arquivos que a edição tocou. As asserções deste
 * arquivo são sobre a ORDEM dos passos, não sobre o conteúdo deles.
 */
const passo = (antes: string, depois: string, descricao = 'edição') => ({
  arquivos: [{ arquivo: '/tmp/index.html', antes, depois }],
  descricao,
})

describe('PilhaDeDesfazer', () => {
  it('pilha nova não desfaz nem refaz', () => {
    const p = new PilhaDeDesfazer()
    expect(p.podeDesfazer()).toBe(false)
    expect(p.podeRefazer()).toBe(false)
    expect(p.desfazer()).toBeNull()
    expect(p.refazer()).toBeNull()
  })

  it('desfazer devolve o passo mais recente, do mais novo para o mais antigo', () => {
    const p = new PilhaDeDesfazer()
    p.registrar(passo('A', 'B', 'primeira'))
    p.registrar(passo('B', 'C', 'segunda'))
    p.registrar(passo('C', 'D', 'terceira'))

    expect(p.desfazer()?.descricao).toBe('terceira')
    expect(p.desfazer()?.descricao).toBe('segunda')
    expect(p.desfazer()?.descricao).toBe('primeira')
    expect(p.desfazer()).toBeNull()
    expect(p.podeDesfazer()).toBe(false)
  })

  it('refazer anda para frente e devolve os mesmos passos, na ordem inversa do desfazer', () => {
    const p = new PilhaDeDesfazer()
    p.registrar(passo('A', 'B', 'primeira'))
    p.registrar(passo('B', 'C', 'segunda'))

    p.desfazer()
    p.desfazer()
    expect(p.refazer()?.descricao).toBe('primeira')
    expect(p.refazer()?.descricao).toBe('segunda')
    expect(p.refazer()).toBeNull()
  })

  it('registrar com o cursor atrás do topo DESCARTA os passos à frente', () => {
    const p = new PilhaDeDesfazer()
    p.registrar(passo('A', 'B', 'primeira'))
    p.registrar(passo('B', 'C', 'segunda'))
    p.desfazer()                                  // cursor volta: 'segunda' está à frente
    expect(p.podeRefazer()).toBe(true)

    p.registrar(passo('B', 'X', 'nova'))          // edição nova a partir daqui
    expect(p.podeRefazer()).toBe(false)           // 'segunda' foi descartada
    expect(p.desfazer()?.descricao).toBe('nova')
    expect(p.desfazer()?.descricao).toBe('primeira')
  })

  it('desfazer tudo e refazer tudo devolve exatamente a sequência original — cinco passos', () => {
    const p = new PilhaDeDesfazer()
    const nomes = ['a', 'b', 'c', 'd', 'e']
    for (const n of nomes) p.registrar(passo(n, `${n}!`, n))

    const desfeitos: string[] = []
    for (let i = 0; i < 5; i++) desfeitos.push(p.desfazer()?.descricao ?? '?')
    expect(desfeitos).toEqual(['e', 'd', 'c', 'b', 'a'])

    const refeitos: string[] = []
    for (let i = 0; i < 5; i++) refeitos.push(p.refazer()?.descricao ?? '?')
    expect(refeitos).toEqual(nomes)
  })

  it('undo.ts não importa node:fs — a pilha decide, nunca grava', () => {
    const fonte = readFileSync(fileURLToPath(new URL('../../src/server/undo.ts', import.meta.url)), 'utf8')
    expect(fonte).not.toMatch(/from\s+['"]node:fs['"]/)
    expect(fonte).not.toMatch(/require\(['"]node:fs['"]\)/)
  })
})
