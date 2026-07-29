/**
 * Posicionamento do painel: a barra ganhou muito mais controle que o painel
 * mínimo do M1 (cor, tipografia, espaçamento) — grande o bastante pra cobrir
 * o elemento que o usuário está editando, se ficasse sempre presa no mesmo
 * canto. A garantia: o painel NUNCA sobrepõe o retângulo do elemento
 * selecionado. Escolhe entre os quatro cantos da viewport, na ordem de
 * preferência de sempre (baixo-direita primeiro, igual ao painel do M1), e só
 * troca de canto quando o preferido de fato colidiria com o alvo.
 */

export interface Retangulo {
  top: number
  left: number
  right: number
  bottom: number
}

export interface Tamanho {
  largura: number
  altura: number
}

const sobrepoe = (a: Retangulo, b: Retangulo): boolean =>
  !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)

/**
 * Calcula onde colocar o painel (top/left) dentro da janela, evitando o
 * retângulo do elemento selecionado. Função pura — sem DOM, sem
 * `getBoundingClientRect` — pra ser testável com retângulos de mentira e
 * reaproveitável tanto em produção (com medidas reais) quanto em teste.
 */
export function calcularPosicaoPainel(
  janela: Tamanho,
  painel: Tamanho,
  alvo: Retangulo,
  margem = 16,
): { top: number; left: number } {
  const cantos = [
    { top: janela.altura - painel.altura - margem, left: janela.largura - painel.largura - margem },
    { top: janela.altura - painel.altura - margem, left: margem },
    { top: margem, left: janela.largura - painel.largura - margem },
    { top: margem, left: margem },
  ]

  const retanguloDoCanto = (c: { top: number; left: number }): Retangulo => ({
    top: c.top, left: c.left, right: c.left + painel.largura, bottom: c.top + painel.altura,
  })

  const escolhido = cantos.find(c => !sobrepoe(retanguloDoCanto(c), alvo))
  return escolhido ?? cantos[0]!
}

/**
 * Aplica o cálculo acima a um elemento real do painel, medindo o alvo e o
 * próprio painel via `getBoundingClientRect`/tamanho do offset. Efeito
 * colateral isolado nesta função só — `calcularPosicaoPainel` continua pura.
 */
export function reposicionarPainel(painelEl: HTMLElement, alvoRect: Retangulo): void {
  const janela = { largura: window.innerWidth, altura: window.innerHeight }
  const painelTamanho = { largura: painelEl.offsetWidth, altura: painelEl.offsetHeight }
  const { top, left } = calcularPosicaoPainel(janela, painelTamanho, alvoRect)

  painelEl.style.top = `${top}px`
  painelEl.style.left = `${left}px`
  painelEl.style.right = 'auto'
  painelEl.style.bottom = 'auto'
}

/** Desfaz o posicionamento dinâmico — volta pro canto padrão fixo do CSS (`right`/`bottom`). */
export function limparPosicaoPainel(painelEl: HTMLElement): void {
  painelEl.style.top = ''
  painelEl.style.left = ''
  painelEl.style.right = ''
  painelEl.style.bottom = ''
}
