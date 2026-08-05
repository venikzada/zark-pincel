/**
 * Teclado do overlay: `ArrowUp`/`ArrowDown` ajustam o valor do elemento
 * selecionado. Funções puras, sem DOM nem estado — overlay.ts é quem liga
 * isto ao mesmo cálculo de passo que os botões A+/A- já usam (a mesma
 * escala de `clamp()`/valor simples de css-value.ts), pra não duplicar
 * lógica entre teclado e botão.
 */

/** Passo base em "unidades de computado" — o mesmo que os botões A+/A- somam/subtraem. */
export const PASSO_BASE = 2

/**
 * Fator do passo pela combinação de teclas: `Shift` dá passo GRANDE (10x),
 * `Alt` dá passo FINO (1/10). Quando os dois vêm juntos, `Alt` vence — é o
 * ajuste mais conservador entre os dois, então é a escolha mais segura numa
 * combinação que ninguém pediu de propósito.
 */
export function fatorDoPasso(t: { shiftKey: boolean; altKey: boolean }): number {
  if (t.altKey) return 0.1
  if (t.shiftKey) return 10
  return 1
}

/**
 * Delta a aplicar para a tecla pressionada, já com o fator de Shift/Alt —
 * `null` quando a tecla não é seta de ajuste (nada a fazer).
 */
export function deltaDaTecla(key: string, t: { shiftKey: boolean; altKey: boolean }): number | null {
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null
  const base = PASSO_BASE * fatorDoPasso(t)
  return key === 'ArrowUp' ? base : -base
}

/**
 * O alvo do evento está num campo de texto (input, textarea, ou dentro de um
 * contenteditable) — nunca sequestrar o teclado aqui. Cobre o caso do
 * elemento que ESTÁ, ele mesmo, em edição de texto (edit-text.ts liga
 * contenteditable nele) e o caso de qualquer campo de formulário da própria
 * página do usuário.
 */
export function estaDigitando(alvo: EventTarget | null): boolean {
  if (!(alvo instanceof Element)) return false
  if (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA') return true
  const editavel = alvo.closest('[contenteditable]')
  return editavel !== null && editavel.getAttribute('contenteditable') !== 'false'
}

/**
 * Decide se a combinação é desfazer, refazer, ou nenhum dos dois. Pura: não
 * toca DOM nem rede — quem liga isto ao WebSocket é bootstrap.ts, que é
 * também onde mora a guarda de `estaDigitando` (só lá existe o `target`).
 *
 * `key` é comparado em minúsculas porque o navegador manda `Z` (maiúsculo)
 * quando Shift está pressionado — comparar cru faria o Ctrl+Shift+Z nunca
 * casar.
 */
export function acaoDeDesfazer(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
): 'undo' | 'redo' | null {
  if (!e.ctrlKey && !e.metaKey) return null
  const k = e.key.toLowerCase()
  if (k === 'y') return 'redo'
  if (k !== 'z') return null
  return e.shiftKey ? 'redo' : 'undo'
}
