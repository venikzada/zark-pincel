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

/** Área (em px²) da interseção entre dois retângulos — 0 quando não se tocam. */
const areaDeSobreposicao = (a: Retangulo, b: Retangulo): number => {
  const largura = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const altura = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return largura * altura
}

/**
 * Calcula onde colocar o painel (top/left) dentro da janela, evitando o
 * retângulo do elemento selecionado. Função pura — sem DOM, sem
 * `getBoundingClientRect` — pra ser testável com retângulos de mentira e
 * reaproveitável tanto em produção (com medidas reais) quanto em teste.
 *
 * Limite honesto: quando o alvo é grande demais (ocupa quase a viewport
 * inteira), NENHUM dos quatro cantos escapa dele por completo — nesse caso,
 * em vez de fingir que resolveu caindo sempre no canto padrão, escolhe o
 * canto de MENOR área de sobreposição. `reposicionarPainel` usa essa mesma
 * geometria pra decidir se a barra fica translúcida.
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

  const livre = cantos.find(c => !sobrepoe(retanguloDoCanto(c), alvo))
  if (livre) return livre

  // Nenhum canto livre: escolhe o de menor sobreposição em vez do padrão fixo.
  return cantos.reduce((melhor, atual) =>
    areaDeSobreposicao(retanguloDoCanto(atual), alvo) < areaDeSobreposicao(retanguloDoCanto(melhor), alvo)
      ? atual
      : melhor,
  )
}

/** Classe que marca a barra como translúcida — ver comentário em `reposicionarPainel`. */
export const CLASSE_PAINEL_COBRINDO = 'zk-cobrindo'

/**
 * Aplica o cálculo acima a um elemento real do painel, medindo o alvo e o
 * próprio painel via `getBoundingClientRect`/tamanho do offset. Efeito
 * colateral isolado nesta função só — `calcularPosicaoPainel` continua pura.
 *
 * Quando o alvo é grande demais e `calcularPosicaoPainel` não achou canto
 * livre (limite honesto: nenhuma posição escapa por completo), a barra
 * ganha `CLASSE_PAINEL_COBRINDO` — o CSS (`overlay.ts`) reduz a opacidade
 * dela nesse estado e restaura ao passar o mouse por cima (`:hover`), pra
 * reduzir a interferência sem fingir que a sobreposição não existe.
 *
 * FIXA a `width` medida em pixel antes de mexer em `left`/`right` — sem
 * isso, o `.painel` (que não declara `width` no CSS, só `min-width`) calcula
 * a própria largura por shrink-to-fit contra o espaço disponível a partir de
 * `left`; mudar `left` muda esse espaço disponível, o que pode mudar a
 * largura (o texto do diálogo de N elementos quebra linha diferente), o que
 * dispara o `ResizeObserver` de novo, que reposiciona nesse novo `left`, que
 * muda a largura de novo — um LOOP de reflow real, medido via
 * `getBoundingClientRect` sucessivo durante o diagnóstico deste defeito (a
 * largura oscilava entre ~320px e ~400px a cada frame). Fixando a largura no
 * valor já medido, a posição para de influenciar o próprio tamanho da barra
 * — some a causa do loop, não só o sintoma.
 */
export function reposicionarPainel(painelEl: HTMLElement, alvoRect: Retangulo): void {
  const janela = { largura: window.innerWidth, altura: window.innerHeight }
  const painelTamanho = { largura: painelEl.offsetWidth, altura: painelEl.offsetHeight }
  painelEl.style.width = `${painelTamanho.largura}px`

  const { top, left } = calcularPosicaoPainel(janela, painelTamanho, alvoRect)

  painelEl.style.top = `${top}px`
  painelEl.style.left = `${left}px`
  painelEl.style.right = 'auto'
  painelEl.style.bottom = 'auto'

  const painelRect: Retangulo = {
    top, left, right: left + painelTamanho.largura, bottom: top + painelTamanho.altura,
  }
  painelEl.classList.toggle(CLASSE_PAINEL_COBRINDO, sobrepoe(painelRect, alvoRect))
}

/** Desfaz o posicionamento dinâmico — volta pro canto padrão fixo do CSS (`right`/`bottom`), inclusive a `width` fixada por `reposicionarPainel`. */
export function limparPosicaoPainel(painelEl: HTMLElement): void {
  painelEl.style.top = ''
  painelEl.style.left = ''
  painelEl.style.right = ''
  painelEl.style.bottom = ''
  painelEl.style.width = ''
  painelEl.classList.remove(CLASSE_PAINEL_COBRINDO)
}

/**
 * Liga o reposicionamento automático da barra: toda vez que o TAMANHO dela
 * muda — abrir/fechar um `<details>` da barra de ferramentas muda a altura
 * sem trocar o elemento selecionado — a posição é recalculada contra o
 * retângulo ATUAL do alvo (medido de novo a cada disparo, nunca reaproveitado
 * de uma renderização anterior). Também reage a resize/scroll da janela,
 * porque o retângulo do alvo muda com os dois. `ResizeObserver` em vez de
 * um listener de transição/animação porque é o único sinal nativo que
 * dispara exatamente quando o TAMANHO do elemento observado muda — sem
 * polling, sem reagir a mudanças que não afetam a geometria.
 *
 * `alvoRectAtual` é uma função (não um `Retangulo` fixo) porque quem chama
 * pode ter trocado de seleção entre a última renderização e o disparo do
 * observer — devolvendo `null` quando não há mais alvo, o reposicionamento
 * é pulado em vez de aplicado sobre um retângulo velho.
 *
 * Devolve uma função de limpeza — desliga o observer e os listeners de
 * janela (chamada em `destroy()` do overlay).
 */
export function observarRedimensionamentoPainel(
  painelEl: HTMLElement,
  alvoRectAtual: () => Retangulo | null,
): () => void {
  const reposicionarSePreciso = (): void => {
    const rect = alvoRectAtual()
    if (rect) reposicionarPainel(painelEl, rect)
  }

  const observer = new ResizeObserver(reposicionarSePreciso)
  observer.observe(painelEl)
  window.addEventListener('resize', reposicionarSePreciso)
  // capture:true — rolagem pode acontecer num container interno com scroll
  // próprio (não só na janela), e só borbulha pra `window` com capture.
  window.addEventListener('scroll', reposicionarSePreciso, true)

  return () => {
    observer.disconnect()
    window.removeEventListener('resize', reposicionarSePreciso)
    window.removeEventListener('scroll', reposicionarSePreciso, true)
  }
}
