# Desfazer, CSS externo e arrastar — spec de design

> Data: 2026-08-04 · Autor: Renan + Claude · Status: aguardando revisão do Renan
> Continua a spec de 2026-07-25. Ordem de entrega aprovada: **M4 desfazer → M5 CSS externo → M6 arrastar.**

---

## 1. Problema

Três lacunas, descobertas com a ferramenta já publicada e em uso real.

**Não dá para desfazer.** Cada edição vira commit git, mas desfazer exige sair da ferramenta e rodar git à mão. Na prática o usuário edita com medo, e medo faz ele não experimentar — que é justamente o que a ferramenta existe para permitir.

**Não funciona em qualquer HTML.** `load.ts:31` recusa qualquer arquivo sem bloco `<style>`. O projeto `design-system-apps/html` do acervo usa `tokens.css` e `components.css` como arquivos separados e não abre. O README promete "qualquer HTML da sua máquina" — a promessa é falsa hoje.

**Não dá para reposicionar.** É o último item da lista original do usuário e o único gesto de edição visual que a ferramenta ainda não cobre.

## 2. Não-objetivos

- Editar CSS remoto (Google Fonts e afins). Arquivo que não é do usuário não se edita.
- Desfazer edições anteriores à sessão atual. A pilha começa vazia quando a ferramenta abre.
- `position: absolute` a partir de arrasto. Continua proibido (spec 2026-07-25 §4, decisão 3).
- Desfazer com granularidade menor que uma gravação. Uma gravação, um passo.

---

# M4 — Desfazer

## 4.1 Decisão: pilha de conteúdo, não `git revert`

O servidor guarda o conteúdo **anterior** de cada arquivo tocado, antes de cada gravação. `Ctrl+Z` desempilha e reescreve; `Ctrl+Shift+Z` (e `Ctrl+Y`) refaz.

`git revert` foi rejeitado por três razões: pode dar conflito e falhar; exige repositório, e a ferramenta funciona sem git; e é lento demais para um gesto que precisa ser instantâneo.

O git continua registrando tudo em paralelo. **O desfazer também vira commit** (`desfazer: <descrição da edição desfeita>`) — o histórico registra o que aconteceu, não o que sobrou.

## 4.2 Estrutura

```
PilhaDeDesfazer
  passos: Passo[]      // do mais antigo ao mais recente
  cursor: number       // quantos passos estão APLICADOS

Passo
  arquivo: string      // caminho absoluto
  antes: string        // conteúdo antes da gravação
  depois: string       // conteúdo depois
  descricao: string    // "font-size em .hero h1", para a barra mostrar
```

`desfazer()` move o cursor para trás e grava `antes`. `refazer()` move para frente e grava `depois`. Gravar uma edição nova com o cursor atrás do topo **descarta os passos à frente** — comportamento padrão de editor, e a alternativa (árvore de histórico) não se justifica aqui.

A pilha vive só na memória do processo. Fechar o terminal zera. É a semântica certa: desfazer é da sessão, e o histórico permanente é o git.

## 4.3 Interação com a trava de sha

Toda gravação confere o sha do arquivo em disco. O desfazer grava por um caminho que **também confere** — se um agente de IA mexeu no arquivo desde a edição, desfazer sobrescreveria o trabalho dele em silêncio.

Nesse caso o desfazer **recusa e explica**: "o arquivo mudou fora da ferramenta desde essa edição — desfazer sobrescreveria essa mudança". Recusar é a resposta certa: o usuário perdeu um desfazer, não o trabalho.

Depois de desfazer com sucesso, o servidor devolve o novo sha e as regras CSS reindexadas. (Esta é a "decisão estrutural" já registrada como pendente: **o servidor devolve tudo que mudou a cada gravação**, em vez de o cliente adivinhar. M4 a implementa.)

## 4.4 Teclado

- `Ctrl+Z` / `Cmd+Z` → desfazer. `Ctrl+Shift+Z`, `Cmd+Shift+Z`, `Ctrl+Y` → refazer.
- **Durante edição de texto** (`contenteditable` ativo), a ferramenta **não intercepta**: `Ctrl+Z` é o desfazer nativo do navegador dentro do campo. Interceptar ali destruiria a edição em andamento em vez de ajudar.
- Com a pilha vazia, a barra responde "nada para desfazer" em vez de ficar muda.

## 4.5 Critérios de pronto

1. Edito, aperto `Ctrl+Z`, o arquivo em disco volta ao byte anterior — comparação de conteúdo integral, não de trecho.
2. Cinco edições, cinco `Ctrl+Z` → arquivo idêntico ao estado inicial da sessão.
3. `Ctrl+Shift+Z` refaz, e refazer depois de uma edição nova é impossível (os passos à frente foram descartados).
4. Editar o arquivo por fora e então desfazer → recusa com mensagem, arquivo intacto.
5. Sem git, desfazer funciona igual.
6. Em Chrome real: `Ctrl+Z` com o cursor dentro de um texto em edição **não** desfaz a edição anterior do arquivo.

---

# M5 — CSS externo

## 5.1 De uma fonte de CSS para N

Hoje `DocContext` carrega um `css: string` e offsets relativos a um `<style>`. Passa a carregar uma lista de **fontes de CSS**, cada uma com arquivo próprio, conteúdo próprio e offsets próprios:

```
FonteCss
  tipo: 'inline' | 'arquivo'
  arquivo: string        // o HTML (inline) ou o .css
  css: string
  base: number           // offset onde o CSS começa dentro do arquivo
  ordem: number          // posição no documento — decide a cascata
  editavel: boolean      // false para remoto
```

`ordem` é a posição do `<link>` ou do `<style>` no `<head>`. É o que permite resolver empate de especificidade corretamente: um `<style>` depois de um `<link>` vence com a mesma especificidade.

## 5.2 Quais arquivos entram

Entra: `<link rel="stylesheet" href="...">` com caminho **relativo**, resolvido para dentro da pasta do HTML ou abaixo dela.

Não entra: qualquer `href` com esquema (`http:`, `https:`, `//`) e qualquer caminho que escape da pasta do HTML depois de resolvido (`../../etc/passwd`). A checagem é feita no caminho **canônico**, depois de resolver os `..` — comparar a string crua deixaria passar.

Arquivo listado mas inexistente: avisa e segue, em vez de abortar. Uma folha faltando não deve impedir de editar as outras.

## 5.3 A folha invisível

CSS remoto não é lido. A barra mostra, na faixa de estado, quantas folhas externas ela não enxerga. Sem isso, uma regra de fonte remota que governe o elemento faria a ferramenta parecer errada sem explicação.

## 5.4 Onde a edição cai

A regra pertence a uma fonte. A gravação vai **para o arquivo daquela fonte** — `write.ts` passa a gravar N arquivos, cada um com seu sha e sua gravação atômica.

Regra nova (nível 3), quando nenhuma fonte já tem a regra: vai para a **última fonte editável em ordem de documento**, que é a que vence empates. Se não houver nenhuma fonte editável, o nível 3 é impossível e a política cai para o nível 4 (inline) com o motivo declarado.

Um commit por gravação, ainda que ela toque mais de um arquivo — a unidade é a edição, não o arquivo.

## 5.5 Sem `<style>` e sem CSS local

Continua sendo erro, mas a mensagem passa a dizer o que foi procurado e onde: quais `<link>` foram vistos, quais foram ignorados e por quê.

## 5.6 Critérios de pronto

1. `design-system-apps/html/index.html` abre.
2. Editar um elemento governado por regra do `components.css` grava **no `components.css`**, e o `index.html` não é tocado.
3. Regra presente nas duas folhas: vence a de ordem maior, e é ela que recebe a edição.
4. `<link href="https://...">` é ignorado como fonte editável e contado como folha invisível.
5. `<link href="../../fora.css">` é recusado, com o caminho canônico na mensagem.
6. Arquivo `.css` faltando: avisa, e as outras folhas continuam editáveis.
7. Os arquivos de um `<style>` só continuam funcionando exatamente como antes — a generalização não pode regredir o caso de uma fonte.

---

# M6 — Arrastar com snap

## 6.1 Um gesto, três resultados

Decididos por onde o elemento é solto:

| Onde solta | Grava | Escopo |
|---|---|---|
| entre dois irmãos do mesmo container | `order` nos irmãos daquele container | CSS, no `@media` ativo |
| perto da posição atual, sem cruzar irmão | `margin-top`/`margin-left`, ou `align-self` perto de uma borda de alinhamento (§6.3) | CSS, no `@media` ativo |
| dentro de outro container | move o nó no HTML | estrutural, todas as larguras |

Soltar fora de qualquer encaixe **sempre** traduz para o encaixe mais próximo. `position: absolute` nunca é gerado, nem sob tecla modificadora.

## 6.2 Reordenar

`order` só existe em flex e grid. Container em fluxo normal cai na terceira linha da tabela (mover o nó) e recebe o aviso de mudança global.

Ao reordenar, `order` explícito é escrito em **todos os irmãos ELEMENTO do container** (nós de texto e comentários não contam nem recebem `order`), na sequência final (0, 1, 2…). É verboso de propósito: com números explícitos o próximo arrasto reescreve números em vez de empilhar truques sobre estado implícito.

Cada irmão recebe **sua classe modificadora** (nível 5, já implementado e testado). Arrastar **nunca** abre o diálogo de "N elementos": mover um elemento é, por definição, sobre aquele elemento. A barra informa que criou as classes.

## 6.3 Empurrar

O valor encaixa na **escala de espaçamento do próprio projeto** — os valores de `gap`, `margin` e `padding` já usados, coletados de **todas as fontes de CSS editáveis** (M5), deduplicados e ordenados. Solto em 23px com a escala 8/16/24/32 → grava 24px. A ferramenta respeita o sistema que já existe em vez de sujar com números soltos, mesma disciplina do seletor de cor com `var()`.

Só valores em `px` e `rem` entram na escala; `%`, `auto` e `calc()` são ignorados por não terem posição fixa numa reta numérica. Sem escala detectável, encaixa em múltiplos de 4px.

**Qual eixo recebe o quê:** deslocamento vertical vira `margin-top` (positivo desce, negativo sobe). Deslocamento horizontal vira `margin-left`, **exceto** quando o elemento está num container flex e foi solto a menos de 24px de uma borda de alinhamento (início, centro ou fim do eixo transversal) — aí vira `align-self: flex-start | center | flex-end`, que é o que o autor teria escrito à mão. Deslocamento nos dois eixos grava as duas propriedades.

## 6.4 Mover o nó

É a única operação capaz de quebrar a página, e a única que o servidor ainda não sabe fazer. Rede de segurança:

- **Confirmação antes de gravar**, mostrando o HTML que vai sair e onde vai entrar.
- **Aviso explícito** de que a mudança vale em todas as larguras, porque HTML não tem breakpoint.
- **Commit isolado** por movimento, com mensagem própria — desfazer é um passo.
- **Recusa** quando origem ou destino não têm localização de origem confiável no arquivo.

A operação é: recortar o intervalo `[startTag.startOffset, endTag.endOffset]` do nó e reinseri-lo na posição de destino, ajustando a indentação para a do destino. Um único `MagicString`, uma gravação atômica.

## 6.5 O que se vê enquanto arrasta

Fantasma do elemento sob o cursor, linha marcando o encaixe, e etiqueta com **exatamente o que será gravado** (`order: 2`, `margin-top: 24px`). Nada é gravado antes de soltar. `Esc` cancela o arrasto em andamento.

Arrasto abaixo de 5px de deslocamento é tratado como clique, não como arrasto — senão selecionar vira arrastar por acidente.

## 6.6 Critérios de pronto

Todos em **Chrome real**. Arrastar é ponteiro puro — hit-testing, sobreposição, retargeting — exatamente a classe de defeito que happy-dom não enxerga.

1. Arrastar o terceiro card para a primeira posição reordena na tela e grava `order` nos irmãos.
2. A mesma operação em largura mobile grava dentro do `@media`, e o desktop fica intacto.
3. Empurrar um bloco 23px para baixo grava `24px`, não `23px`.
4. Mover um nó entre containers pede confirmação, e cancelar não toca o arquivo.
5. Depois de mover, o HTML continua válido e reparseável, com a indentação do destino.
6. Clique de 3px seleciona, não arrasta.
7. `Ctrl+Z` desfaz qualquer um dos três resultados (integração com M4).

---

## 7. Onde o código mora

`src/client/overlay.ts` está com 1.171 linhas. Arrastar é a maior feature do projeto e não entra lá — vira módulos próprios:

| Módulo | Responsabilidade |
|---|---|
| `client/drag/gesto.ts` | ponteiro: início, movimento, cancelamento, limiar de 5px |
| `client/drag/encaixe.ts` | geometria → decisão de encaixe. **Puro, sem DOM.** É onde mora a lógica testável |
| `client/drag/fantasma.ts` | fantasma, linha de encaixe, etiqueta |
| `server/mover.ts` | recorte e reinserção do nó |
| `server/undo.ts` | pilha de desfazer |
| `server/css-sources.ts` | descoberta e carga das fontes de CSS |

`encaixe.ts` ser puro é o ponto de alavanca: a decisão "isto é reordenar, isto é empurrar, isto é mover" fica testável sem navegador, e só a manipulação visual precisa de Chrome.

## 8. Riscos

| Risco | Mitigação |
|---|---|
| Mover o nó quebra a página | Confirmação com preview, commit isolado, recusa sem localização confiável, reparse antes de gravar |
| `order` em todos os irmãos polui o CSS | Aceito conscientemente; explícito é melhor que implícito, e o segundo arrasto só reescreve números |
| Desfazer sobrescreve trabalho de outro agente | Trava de sha, recusa com mensagem |
| N fontes de CSS regridem o caso de uma fonte | Critério 5.6.7: a suíte atual inteira precisa continuar verde |
| Arrastar conflita com o scroll da página | Limiar de 5px; `Esc` cancela; teste em Chrome real com página rolada |
