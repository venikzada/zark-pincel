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
/** Um dos arquivos que a gravação tocou, com o antes e o depois INTEGRAIS dele. */
export interface ArquivoDoPasso {
  /** Caminho absoluto do arquivo. */
  arquivo: string
  /** Conteúdo integral do arquivo ANTES da gravação. */
  antes: string
  /** Conteúdo integral do arquivo DEPOIS da gravação. */
  depois: string
}

export interface PassoDeEdicao {
  /**
   * TODOS os arquivos que a edição tocou — nunca só o HTML. Uma edição pode
   * cair inteira num `.css` externo (o caso normal de um projeto com design
   * system em arquivo separado) ou tocar dois arquivos de uma vez (a classe
   * modificadora do "só este" nasce no `.css` e a classe entra no HTML).
   * Guardar só o HTML fazia o desfazer regravar um arquivo idêntico e
   * responder `undo-ok` sem ter desfeito nada — a ferramenta mentindo sobre
   * ter mexido no disco, que é a classe de defeito que este produto existe
   * para eliminar.
   */
  arquivos: ArquivoDoPasso[]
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
