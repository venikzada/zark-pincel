/**
 * Pilha de desfazer da SESSÃO. Guarda o conteúdo do arquivo antes e depois
 * de cada gravação — desfazer é regravar `antes`, refazer é regravar `depois`.
 *
 * Não importa `node:fs` de propósito: a pilha decide O QUE gravar, nunca
 * grava. Quem grava é `serve.ts`, pelo mesmo `writeAtomic` de todas as
 * outras edições — herdando trava de sha, reparse e atomicidade. Mesma
 * disciplina de `stamp.ts`, cuja ausência de `node:fs` é o que prova que o
 * carimbo nunca toca o disco.
 *
 * Vive só em memória: fechar o terminal zera. É a semântica certa — desfazer
 * é da sessão, e o histórico permanente é o git.
 */
export interface PassoDeEdicao {
  /** Conteúdo integral do arquivo ANTES da gravação. */
  antes: string
  /** Conteúdo integral do arquivo DEPOIS da gravação. */
  depois: string
  /** Frase curta para a barra mostrar: "font-size em .hero h1". */
  descricao: string
}

export class PilhaDeDesfazer {
  private readonly passos: PassoDeEdicao[] = []
  /** Quantos passos estão APLICADOS. Tudo de `cursor` para cima está desfeito. */
  private cursor = 0

  /**
   * Empilha uma gravação nova. Se o cursor está atrás do topo (o usuário
   * desfez e então editou de novo), os passos à frente são DESCARTADOS —
   * comportamento padrão de editor. A alternativa (árvore de histórico) não
   * se justifica aqui.
   */
  registrar(passo: PassoDeEdicao): void {
    this.passos.length = this.cursor
    this.passos.push(passo)
    this.cursor = this.passos.length
  }

  podeDesfazer(): boolean {
    return this.cursor > 0
  }

  podeRefazer(): boolean {
    return this.cursor < this.passos.length
  }

  /** Move o cursor para trás e devolve o passo que precisa ser DESFEITO (gravar `antes`). */
  desfazer(): PassoDeEdicao | null {
    if (!this.podeDesfazer()) return null
    this.cursor--
    return this.passos[this.cursor] ?? null
  }

  /** Move o cursor para frente e devolve o passo que precisa ser REFEITO (gravar `depois`). */
  refazer(): PassoDeEdicao | null {
    if (!this.podeRefazer()) return null
    const passo = this.passos[this.cursor] ?? null
    this.cursor++
    return passo
  }
}
