/** Controles declarativos do grupo Espaçamento — mesma ideia de typography.ts. */
import type { Controle } from './typography.js'

export const ESPACAMENTO: Controle[] = [
  { prop: 'margin-top', rotulo: 'Margem topo', tipo: 'passo', passo: 4, unidade: 'px', faixa: { min: -100, max: 200, step: 2 } },
  { prop: 'margin-bottom', rotulo: 'Margem baixo', tipo: 'passo', passo: 4, unidade: 'px', faixa: { min: -100, max: 200, step: 2 } },
  { prop: 'padding', rotulo: 'Recheio', tipo: 'passo', passo: 4, unidade: 'px', faixa: { min: 0, max: 200, step: 2 } },
  { prop: 'gap', rotulo: 'Espaço entre', tipo: 'passo', passo: 4, unidade: 'px', faixa: { min: 0, max: 200, step: 2 } },
  { prop: 'opacity', rotulo: 'Opacidade', tipo: 'passo', passo: 0.05, faixa: { min: 0, max: 1, step: 0.01 } },
  { prop: 'border-radius', rotulo: 'Canto', tipo: 'passo', passo: 2, unidade: 'px', faixa: { min: 0, max: 100, step: 1 } },
]
