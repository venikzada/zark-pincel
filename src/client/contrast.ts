/**
 * Razão de contraste WCAG 2.x entre duas cores hex — usada para garantir que
 * o texto do botão principal (roxo neón + texto escuro, ver overlay.ts) é
 * legível de verdade, não só "parece escuro o bastante". Fórmula oficial:
 * https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio — luminância relativa de
 * cada cor, depois (mais claro + 0.05) / (mais escuro + 0.05).
 */

function canalLinear(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

/** Luminância relativa (0–1) de uma cor `#rrggbb`. */
export function luminanciaRelativa(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m || m[1] === undefined) throw new Error(`cor hex inválida: ${hex}`)
  const valor = m[1]
  const r = parseInt(valor.slice(0, 2), 16)
  const g = parseInt(valor.slice(2, 4), 16)
  const b = parseInt(valor.slice(4, 6), 16)
  return 0.2126 * canalLinear(r) + 0.7152 * canalLinear(g) + 0.0722 * canalLinear(b)
}

/** Razão de contraste (1–21) entre duas cores `#rrggbb`, na ordem que for. */
export function razaoDeContraste(hexA: string, hexB: string): number {
  const l1 = luminanciaRelativa(hexA)
  const l2 = luminanciaRelativa(hexB)
  const maisClaro = Math.max(l1, l2)
  const maisEscuro = Math.min(l1, l2)
  return (maisClaro + 0.05) / (maisEscuro + 0.05)
}
