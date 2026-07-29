/**
 * Edição de texto no lugar. O elemento vira contenteditable durante a edição
 * e volta ao normal ao encerrar — o atributo NUNCA pode sobreviver, senão
 * ficaria no DOM da página do usuário (a mesma disciplina do feedback visual
 * de estilo em overlay.ts: o que é temporário tem que ser removível).
 */

/** Decide se um elemento pode entrar em edição de texto, e por quê não, quando não pode. */
export function podeEditarTexto(el: Element): { ok: true } | { ok: false; motivo: string } {
  if (!el.hasAttribute('data-zk-id')) {
    return { ok: false, motivo: 'Este elemento foi criado por JavaScript e não existe no arquivo.' }
  }
  if (el.children.length > 0) {
    return { ok: false, motivo: 'Este elemento contém outros elementos — editar o texto apagaria a estrutura interna.' }
  }
  return { ok: true }
}

/**
 * Liga o modo de edição no elemento. `Enter` (sem shift) confirma; `Escape`
 * restaura o texto original e cancela; perder o foco (blur) confirma — o
 * mesmo comportamento de "clicar fora fecha", comum em edição no lugar.
 * Devolve uma função `encerrar` que desliga tudo sem confirmar nem restaurar
 * (usada por quem chamou, se precisar abortar de fora).
 */
export function iniciarEdicao(el: HTMLElement, aoConfirmar: (texto: string) => void): () => void {
  const original = el.textContent ?? ''
  el.setAttribute('contenteditable', 'plaintext-only')
  el.focus()

  // Guardas de reentrância — necessárias porque `encerrar` tem vários
  // caminhos de entrada (Enter, Escape, blur, e o retorno da própria função
  // chamado de fora pelo overlay a qualquer momento) e, num browser real,
  // `el.removeAttribute('contenteditable')` dispara `blur` SINCRONAMENTE:
  // sem a guarda, o `blur` reentra em `encerrar`/`aoConfirmar` no meio da
  // própria execução de `encerrar`, e quem chamou originalmente ainda
  // completa o próprio envio ao voltar — dois `aoConfirmar` pro mesmo texto,
  // o segundo com o `sha` do arquivo já desatualizado.
  let encerrado = false
  let confirmado = false

  const confirmarUmaVez = (texto: string): void => {
    if (confirmado) return
    confirmado = true
    aoConfirmar(texto)
  }

  const encerrar = (): void => {
    if (encerrado) return
    encerrado = true
    // tira os listeners ANTES de mexer no atributo: `removeAttribute`
    // dispara `blur` na hora, e se o listener de blur ainda estivesse vivo
    // nesse instante ele reentraria aqui — a ordem importa mais que a
    // guarda em si, ambas as proteções são necessárias.
    el.removeEventListener('keydown', naTecla)
    el.removeEventListener('blur', noBlur)
    el.removeAttribute('contenteditable')
  }

  const naTecla = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()          // Enter confirma; sem isso quebraria linha
      e.stopPropagation()
      const texto = el.textContent ?? ''
      encerrar()
      if (texto !== original) confirmarUmaVez(texto)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      el.textContent = original   // restaura antes de encerrar
      encerrar()
    }
  }

  const noBlur = (): void => {
    const texto = el.textContent ?? ''
    encerrar()
    if (texto !== original) confirmarUmaVez(texto)
  }

  el.addEventListener('keydown', naTecla)
  el.addEventListener('blur', noBlur)
  return encerrar
}
