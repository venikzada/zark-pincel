// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { podeEditarTexto, iniciarEdicao } from '../../src/client/edit-text.js'

describe('podeEditarTexto', () => {
  it('aceita elemento só com texto', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi</p>`
    expect(podeEditarTexto(document.getElementById('a')!)).toEqual({ ok: true })
  })

  // C9 (defeito 2): <b>/<strong>/<em>... são formatação INLINE permitida —
  // é assim que o itálico laranja da landing é feito. A recusa é só pra
  // estrutura que a edição de texto realmente destruiria (bloco, mídia).
  it('recusa elemento com filho de BLOCO e explica', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi <div>bloco</div></p>`
    const r = podeEditarTexto(document.getElementById('a')!)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.motivo).toMatch(/estrutura|filhos/i)
  })

  it('aceita elemento com filho INLINE permitido (o caso real: <em> dentro do título)', () => {
    document.body.innerHTML = `<h2 id="a" data-zk-id="0">Prompt genérico gera <em>foto genérica</em>.</h2>`
    expect(podeEditarTexto(document.getElementById('a')!)).toEqual({ ok: true })
  })

  it('recusa elemento sem carimbo', () => {
    document.body.innerHTML = `<p id="a">oi</p>`
    expect(podeEditarTexto(document.getElementById('a')!).ok).toBe(false)
  })

  // e se tiver mais de um filho inline? — dois (<b> e <i>), não só um; a
  // aceitação não pode depender de existir exatamente UM filho
  it('aceita elemento com VÁRIOS filhos inline permitidos', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">a <b>b</b> c <i>d</i></p>`
    expect(podeEditarTexto(document.getElementById('a')!).ok).toBe(true)
  })

  // e se o filho não-inline estiver ANINHADO dentro de um inline permitido,
  // não como filho direto? — continua barrado (a checagem é recursiva)
  it('recusa <img> aninhado dentro de um <em> (não só filho direto)', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi <em><img src="x.png"></em></p>`
    const r = podeEditarTexto(document.getElementById('a')!)
    expect(r.ok).toBe(false)
  })

  it('recusa elemento com <img> direto', () => {
    document.body.innerHTML = `<p id="a" data-zk-id="0">oi <img src="x.png"></p>`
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
    // atributo em si. `"true"` (não `plaintext-only`) é a variante escolhida
    // de propósito: `plaintext-only` ACHATA a formatação já existente assim
    // que liga (o que fazia um `<em>` sumir — C9, defeito 2); `"true"`
    // preserva o `<em>` durante a edição, e a saída passa por
    // `sanitizeInlineHtml` antes de sair (ver `naTecla`/`noBlur` abaixo).
    expect(el.getAttribute('contenteditable')).toBe('true')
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

  // ── C9 (defeito 2): a estrutura interna (<em>, <strong>...) sobrevive ────
  describe('estrutura interna preservada (C9, defeito 2)', () => {
    it('editar o texto de FORA do <em> preserva o <em> e o conteúdo dele', () => {
      document.body.innerHTML =
        `<h2 id="a" data-zk-id="0">Prompt genérico gera <em>foto genérica</em>.</h2>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)

      // edita só o texto ANTES do <em> — o próprio <em> nunca é tocado
      const primeiroNo = el.firstChild!
      primeiroNo.textContent = 'Prompt ruim gera '
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledWith('Prompt ruim gera <em>foto genérica</em>.')
    })

    it('editar o texto DENTRO do <em> altera só ele — o texto de fora fica igual', () => {
      document.body.innerHTML =
        `<h2 id="a" data-zk-id="0">Prompt genérico gera <em>foto genérica</em>.</h2>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)

      el.querySelector('em')!.textContent = 'foto incrível'
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledWith('Prompt genérico gera <em>foto incrível</em>.')
    })

    it('colar/inserir <script>alert(1)</script> não injeta script — vira texto saneado', () => {
      document.body.innerHTML = `<p id="a" data-zk-id="0">oi</p>`
      const el = document.getElementById('a') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(el, aoConfirmar)

      el.innerHTML = 'oi <script>alert(1)</script>'
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledTimes(1)
      const [html] = aoConfirmar.mock.calls[0] as [string]
      expect(html).not.toContain('<script>')
      expect(html).toContain('&lt;script&gt;')
    })

    // e se tiver mais de um <h2> na página? — editar o do MEIO muda só ele
    it('três <h2> irmãos, cada um com <em>: editar o do meio muda só ele', () => {
      document.body.innerHTML = `
        <h2 id="h1" data-zk-id="0">Um <em>primeiro</em>.</h2>
        <h2 id="h2" data-zk-id="1">Dois <em>segundo</em>.</h2>
        <h2 id="h3" data-zk-id="2">Três <em>terceiro</em>.</h2>`
      const meio = document.getElementById('h2') as HTMLElement
      const aoConfirmar = vi.fn()
      iniciarEdicao(meio, aoConfirmar)

      meio.firstChild!.textContent = 'Dois mudou '
      meio.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

      expect(aoConfirmar).toHaveBeenCalledWith('Dois mudou <em>segundo</em>.')
      // os outros dois continuam intactos — iniciarEdicao só tocou o `meio`
      expect(document.getElementById('h1')!.innerHTML).toBe('Um <em>primeiro</em>.')
      expect(document.getElementById('h3')!.innerHTML).toBe('Três <em>terceiro</em>.')
    })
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
