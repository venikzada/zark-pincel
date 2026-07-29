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

  const encerrar = (): void => {
    el.removeAttribute('contenteditable')
    el.removeEventListener('keydown', naTecla)
    el.removeEventListener('blur', noBlur)
  }

  const naTecla = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()          // Enter confirma; sem isso quebraria linha
      e.stopPropagation()
      const texto = el.textContent ?? ''
      encerrar()
      if (texto !== original) aoConfirmar(texto)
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
    if (texto !== original) aoConfirmar(texto)
  }

  el.addEventListener('keydown', naTecla)
  el.addEventListener('blur', noBlur)
  return encerrar
}
