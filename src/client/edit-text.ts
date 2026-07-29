/**
 * Edição de texto no lugar. O elemento vira contenteditable durante a edição
 * e volta ao normal ao encerrar — o atributo NUNCA pode sobreviver, senão
 * ficaria no DOM da página do usuário (a mesma disciplina do feedback visual
 * de estilo em overlay.ts: o que é temporário tem que ser removível).
 */
import { sanitizeInlineHtml, TAGS_INLINE_PERMITIDAS } from '../shared/sanitize-html.js'

/**
 * Só filhos de formatação inline (`em`, `strong`, `b`, ...) sobrevivem à
 * edição — TODOS os títulos da landing têm `<em>` dentro (é assim que o
 * itálico laranja é feito), então recusar qualquer filho (a regra antiga)
 * bloqueava exatamente o que o usuário mais quer editar (C9, defeito 2).
 * Recursivo: um `<div>`/`<img>` alguns níveis abaixo de um `<em>` continua
 * barrado, não só o filho direto.
 */
function apenasInlinePermitido(el: Element): boolean {
  for (const filho of el.children) {
    if (!TAGS_INLINE_PERMITIDAS.has(filho.tagName.toLowerCase())) return false
    if (!apenasInlinePermitido(filho)) return false
  }
  return true
}

/** Decide se um elemento pode entrar em edição de texto, e por quê não, quando não pode. */
export function podeEditarTexto(el: Element): { ok: true } | { ok: false; motivo: string } {
  if (!el.hasAttribute('data-zk-id')) {
    return { ok: false, motivo: 'Este elemento foi criado por JavaScript e não existe no arquivo.' }
  }
  if (!apenasInlinePermitido(el)) {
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
 *
 * `aoConfirmar` recebe HTML (saneado pelo allowlist de `sanitizeInlineHtml`),
 * não texto puro — é o que permite preservar um `<em>` que só existia FORA
 * da parte editada. `contenteditable="plaintext-only"` (o valor de antes)
 * ACHATA a formatação assim que o modo liga — exatamente o que fazia o
 * `<em>` sumir (C9, defeito 2); `"true"` preserva a marcação existente
 * durante a edição, e o que sobra na saída passa pelo saneamento antes de
 * seguir pra fora.
 */
export function iniciarEdicao(el: HTMLElement, aoConfirmar: (html: string) => void): () => void {
  const original = el.innerHTML
  el.setAttribute('contenteditable', 'true')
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
      const html = el.innerHTML
      encerrar()
      if (html !== original) confirmarUmaVez(sanitizeInlineHtml(html))
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      el.innerHTML = original   // restaura antes de encerrar (repõe a marcação, não só o texto)
      encerrar()
    }
  }

  const noBlur = (): void => {
    const html = el.innerHTML
    encerrar()
    if (html !== original) confirmarUmaVez(sanitizeInlineHtml(html))
  }

  el.addEventListener('keydown', naTecla)
  el.addEventListener('blur', noBlur)
  return encerrar
}
