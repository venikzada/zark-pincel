// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { podeEditarTexto, iniciarEdicao } from '../../src/client/edit-text.js'

describe('podeEditarTexto', () => {
  it('aceita elemento só com texto', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi</p>`
    expect(podeEditarTexto(document.getElementById('a')!)).toEqual({ ok: true })
  })

  it('recusa elemento com filhos elementares e explica', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi <b>forte</b></p>`
    const r = podeEditarTexto(document.getElementById('a')!)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.motivo).toMatch(/estrutura|filhos/i)
  })

  it('recusa elemento sem carimbo', () => {
    document.body.innerHTML = `<p id="a">oi</p>`
    expect(podeEditarTexto(document.getElementById('a')!).ok).toBe(false)
  })

  // e se tiver mais de um filho elementar? — dois <b>, não só um; a recusa
  // não pode depender de existir exatamente UM filho
  it('recusa elemento com VÁRIOS filhos elementares', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">a <b>b</b> c <i>d</i></p>`
    expect(podeEditarTexto(document.getElementById('a')!).ok).toBe(false)
  })

  it('aceita elemento vazio (sem texto nenhum)', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0"></p>`
    expect(podeEditarTexto(document.getElementById('a')!)).toEqual({ ok: true })
  })
})

describe('iniciarEdicao', () => {
  it('liga contenteditable e desliga ao encerrar', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi</p>`
    const el = document.getElementById('a') as HTMLElement
    const encerrar = iniciarEdicao(el, () => {})

    // happy-dom não implementa `isContentEditable` de verdade (fica sempre
    // `false`, independente do atributo) — a checagem real e portável é o
    // atributo em si. `plaintext-only` é a variante escolhida de propósito:
    // aceita edição mas recusa colar HTML rico dentro do elemento do autor.
    expect(el.getAttribute('contenteditable')).toBe('plaintext-only')
    encerrar()
    expect(el.hasAttribute('contenteditable')).toBe(false)
  })

  it('confirma no Enter com o texto novo, e não deixa o Enter quebrar linha', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    const aoConfirmar = vi.fn()
    iniciarEdicao(el, aoConfirmar)

    el.textContent = 'depois'
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    el.dispatchEvent(ev)

    expect(aoConfirmar).toHaveBeenCalledWith('depois')
    expect(ev.defaultPrevented).toBe(true)
  })

  it('Escape cancela e restaura o texto original', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    const aoConfirmar = vi.fn()
    iniciarEdicao(el, aoConfirmar)

    el.textContent = 'rascunho'
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

    expect(aoConfirmar).not.toHaveBeenCalled()
    expect(el.textContent).toBe('antes')
  })

  it('não deixa o contenteditable sobreviver ao cancelamento', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    iniciarEdicao(el, () => {})
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(el.hasAttribute('contenteditable')).toBe(false)
  })

  it('blur confirma com o texto novo', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    const aoConfirmar = vi.fn()
    iniciarEdicao(el, aoConfirmar)

    el.textContent = 'editado no blur'
    el.dispatchEvent(new FocusEvent('blur'))

    expect(aoConfirmar).toHaveBeenCalledWith('editado no blur')
  })

  it('não deixa o contenteditable sobreviver ao blur', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
    const el = document.getElementById('a') as HTMLElement
    iniciarEdicao(el, () => {})
    el.dispatchEvent(new FocusEvent('blur'))
    expect(el.hasAttribute('contenteditable')).toBe(false)
  })

  it('texto sem mudança nenhuma não chama aoConfirmar (Enter em cima do mesmo texto)', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">igual</p>`
    const el = document.getElementById('a') as HTMLElement
    const aoConfirmar = vi.fn()
    iniciarEdicao(el, aoConfirmar)
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(aoConfirmar).not.toHaveBeenCalled()
  })

  // ── reentrância: bug C7 (envio duplo) ────────────────────────────────────
  //
  // happy-dom NÃO dispara `blur` sincronamente quando `removeAttribute`
  // remove `contenteditable` — um Chrome real dispara. É exatamente essa
  // diferença que escondia o bug: no Chrome real, `encerrar()` (na ordem
  // antiga, `removeAttribute` antes de tirar os listeners) disparava `blur`
  // NO MEIO da própria execução, o listener de blur ainda estava vivo,
  // `noBlur` rodava por inteiro (inclusive chamando `aoConfirmar`), e depois
  // o `naTecla` original ainda chamava `aoConfirmar` de novo — dois envios,
  // o segundo com o `sha` velho, virando `conflict` no servidor.
  //
  // Os testes abaixo simulam esse `blur` síncrono manualmente, envelopando
  // `removeAttribute` pra disparar o evento de verdade — reproduz fielmente
  // o comportamento do Chrome real sem precisar de CDP.
  describe('reentrância (blur síncrono dentro de removeAttribute, como no Chrome real)', () => {
    /** Faz `el.removeAttribute('contenteditable')` disparar `blur` SINCRONAMENTE, como um browser real faz ao perder a editabilidade. */
    function simularBlurSincrono(el: HTMLElement): void {
      const removerOriginal = el.removeAttribute.bind(el)
      el.removeAttribute = (nome: string): void => {
        removerOriginal(nome)
        if (nome === 'contenteditable') el.dispatchEvent(new FocusEvent('blur'))
      }
    }

    it('Enter com blur reentrante: aoConfirmar é chamado EXATAMENTE 1 vez', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)
      simularBlurSincrono(el)

      el.textContent = 'texto novo via enter reentrante'
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledTimes(1)
      expect(aoConfirmar).toHaveBeenCalledWith('texto novo via enter reentrante')
    })

    it('Enter puro (sem reentrância): 1 chamada', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)

      el.textContent = 'depois'
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledTimes(1)
    })

    it('blur sem Enter: 1 chamada', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)

      el.textContent = 'editado no blur'
      el.dispatchEvent(new FocusEvent('blur'))

      expect(aoConfirmar).toHaveBeenCalledTimes(1)
    })

    it('Escape: 0 chamadas', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)

      el.textContent = 'rascunho'
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledTimes(0)
    })

    it('encerrar() externo chamado depois do Enter: ainda 1 chamada no total', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      const encerrar = iniciarEdicao(el, aoConfirmar)

      el.textContent = 'depois'
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      // o overlay pode chamar o `encerrar` devolvido a qualquer momento,
      // inclusive depois que a edição já terminou sozinha (Enter já rodou)
      encerrar()

      expect(aoConfirmar).toHaveBeenCalledTimes(1)
    })

    it('idempotência: chamar encerrar() duas vezes seguidas não estoura e não confirma de novo', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      const encerrar = iniciarEdicao(el, aoConfirmar)

      expect(() => {
        encerrar()
        encerrar()
      }).not.toThrow()
      expect(aoConfirmar).not.toHaveBeenCalled()
      expect(el.hasAttribute('contenteditable')).toBe(false)
    })

    it('contenteditable não sobrevive ao Enter (nem mesmo com blur reentrante)', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">antes</p>`
      const el = document.getElementById('a') as HTMLElement
      iniciarEdicao(el, () => {})
      simularBlurSincrono(el)

      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(el.hasAttribute('contenteditable')).toBe(false)
    })
  })
})
