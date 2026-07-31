# Como o ZARK Pincel funciona por dentro

Documento para quem vai mexer no código ou precisa confiar na ferramenta antes de soltá-la num projeto de cliente. Nada aqui é aspiracional: descreve o que está implementado.

## Por que é um servidor local, e não uma extensão de navegador

A pergunta natural é "por que não uma extensão?". Porque **extensão de navegador não escreve em arquivo do disco**. Uma extensão vive na caixa de areia do navegador: ela vê e altera o DOM da página, mas não tem permissão para abrir `~/projetos/cliente/index.html` e gravar dentro. O melhor que consegue é oferecer um download ou mandar tudo para um serviço na nuvem.

E o produto inteiro depende exatamente disso: **a mudança tem que cair no arquivo fonte**. Então a arquitetura é a única que serve:

```
  seu terminal                              seu navegador
  ┌──────────────────────────┐              ┌───────────────────────────┐
  │ zark-pincel index.html   │              │  a página, servida        │
  │                          │  HTTP        │  + a barra (Shadow DOM)   │
  │  lê o arquivo ──────────────────────────►                           │
  │  serve uma cópia         │              │                           │
  │  carimbada               │  WebSocket   │  clicou/ajustou ──────────┤
  │  grava no disco  ◄───────────────────────                           │
  │  faz o commit            │              │                           │
  └──────────────────────────┘              └───────────────────────────┘
```

O processo no terminal é quem tem acesso ao disco e ao git. O navegador é só a superfície de interação. O canal entre os dois é um WebSocket na mesma máquina (`127.0.0.1`, porta livre escolhida a cada execução). Nada sai do computador.

## O carimbo `data-zk-id` só existe na cópia servida

Para o navegador dizer ao servidor "foi *este* elemento", os dois precisam de um nome comum. O servidor resolve isso carimbando cada elemento com um atributo `data-zk-id="N"` — mas **só na cópia que vai pelo HTTP**, montada em memória. O arquivo no disco nunca recebe esse atributo.

Isso é regra dura, não detalhe de implementação. Se o carimbo vazasse para o arquivo, cada sessão de edição sujaria o projeto do cliente com atributos de ferramenta, e o `diff` de uma mudança de `font-size` viraria um diff de trezentas linhas. Há teste travando isso: o corpo servido contém `data-zk-id=`, o arquivo lido do disco depois não contém.

Junto do carimbo, a cópia servida recebe também `window.__ZK_RULES` (o mapa das regras CSS que a barra usa para resolver quem governa o quê), o `sha` do arquivo e o script da barra. Tudo isso é enxertado na resposta HTTP, nunca no arquivo.

## A política de gravação, em níveis

Quando você mexe num controle, o servidor não escolhe "um jeito" de gravar: ele desce uma escada de níveis e para no primeiro que serve. Do mais cirúrgico ao último recurso:

| Nível | Situação | O que faz no arquivo |
|---|---|---|
| 0 | edição de texto | troca só o conteúdo de texto do elemento |
| 1 | a regra governante já declara a propriedade | troca **o valor daquela declaração**, no lugar onde ela já está |
| 2 | a regra existe, mas não declara a propriedade | acrescenta a declaração **dentro daquela regra** |
| 3 | não existe regra adequada (ou o `@media` certo ainda não tem uma) | cria a regra nova, na posição que respeita a convenção do arquivo |
| 4 | nada acima é possível | `style` inline — **fallback declarado, com motivo registrado**, nunca conveniência |
| 5 | você respondeu "só este" no diálogo de N elementos | cria/edita uma classe modificadora presa àquele elemento |

Dois pontos que fazem a diferença na prática:

- **O `@media` certo.** A escolha da regra leva em conta o breakpoint em que você está olhando a página. O arquivo é lido para descobrir se ele é `mobile-first` ou `desktop-first` (`convention.ts`), e a regra nova nasce no lugar coerente com essa convenção — não empilhada no fim do arquivo.
- **Edição por deslocamento, não por reimpressão.** O CSS é analisado com o PostCSS, mas o arquivo **não é reimpresso a partir da árvore**. O que se faz é calcular os deslocamentos (byte inicial e final) exatos da declaração alvo e substituir aquele trecho com `magic-string`. É por isso que `clamp()`, `var()`, comentários, indentação e a ordem das regras sobrevivem intactos: o resto do arquivo literalmente não é tocado.

## A guarda de `sha`

Um agente de IA, outro editor aberto, um `git checkout` — qualquer um pode mexer no mesmo arquivo enquanto a barra está aberta. Sem proteção, a próxima gravação apagaria essa mudança sem avisar.

Por isso toda gravação carrega o `sha256` do conteúdo que o navegador estava vendo. O servidor compara com o `sha` do arquivo no disco:

- **iguais** → grava;
- **diferentes** → recusa e devolve `conflict`, e a barra mostra "o arquivo mudou por fora — recarregue a página". Nada é sobrescrito.

A conferência é feita **duas vezes**: ao receber o pedido e de novo imediatamente antes do `rename` final, o que encolhe ao mínimo a janela em que alguém poderia escrever no meio do caminho.

A escrita em si é atômica: o conteúdo novo vai para um temporário de nome único e só então é renomeado por cima do original. Não existe estado intermediário em que o arquivo do cliente esteja pela metade. Antes do rename ainda há uma última checagem: o CSS resultante precisa reparsear sem erro — se não reparsear, a gravação é abortada.

## Depois de gravar: o commit

Com git ligado, cada gravação bem-sucedida vira um commit imediato, contendo **só aquele arquivo**, com mensagem descrevendo a edição (`pincel: <seletor> [@media] <propriedade>`). Se o commit falhar, a edição não é desfeita — ela já está no disco — mas a barra mostra o aviso de que o commit não saiu, em vez de deixar você achar que tem rede de segurança quando não tem.

## Onde cada coisa mora

```
src/cli.ts                  entrada: confere o arquivo, oferece git init, sobe o servidor, abre o navegador
src/server/load.ts          lê o arquivo, monta o contexto (DOM + CSS + sha)
src/server/stamp.ts         a cópia carimbada servida ao navegador
src/server/policy.ts        a escada de níveis acima
src/server/apply.ts         edição por deslocamento com magic-string
src/server/write.ts         guarda de sha + escrita atômica + checagem de regressão do CSS
src/server/git.ts           isRepo / initRepo / commit por edição
src/server/serve.ts         HTTP + WebSocket
src/server/handoff-store.ts o "Pedir pra IA": linha real no arquivo, marcação do fonte, fila em .zark-pincel/
src/client/                 a barra: seleção, painel, teclado, edição de texto
scripts/build.mjs           empacota dist/cli.js (ver comentários no arquivo)
third_party/clickdeck/      código de terceiros vendorizado (MIT) — ver NOTICE.md
```
