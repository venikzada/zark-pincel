/** Controles declarativos do grupo Espaçamento — mesma ideia de typography.ts. */
import type { Controle } from './typography.js'

export const ESPACAMENTO: Controle[] = [
  { prop: 'margin-top', rotulo: 'Margem topo', tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'margin-bottom', rotulo: 'Margem baixo', tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'padding', rotulo: 'Recheio', tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'gap', rotulo: 'Espaço entre', tipo: 'passo', passo: 4, unidade: 'px' },
  { prop: 'opacity', rotulo: 'Opacidade', tipo: 'passo', passo: 0.05 },
  { prop: 'border-radius', rotulo: 'Canto', tipo: 'passo', passo: 2, unidade: 'px' },
]
