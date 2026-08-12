import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import postcss from 'postcss'
import { blocosDeStyle } from './load.js'

export class ShaConflictError extends Error {
  readonly code = 409
  /**
   * Arquivos que `writeAllAtomic` já tinha gravado no disco quando este erro
   * foi lançado — vazio no caso comum (conflito na fase 1, antes de
   * qualquer gravação). Quando não está vazio, o chamador está diante de um
   * estado parcial de verdade: ver o comentário em `writeAllAtomic`.
   */
  readonly arquivosGravados: string[]
  constructor(message = 'o arquivo mudou no disco desde que foi carregado', arquivosGravados: string[] = []) {
    const sufixo = arquivosGravados.length > 0
      ? ` — arquivos já gravados antes desta falha: ${arquivosGravados.join(', ')}`
      : ''
    super(message + sufixo)
    this.name = 'ShaConflictError'
    this.arquivosGravados = arquivosGravados
  }
}

export class CssRegressionError extends Error {
  constructor(cause: string) {
    super(`o CSS resultante não reparseia: ${cause}`)
    this.name = 'CssRegressionError'
  }
}

/**
 * O sha do conteúdo — a MESMA função que a trava de `writeAtomic` usa.
 * Exportada (em vez de reimplementada em serve.ts) porque o desfazer precisa
 * derivar o sha esperado do próprio passo: duas implementações do mesmo hash
 * poderiam divergir, e é justamente a igualdade entre elas que segura o
 * trabalho de outro agente.
 */
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

/**
 * Remove o temporário sem deixar uma falha de limpeza mascarar o erro
 * original que está subindo (endurecimento pedido na revisão: um `unlinkSync`
 * que falhe aqui não pode substituir a causa real do erro).
 */
const cleanupTmp = (tmp: string): void => {
  try {
    if (existsSync(tmp)) unlinkSync(tmp)
  } catch {
    /* ignorado de propósito — a exceção original prevalece */
  }
}

/**
 * Lança `CssRegressionError` se o CSS produzido por `obterCss` não reparseia
 * — o `try` envolve a própria extração (não só o `postcss.parse` final)
 * porque extrair o CSS de um HTML pode falhar antes de chegar ao parse, e
 * essa exceção precisa da mesma tradução para `CssRegressionError`.
 */
function validarCssReparseia(obterCss: () => string[]): void {
  try {
    for (const css of obterCss()) postcss.parse(css)
  } catch (e) {
    throw new CssRegressionError(e instanceof Error ? e.message : String(e))
  }
}

/**
 * O CSS a validar em `conteudo`: o HTML do documento tem seu CSS nos blocos
 * `<style>`, e cada bloco é validado por si — um `}` a mais num bloco não pode
 * ser cancelado por um `{` a menos noutro. Zero blocos é resultado LEGÍTIMO:
 * um HTML cujo CSS mora todo em folha externa não tem nada a validar aqui.
 * Qualquer outro arquivo do documento é uma FOLHA, e uma folha já É o CSS — o
 * arquivo inteiro.
 *
 * Quem decide é `ehHtml` (identidade do arquivo, dita por quem montou a
 * gravação), nunca a extensão do nome. A descoberta aceita qualquer
 * `<link rel="stylesheet">` local, sem olhar extensão — `href="assets/estilo"`
 * e `href="tema.scss"` são folhas tão editáveis quanto um `.css`. Decidir por
 * `.endsWith('.css')` mandava essas folhas para o extrator de `<style>`, que
 * não acha bloco nenhum em CSS puro, devolve lista vazia e NÃO VALIDA NADA: a
 * rede do `CssRegressionError` sumia em silêncio justamente nos arquivos em
 * que ninguém ia perceber.
 */
function cssParaValidar(a: ArquivoParaGravar): string[] {
  return a.ehHtml ? blocosDeStyle(a.conteudo) : [a.conteudo]
}

/**
 * Grava o conteúdo se e somente se:
 *  1. o arquivo no disco ainda tem o sha esperado — conferido DUAS vezes: na
 *     entrada, e de novo imediatamente antes do rename. A segunda conferência
 *     reduz a janela TOCTOU (alguém, ex. o Claude Code, escrevendo no mesmo
 *     arquivo entre a entrada e a gravação) ao mínimo possível sem lock de
 *     arquivo: o intervalo entre duas chamadas síncronas consecutivas; e
 *  2. o CSS do conteúdo novo reparseia sem erro.
 * A escrita é atômica: temporário com nome único + rename.
 */
export function writeAtomic(
  file: string,
  content: string,
  expectedSha: string,
  ehHtml: boolean,
): { sha: string } {
  const atual = readFileSync(file, 'utf8')
  if (sha256(atual) !== expectedSha) throw new ShaConflictError()

  validarCssReparseia(() => cssParaValidar({ arquivo: file, conteudo: content, shaEsperado: expectedSha, ehHtml }))

  // Sufixo único (pid + bytes aleatórios): duas instâncias do ZARK Pincel
  // escrevendo o mesmo arquivo não colidem no mesmo caminho temporário.
  const tmp = `${file}.zk-tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmp, content, 'utf8')

    // Reconferência imediatamente antes do rename — ver nota acima sobre a
    // janela TOCTOU.
    const aindaAtual = readFileSync(file, 'utf8')
    if (sha256(aindaAtual) !== expectedSha) throw new ShaConflictError()

    renameSync(tmp, file)
  } catch (e) {
    cleanupTmp(tmp)
    throw e
  }

  return { sha: sha256(content) }
}

export interface ArquivoParaGravar {
  arquivo: string
  conteudo: string
  shaEsperado: string
  /**
   * Este arquivo é o HTML do documento (e não uma folha de estilo). Decide
   * COMO o conteúdo novo é validado — ver `cssParaValidar`. É identidade, não
   * palpite sobre o nome: quem monta a gravação sabe qual dos arquivos é o
   * HTML (`ctx.arquivoHtml`) e qual é folha (`ctx.fontes`).
   */
  ehHtml: boolean
}

/**
 * Grava vários arquivos como uma unidade: todos ou nenhum. Meia edição
 * aplicada é pior que edição nenhuma — uma edição pode tocar dois arquivos
 * (ex.: uma regra na folha externa e outra no `<style>`), e se o segundo
 * falhar depois de o primeiro já ter sido gravado, o projeto do usuário fica
 * num estado que nem ele nem o desfazer (que guarda um arquivo por passo)
 * sabem descrever.
 *
 * Por isso as duas conferências — sha de TODOS e CSS de TODOS — acontecem
 * ANTES de qualquer gravação. Só depois disso a segunda passada grava um por
 * um, cada gravação reconferindo o PRÓPRIO sha imediatamente antes do seu
 * `rename` (a mesma janela TOCTOU que `writeAtomic` fecha, agora por
 * arquivo).
 */
export function writeAllAtomic(arquivos: ArquivoParaGravar[]): Map<string, string> {
  // Passada 1: shas — nenhuma gravação ainda aconteceu neste ponto, então um
  // conflito aqui não deixa nenhum arquivo tocado.
  for (const a of arquivos) {
    const atual = readFileSync(a.arquivo, 'utf8')
    if (sha256(atual) !== a.shaEsperado) {
      throw new ShaConflictError(`o arquivo ${a.arquivo} mudou no disco desde que foi carregado`)
    }
  }

  // Passada 2: CSS de todos — só depois de confirmar que TODOS os arquivos
  // ainda estão no estado esperado é que vale a pena parsear o conteúdo novo.
  for (const a of arquivos) {
    validarCssReparseia(() => cssParaValidar(a))
  }

  // Passada 3: grava um por um. Se qualquer gravação falhar (reconferência de
  // sha, erro de disco), os temporários já criados são limpos e o erro sobe —
  // os arquivos anteriores desta passada já foram gravados de verdade (o
  // "todos" já foi garantido pelas duas passadas acima; esta passada só
  // executa quando não há mais como falhar por sha/CSS de nenhum deles,
  // exceto uma mudança de última hora no disco, que a reconferência abaixo
  // ainda pega).
  //
  // Essa reconferência é POR ARQUIVO, não do lote inteiro — e é exatamente
  // por isso que ela pode falhar DEPOIS de um `rename` anterior já ter
  // acontecido: a janela entre a passada 1 (que validou o sha de TODOS) e o
  // `rename` de um arquivo específico ainda existe, só é curta (milissegundos,
  // não a chamada inteira). O caso de uso declarado desta ferramenta — um
  // agente de IA escrevendo na mesma pasta enquanto o editor está aberto — é
  // exatamente o que preenche essa janela.
  //
  // Deliberadamente NÃO revertemos o(s) `rename`(s) já feitos quando um
  // arquivo seguinte falha: reversão tem os próprios modos de falha (o
  // `rename` de volta também pode ser vítima da mesma corrida), e para uma
  // janela de milissegundos isso é mais máquina do que o ganho justifica. Em
  // vez de fingir atomicidade que não existe, o estado parcial vira
  // CONHECIDO: `ShaConflictError.arquivosGravados` carrega a lista de quem já
  // foi para o disco antes da falha, para quem pega o erro não ficar às
  // cegas sobre o que já mudou.
  const resultado = new Map<string, string>()
  for (const a of arquivos) {
    const tmp = `${a.arquivo}.zk-tmp-${process.pid}-${randomBytes(4).toString('hex')}`
    try {
      writeFileSync(tmp, a.conteudo, 'utf8')

      const aindaAtual = readFileSync(a.arquivo, 'utf8')
      if (sha256(aindaAtual) !== a.shaEsperado) {
        throw new ShaConflictError(
          `o arquivo ${a.arquivo} mudou no disco desde que foi carregado`,
          [...resultado.keys()],
        )
      }

      renameSync(tmp, a.arquivo)
    } catch (e) {
      cleanupTmp(tmp)
      throw e
    }
    resultado.set(a.arquivo, sha256(a.conteudo))
  }

  return resultado
}
