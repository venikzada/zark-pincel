import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import * as CSSselect from 'css-select'

/**
 * Forma mínima de `<style>`/`<link>` como o parse5 (via
 * parse5-htmlparser2-tree-adapter) entrega — mesmo padrão de `zkid.ts`:
 * atributos já resolvidos (`attribs`) e localização de origem do parse5.
 */
/**
 * Forma mínima "um nó com pai" — o bastante para caminhar até a raiz. Existe
 * separada de `NoDeFolha` porque `load.ts` tem a própria forma de `<style>` e
 * precisa da MESMA pergunta ("estou dentro de um `<svg>`?") sem duplicar a
 * resposta.
 */
export interface NoComPai {
  name?: string
  parent?: NoComPai | null
}

interface NoDeFolha extends NoComPai {
  name: string
  attribs?: Record<string, string>
  sourceCodeLocation?: {
    startTag: { startOffset: number; endOffset: number }
    endTag?: { startOffset: number }
  }
}

/**
 * O `<style>` está DENTRO de um `<svg>`. SVG exportado do Figma/Illustrator
 * carrega o próprio `<style>` com as classes do desenho, e ele costuma ser o
 * ÚLTIMO do documento em ordem — exatamente o critério que escolhe quem recebe
 * uma regra nova. Sem esta marca, uma regra de nível 3 nasceria dentro do
 * gráfico: o CSS de um SVG vale só para aquele SVG, então a regra não teria
 * efeito nenhum na página e a ferramenta responderia `ok` mesmo assim.
 */
export function estaDentroDeSvg(no: NoComPai): boolean {
  let atual = no.parent
  while (atual) {
    if (atual.name === 'svg') return true
    atual = atual.parent
  }
  return false
}

/**
 * Esta folha vale PARA A TELA? Responde sobre o atributo `media` de um
 * `<link>`/`<style>` — o que o navegador usa para decidir se aplica aquela
 * folha ao renderizar a página.
 *
 * Sem esta pergunta, o `<link href="print.css" media="print">` — que costuma
 * ser o ÚLTIMO do `<head>` — vencia tudo: ele virava a folha de maior `ordem`,
 * ou seja, a que `findRule` aponta como governante e a que recebe toda regra
 * nova de nível 3. O painel mostrava a cor do CSS de impressão como se fosse a
 * da tela, o usuário editava, a ferramenta respondia `ok`, e a tela não
 * mudava — o mesmo `ok` que não se vê que o caso do `<svg><style>` já tinha
 * produzido, só que numa forma muito mais comum.
 *
 * A regra: sem atributo `media` é para a tela. Com atributo, a folha é para a
 * tela quando ALGUM item da lista separada por vírgula é vazio, `all` ou
 * `screen`. `media="screen, print"` continua sendo folha de tela (o navegador
 * a aplica na tela); `media="print"` não é. Um `media` dimensional
 * (`media="(max-width: 600px)"`, `media="screen and (max-width: 600px)"`)
 * TAMBÉM fica de fora: a folha vale para a tela só DENTRO daquela condição, e
 * carimbar as regras dela como base (`media: null`) diria ao cliente que elas
 * governam em qualquer largura — a mesma mentira, pelo outro lado. Enquanto o
 * carimbo não souber compor "media do <link>" com "@media de dentro da
 * folha", o honesto é não editá-la.
 *
 * Duas formas do mesmo item precisam de normalização antes da comparação:
 *
 * - `only screen` / `only all`: `only` é ruído sintático herdado do CSS2 (ele
 *   existe só para esconder a query de navegadores antigos) e não muda NADA do
 *   que a folha vale. `media="only screen"` é idioma comuníssimo — tema
 *   WordPress, folha mobile antiga —, e excluí-la já era ruim; pior era a
 *   frase que a barra mostrava junto ("não vale pra tela"), simplesmente FALSA
 *   para ela. Numa ferramenta cuja tese é não mentir sobre o que faz, a causa
 *   errada é o defeito.
 *
 * - `not print`: vale para TUDO menos impressão — inclusive a tela. Já
 *   `not screen` e `not all` continuam de fora (o primeiro exclui a tela; o
 *   segundo não casa com nada).
 */
export function ehParaTela(media: string | undefined): boolean {
  if (media === undefined) return true
  return media
    .toLowerCase()
    .split(',')
    .map(parte => parte.trim().replace(/\s+/g, ' ').replace(/^only /, ''))
    .some(parte => parte === '' || parte === 'all' || parte === 'screen' || parte === 'not print')
}

export interface FonteDescoberta {
  tipo: 'inline' | 'arquivo'
  /**
   * Caminho ABSOLUTO e REAL (pós-`realpathSync`) do arquivo que contém o
   * CSS (o próprio HTML, se inline) — nunca o caminho de um symlink que
   * aponte pra ele. Quem grava depois faz `rename` atômico sobre este
   * caminho; gravar sobre um symlink o substituiria por um arquivo comum,
   * destruindo a organização do projeto do usuário numa edição de cor.
   */
  arquivo: string
  /**
   * O `href` como estava escrito no documento — só para folha externa, e só
   * para relatar ao usuário (é o que ele reconhece no HTML dele). Nunca usado
   * para abrir arquivo: quem abre usa `arquivo`, que já é o caminho real.
   */
  href?: string
  /** Offset onde o CSS começa DENTRO desse arquivo. Sempre 0 para folha externa. */
  base: number
  /**
   * Fim do CSS dentro do arquivo, em unidades de `String` (UTF-16) — é assim
   * que `load.ts` fatia o texto.
   *
   * Para folha INLINE vem de `sourceCodeLocation`, então é exato.
   *
   * Para folha EXTERNA aqui só dá pra saber o tamanho em BYTES (`stat`), que
   * num arquivo acentuado é MAIOR que o número de unidades UTF-16 — por isso
   * este valor é apenas um TETO. Quem lê o arquivo (`construirFontes`, em
   * `load.ts`) recalcula o fim real como `texto.length` depois da leitura, e
   * é esse número que descreve o conteúdo.
   */
  fim: number
  /** Posição no documento — decide quem vence empate de especificidade. */
  ordem: number
  /**
   * Fonte inline que vive dentro de um `<svg>` (ver `estaDentroDeSvg`). Ela
   * continua sendo lida e editável — uma regra que JÁ existe lá é a regra que
   * governa o desenho, e mudá-la funciona. O que ela não pode é RECEBER regra
   * nova (ver `folhaParaRegraNova`). Sempre `false` para folha externa.
   */
  dentroDeSvg: boolean
}

export interface FolhaIgnorada {
  href: string
  /**
   * `ilegivel` é decidido depois, na LEITURA (`load.ts`): arquivo existe e
   * está dentro da pasta, mas não abriu (permissão, sumiu na corrida) ou não
   * é CSS válido (truncado, binário, `.less`). Não nasce aqui — a descoberta
   * não lê conteúdo.
   *
   * `nao-e-para-tela` é a folha cujo `media` não vale para a tela (ver
   * `ehParaTela`) — `<link media="print">` é o caso comum.
   */
  motivo: 'remota' | 'fora-da-pasta' | 'inexistente' | 'ilegivel' | 'auto-referencia' | 'nao-e-para-tela'
}

/**
 * Uma folha que o editor NÃO carregou (ignorada por qualquer motivo) mas cujo
 * CAMINHO ele conhece — e cuja existência no disco ele precisa vigiar.
 *
 * Por que vigiar o que não foi carregado: a folha ignorada não tem sha (não
 * há conteúdo lido), então a trava de gravação não a cobria. Só que o caso de
 * uso declarado desta ferramenta é um agente de IA reescrevendo a pasta em
 * paralelo — e uma folha que estava AUSENTE no carregamento e passa a existir
 * antes da gravação é servida ao navegador pela rota estática e MUDA o estilo
 * na tela, enquanto `findRule`/`stamp` continuam cegos a ela. A decisão "esta
 * é a regra que governa" passaria a ser tomada sobre uma cascata que já não
 * está na tela. Ver `conferirArquivosNoDisco`, em serve.ts.
 */
export interface FolhaVigiada {
  /** Caminho ABSOLUTO (real quando o arquivo existia; lexicamente resolvido quando não). */
  arquivo: string
  /** O arquivo existia no disco no momento do carregamento? */
  existe: boolean
}

export interface Descoberta {
  fontes: FonteDescoberta[]
  ignoradas: FolhaIgnorada[]
  vigiadas: FolhaVigiada[]
}

/** Esquema explícito (http:, https:, data:, file:...) ou protocol-relative (//). */
const ESQUEMA_REMOTO = /^([a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/

/**
 * `realpathSync` resolve symlinks mas NÃO canoniza caixa: em macOS/Windows
 * (sistemas de arquivos case-insensitive e case-preserving), pedir o caminho
 * com a caixa errada (`tokens.css` quando o disco tem `Tokens.css`) devolve
 * esse mesmo caminho errado de volta — sem erro. Gravar em cima disso faz o
 * `rename` da escrita atômica RENOMEAR o arquivo do usuário, e a página
 * quebra assim que o projeto for pra um deploy Linux (case-sensitive).
 *
 * `readdirSync` da pasta é a única forma confiável de saber o nome real: ele
 * lista os arquivos como o sistema operacional os enxerga, caixa incluída.
 *
 * `cacheDiretorios` evita listar a MESMA pasta uma vez por `<link>`: um
 * projeto com vários `<link>` na mesma pasta de assets faria uma
 * `readdirSync` por link em vez de uma por pasta. `null` no cache marca
 * "pasta ilegível" (evita repetir o `try`/`catch` fracassado também).
 */
function nomeRealDoArquivo(caminho: string, cacheDiretorios: Map<string, string[] | null>): string {
  const pasta = dirname(caminho)
  const nomeAlvo = basename(caminho)

  let entradas = cacheDiretorios.get(pasta)
  if (entradas === undefined) {
    try {
      entradas = readdirSync(pasta)
    } catch {
      // Pasta sumiu ou ficou ilegível entre o `stat` e agora — mantém o
      // caminho que já temos; a leitura de verdade (load.ts) lida com isso.
      entradas = null
    }
    cacheDiretorios.set(pasta, entradas)
  }
  if (!entradas) return caminho

  const nomeReal = entradas.find(e => e.toLowerCase() === nomeAlvo.toLowerCase())
  return nomeReal && nomeReal !== nomeAlvo ? join(pasta, nomeReal) : caminho
}

/** Resultado de `resolverCaminhoContido` — ver ali. */
export type ResultadoContencao =
  | { ok: true; caminho: string; tamanho: number }
  | { ok: false; motivo: 'fora-da-pasta' | 'inexistente' }

/**
 * A ÚNICA implementação da contenção de caminho desta ferramenta: resolve
 * `alvo` (já resolvido LEXICALMENTE, via `resolve()`, contra `pastaBase`) e
 * devolve o caminho REAL do arquivo se — e só se — ele existir, for um
 * arquivo comum, e estiver DENTRO de `pastaBase`. Usada tanto pela descoberta
 * de CSS (`descobrirFontes`, abaixo) quanto pela rota de arquivo estático
 * (imagem, JS, fonte...) em `serve.ts` — nenhuma das duas reimplementa a
 * regra; a hora em que duas cópias divergissem seria a hora em que
 * `GET /../../etc/passwd` passaria por uma das portas.
 *
 * Duas camadas, nesta ordem:
 *
 * 1) Contenção LEXICAL — pega travessia (`..`) mesmo quando o arquivo nem
 *    existe, sem seguir link nenhum. `+ sep` evita que "/projeto-outro" passe
 *    como se estivesse dentro de "/projeto" (um `startsWith` cru aceitaria).
 *
 * 2) Contenção REAL — `resolve()` é só lexical, então um symlink DENTRO da
 *    pasta apontando pra fora passaria na camada 1. `realpathSync` segue os
 *    links de verdade; se estourar (link quebrado, permissão, arquivo que
 *    sumiu entre o `existsSync` e agora — o caso de uso declarado da
 *    ferramenta é um agente de IA reescrevendo a pasta em paralelo), vira
 *    `inexistente` em vez de estourar pra quem chamou.
 *
 * `nomeRealDoArquivo` corrige a CAIXA do resultado (ver ali) ANTES da
 * comparação final — sem isso, `realpathSync` devolveria a caixa do pedido
 * num filesystem case-insensitive (macOS/Windows), nunca a do disco, e a
 * comparação com `pastaBaseReal` (que tem a caixa real) furaria por engano.
 *
 * `statSync` fica no MESMO `try` do `realpathSync` de propósito: entre o
 * `existsSync` (camada 1) e aqui o arquivo pode sumir, e um ENOENT neste
 * `stat` também deve virar `inexistente`, nunca escapar como exceção.
 */
export function resolverCaminhoContido(
  pastaBase: string,
  pastaBaseReal: string,
  alvo: string,
  cacheDiretorios: Map<string, string[] | null>,
): ResultadoContencao {
  const contidoLexical = alvo === pastaBase || alvo.startsWith(pastaBase + sep)
  if (!contidoLexical) return { ok: false, motivo: 'fora-da-pasta' }

  if (!existsSync(alvo)) return { ok: false, motivo: 'inexistente' }

  try {
    let alvoReal = realpathSync(alvo)
    alvoReal = nomeRealDoArquivo(alvoReal, cacheDiretorios)

    const contidoReal = alvoReal === pastaBaseReal || alvoReal.startsWith(pastaBaseReal + sep)
    if (!contidoReal) return { ok: false, motivo: 'fora-da-pasta' }

    const info = statSync(alvoReal)
    if (!info.isFile()) return { ok: false, motivo: 'inexistente' } // diretório não é arquivo servível

    return { ok: true, caminho: alvoReal, tamanho: info.size }
  } catch {
    return { ok: false, motivo: 'inexistente' }
  }
}

/**
 * Descobre quais `<style>`/`<link>` do documento são folhas de CSS editáveis.
 * `html` não é fatiado aqui: os offsets de `<style>` vêm de `sourceCodeLocation`
 * e a folha externa é lida do próprio disco. Recebido para bater com a
 * assinatura combinada — chamadas futuras (ex.: diagnóstico) podem precisar dele.
 */
export function descobrirFontes(doc: unknown, _html: string, arquivoHtml: string): Descoberta {
  const nos = CSSselect.selectAll('style, link', doc as never) as unknown as NoDeFolha[]

  // Ordem do documento, independente do que o seletor devolver.
  const ordenados = [...nos].sort((a, b) => {
    const oa = a.sourceCodeLocation?.startTag.startOffset ?? 0
    const ob = b.sourceCodeLocation?.startTag.startOffset ?? 0
    return oa - ob
  })

  const pastaHtml = dirname(arquivoHtml)
  // Caminho REAL da pasta do HTML — necessário porque a própria pasta pode
  // estar atrás de um symlink (ex.: /tmp no macOS é /private/tmp). Se a
  // pasta some entre a leitura do HTML e esta chamada, cai no lexical mesmo
  // (não há por que estourar por causa disso: as folhas ainda são checadas
  // uma a uma logo abaixo).
  let pastaHtmlReal: string
  try {
    pastaHtmlReal = realpathSync(pastaHtml)
  } catch {
    pastaHtmlReal = pastaHtml
  }

  // Mesma lógica para o próprio HTML: se `arquivoHtml` for (ou estiver
  // atrás de) um symlink, a fonte inline também precisa apontar pro
  // arquivo real — é nele que a gravação atômica vai fazer `rename`.
  let arquivoHtmlReal: string
  try {
    arquivoHtmlReal = realpathSync(arquivoHtml)
  } catch {
    arquivoHtmlReal = arquivoHtml
  }

  // <base href>: pela spec HTML, o PRIMEIRO elemento que TEM o atributo
  // `href` fixa a base — mesmo que o valor seja vazio (`<base href="">`
  // conta e trava a busca; `<base>` sem o atributo não conta, e a busca
  // segue pro próximo). Filtrar por "não-vazio" pularia um `<base href="">`
  // e deixaria um `<base href="assets/">` seguinte vencer por engano — o
  // navegador nunca faria isso, porque já parou no primeiro.
  const nosBase = CSSselect.selectAll('base', doc as never) as unknown as NoDeFolha[]
  const nosBaseOrdenados = [...nosBase].sort((a, b) => {
    const oa = a.sourceCodeLocation?.startTag.startOffset ?? 0
    const ob = b.sourceCodeLocation?.startTag.startOffset ?? 0
    return oa - ob
  })
  const baseHref = nosBaseOrdenados.find(n => n.attribs?.href !== undefined)?.attribs?.href?.trim()

  // Pasta a partir da qual um href RELATIVO de <link> é resolvido. Sem
  // <base> (ou com `<base href="">`, que equivale a "sem override" — a
  // base vazia resolve pra própria pasta do documento), é a pasta do HTML
  // (comportamento de sempre). Com <base href="assets/">, o navegador
  // resolve os hrefs relativos dentro de "assets/" — resolver do jeito
  // antigo (a partir da pasta do HTML) levaria a ferramenta a gravar no
  // arquivo ERRADO sempre que os dois existirem.
  //
  // Quando o <base> é remoto (`https://…`) ou aponta pra fora da pasta, não
  // há pasta de resolução segura: em vez de ADIVINHAR (voltar pra pasta do
  // HTML, que o navegador não usaria), toda folha relativa é recusada como
  // 'fora-da-pasta' — a contenção de caminho continua sendo sobre a pasta do
  // HTML, nunca sobre a de <base>.
  let pastaResolucao = pastaHtml
  let baseInvalida = false
  if (baseHref) {
    if (ESQUEMA_REMOTO.test(baseHref)) {
      baseInvalida = true
    } else {
      const baseAlvo = resolve(pastaHtml, baseHref)
      const baseContida = baseAlvo === pastaHtml || baseAlvo.startsWith(pastaHtml + sep)
      if (baseContida) {
        pastaResolucao = baseAlvo
      } else {
        baseInvalida = true
      }
    }
  }

  const fontes: FonteDescoberta[] = []
  const ignoradas: FolhaIgnorada[] = []
  const vigiadas: FolhaVigiada[] = []
  // Dedupe por arquivo REAL: `a.css`, `./a.css` e `sub/../a.css` são o mesmo
  // arquivo com `href` de superfície diferente. Sem isso, duas fontes do
  // MESMO arquivo nascem com o mesmo conteúdo mas identidades distintas —
  // editar as duas é update perdido garantido (a segunda gravação bate no
  // sha da primeira, ou a sobrescreve). Mantém a PRIMEIRA ocorrência: é a
  // posição dela na cascata que vale.
  const arquivosVistos = new Set<string>()
  // Cache de `readdirSync` por pasta, compartilhado por todas as folhas
  // deste documento — ver `nomeRealDoArquivo`.
  const cacheDiretorios = new Map<string, string[] | null>()

  for (const no of ordenados) {
    if (no.name === 'style') {
      const loc = no.sourceCodeLocation
      if (!loc?.endTag) continue // sem endTag: sem conteúdo delimitado no arquivo

      // `<style media="print">` é tão folha-de-impressão quanto o `<link>`
      // equivalente — mesma pergunta, mesma resposta (ver `ehParaTela`).
      const mediaDoStyle = no.attribs?.media
      if (!ehParaTela(mediaDoStyle)) {
        ignoradas.push({ href: `<style media="${mediaDoStyle ?? ''}">`, motivo: 'nao-e-para-tela' })
        continue
      }

      fontes.push({
        tipo: 'inline',
        arquivo: arquivoHtmlReal,
        base: loc.startTag.endOffset,
        fim: loc.endTag.startOffset,
        ordem: fontes.length,
        dentroDeSvg: estaDentroDeSvg(no),
      })
      continue
    }

    // <link>: só entra se rel contiver 'stylesheet'.
    const rel = (no.attribs?.rel ?? '').toLowerCase().split(/\s+/)
    if (!rel.includes('stylesheet')) continue

    const href = no.attribs?.href?.trim() ?? ''
    if (!href) continue // markup incompleto, não uma folha que recusamos ler

    if (ESQUEMA_REMOTO.test(href)) {
      ignoradas.push({ href, motivo: 'remota' })
      continue
    }

    // <base> remoto ou fora da pasta: nenhuma folha relativa tem pasta de
    // resolução segura — recusa direto, sem tentar ler nada do disco.
    if (baseInvalida) {
      ignoradas.push({ href, motivo: 'fora-da-pasta' })
      continue
    }

    // Cache-busting (`?v=2`) e fragmento (`#x`) não fazem parte do caminho
    // no disco — sem isso, `base.css?v=2` nunca bateria com `base.css`.
    const hrefSemQueryOuFragmento = href.replace(/[?#].*$/, '')
    const alvo = resolve(pastaResolucao, hrefSemQueryOuFragmento)

    // Contenção lexical + real (symlink, travessia, caixa) — a MESMA regra
    // que a rota de arquivo estático usa, via `resolverCaminhoContido`
    // (ver ali; nenhuma segunda implementação desta checagem).
    const resultado = resolverCaminhoContido(pastaHtml, pastaHtmlReal, alvo, cacheDiretorios)
    if (!resultado.ok) {
      ignoradas.push({ href, motivo: resultado.motivo })
      // Só o que aponta pra DENTRO da pasta entra na vigilância: uma folha
      // 'fora-da-pasta' nunca vira fonte editável nem é servida ao navegador,
      // então mudança de existência nela não muda a cascata da tela. O estado
      // vem de `existsSync`, não do motivo: `inexistente` também é a resposta
      // pra um DIRETÓRIO (que existe e não é arquivo servível), e deduzir
      // "não existe" dali faria toda gravação conflitar por nada.
      if (resultado.motivo === 'inexistente') vigiadas.push({ arquivo: alvo, existe: existsSync(alvo) })
      continue
    }
    const alvoReal = resultado.caminho
    const tamanho = resultado.tamanho

    // Auto-referência: <link href="index.html"> (ou equivalente via
    // symlink/travessia/caixa) resolve pro próprio HTML. Aceitar isso
    // criaria uma fonte com `base: 0` e `css` = o documento inteiro.
    // `resolverCaminhoContido` já corrigiu a caixa de `alvoReal` (via
    // `nomeRealDoArquivo`) antes de devolvê-lo — sem isso um
    // `href="INDEX.HTML"` num macOS/Windows furaria esta guarda mesmo
    // apontando, de fato, pro mesmo arquivo que `arquivoHtmlReal`.
    if (alvoReal === arquivoHtmlReal) {
      ignoradas.push({ href, motivo: 'auto-referencia' })
      continue
    }

    // Folha que não vale para a TELA (`media="print"` e afins) sai da edição
    // por completo — ver `ehParaTela`. Fica ANTES do dedupe de propósito: uma
    // folha de impressão não pode "gastar" a vaga de um `<link>` seguinte que
    // aponte pro mesmo arquivo e valha para a tela. Continua sendo servida ao
    // navegador (pela rota de arquivo estático, lida do disco), então a página
    // imprime igual — ela só não é editável nem entra na cascata do editor.
    //
    // E NÃO entra na vigilância, pelo mesmo critério escrito duas linhas
    // acima: só se vigia o que pode mudar a cascata DA TELA. Vigiá-la fazia
    // apagar (ou criar) o `print.css` transformar qualquer gravação numa folha
    // de tela em `conflict` — um "o arquivo mudou, recarregue" sobre um
    // arquivo que a decisão nem consultou.
    if (!ehParaTela(no.attribs?.media)) {
      ignoradas.push({ href, motivo: 'nao-e-para-tela' })
      continue
    }

    // Dedupe: já vimos este arquivo por outro href — mantém a primeira fonte.
    if (arquivosVistos.has(alvoReal)) continue
    arquivosVistos.add(alvoReal)

    fontes.push({
      tipo: 'arquivo',
      arquivo: alvoReal,
      href,
      base: 0,
      fim: tamanho,
      ordem: fontes.length,
      dentroDeSvg: false,
    })
  }

  return { fontes, ignoradas, vigiadas }
}
