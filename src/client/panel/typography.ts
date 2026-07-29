/**
 * Controles DECLARATIVOS do grupo Tipografia — dados, não uma cadeia de
 * `if`. `panel/index.ts` lê este array e monta a UI genérica a partir dele;
 * acrescentar uma propriedade nova é acrescentar uma linha aqui, não
 * escrever um `if` novo no motor do painel.
 */

export interface Controle {
  prop: string
  rotulo: string
  tipo: 'passo' | 'opcoes' | 'texto'
  /** Incremento aplicado por clique, na notação do autor (ver `stepDeclaredValue`). Só para `tipo: 'passo'`. */
  passo?: number
  /** Unidade usada quando NÃO há valor declarado ainda (o controle precisa nascer com alguma). Só para `tipo: 'passo'`. */
  unidade?: string
  /** Valores fechados que o controle aceita. Só para `tipo: 'opcoes'`. */
  opcoes?: string[]
}

export const TIPOGRAFIA: Controle[] = [
  { prop: 'font-size', rotulo: 'Tamanho', tipo: 'passo', passo: 1 },
  { prop: 'font-weight', rotulo: 'Peso', tipo: 'opcoes', opcoes: ['300', '400', '500', '600', '700'] },
  { prop: 'line-height', rotulo: 'Entrelinha', tipo: 'passo', passo: 0.05 },
  { prop: 'letter-spacing', rotulo: 'Kerning', tipo: 'passo', passo: 0.005, unidade: 'em' },
  { prop: 'text-align', rotulo: 'Alinhar', tipo: 'opcoes', opcoes: ['left', 'center', 'right'] },
  { prop: 'text-transform', rotulo: 'Caixa', tipo: 'opcoes', opcoes: ['none', 'uppercase', 'capitalize'] },
]
