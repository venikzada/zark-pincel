# ZARK Pincel — editor visual com write-back cirúrgico

> **Spec de design.** Nome do produto é provisório.
> Data: 2026-07-25 · Autor: Renan + Claude · Status: aguardando revisão do Renan
> Pesquisa de base: 2.941 linhas de relatório interno, 4 agentes, 13 POCs executados. Síntese pública em [`POR-QUE-ASSIM.md`](../../POR-QUE-ASSIM.md).

---

## 1. Problema

Renan gera sites HTML estáticos com o Claude Code (via `zark-skill`). Quando quer um ajuste visual — mudar um texto, aumentar uma fonte, reposicionar um bloco, trocar uma cor — descrever isso em português para a IA custa em média 5 idas e voltas, porque a IA não sabe a qual elemento ele se refere. É caro em tokens e frustrante em tempo, e o pior caso são mudanças triviais ("põe um quadradinho aqui").

## 2. Solução em uma frase

Um comando local que serve o HTML com um overlay de edição por cima; o que o editor resolve sozinho é gravado **cirurgicamente no arquivo fonte** (na regra CSS certa, dentro do `@media` certo); o que ele não resolve vira um **artefato de contexto** que a IA lê com precisão.

## 3. Objetivos e não-objetivos

### Objetivos
- Editar visualmente HTML estático local e gravar no arquivo fonte preservando formatação, indentação e comentários.
- Gravar na **regra CSS existente** quando ela existe, não em `style=` inline.
- Detectar o breakpoint ativo e gravar no bloco `@media` correspondente, criando-o na posição correta se não existir.
- Preservar a notação do autor: `var(--lava)` continua `var(--lava)`; `clamp()` no desktop não é achatado por uma edição feita no mobile.
- Gerar contexto cirúrgico para a IA nos casos que o editor não cobre.
- Coexistir com o Claude Code editando o mesmo arquivo.

### Não-objetivos (V1)
- Previews hospedados (Lovable, v0, artifacts). Decisão do Renan: só local.
- Projetos React/Vue/framework. Só HTML estático.
- Múltiplas páginas simultâneas. Um arquivo por vez.
- Ser extensão de navegador. Ver §5.1.
- Editar elementos criados por JavaScript. Ver §9.1 — é o limite duro do projeto.

## 4. Decisões travadas

| # | Decisão | Consequência técnica |
|---|---|---|
| 1 | Só HTML local, escreve no arquivo | Servidor Node local; sem loja de extensão |
| 2 | Handoff pra IA: clipboard **e** fila em arquivo | Dois consumidores do mesmo artefato de contexto |
| 3 | Arrastar com **snap ao layout** | Gesto vira `order`/`gap`/`margin`/alinhamento. **Nunca** `position:absolute` |
| 4 | Grava no `@media` do breakpoint ativo | Precisa detectar a convenção do arquivo (§7.4) |
| 5 | V1 cobre texto, cor/efeito, espaço/layout e estrutura | Escopo largo, entregue em camadas (§8) |
| 6 | Regra que atinge N elementos: **avisa e deixa escolher** | Servidor precisa contar alvos antes de gravar (§7.3) |
| 7 | Rede de segurança: **git, um commit por edição** | Ferramenta faz `git init` se preciso, perguntando antes |
| 8 | M1 é espinha dorsal com um controle só | Prova o motor antes de investir em UI |

## 5. Arquitetura

### 5.1 Por que CLI local e não extensão de Chrome

Uma extensão não escreve em arquivo arbitrário — precisaria do mesmo daemon Node de qualquer forma, somando o custo do MV3 (service worker que morre, CSP, distribuição fora da loja). E o parser que resolve o problema real (`parse5` com localização de origem) roda em Node, não em extensão. A extensão só ganharia um ícone de liga/desliga.

**Confirmado empiricamente:** o CDP é dispensável. O resolvedor de cascata rodando na própria página (`el.matches()`) produz o mesmo conjunto de regras casadas que o `CSS.getMatchedStylesForNode` do Chrome. Portanto: Chrome normal do usuário, **sem `--remote-debugging-port`, sem perfil separado, sem flag**.

### 5.2 Pipeline de uma edição

```
zark-pincel .        →  servidor local + abre o Chrome
```

| # | Onde | O quê |
|---|---|---|
| 1 | Servidor | Lê o arquivo. `parse5` monta a árvore com `sourceCodeLocationInfo` — offset de tag, atributo e nó de texto |
| 2 | Servidor | Extrai o `<style>` por offset (`startTag.end` → `endTag.start`); `postcss` lê os offsets de cada regra e declaração. **Nunca `.toString()`** |
| 3 | Servidor | `magic-string` injeta `data-zk-id` **só na cópia servida**, mais `window.__ZK_RULES` (offsets absolutos) e o `sha` do original |
| 4 | Navegador | Overlay em Shadow DOM fechado, no top layer via **Popover API** (`popover=manual`) |
| 5 | Navegador | Ao clicar, resolve a cascata com `el.matches()` sobre `__ZK_RULES` |
| 6 | Navegador | `matchMedia()` determina o breakpoint ativo; badge exibe qual |
| 7 | Navegador | Envia `{zkId, prop, valor, breakpoint, sha}` |
| 8 | Servidor | Conta os alvos da regra. `> 1` ⇒ devolve pergunta ao overlay antes de gravar |
| 9 | Servidor | Aplica a política de gravação (§7.3) |
| 10 | Servidor | Detecta convenção de breakpoint e insere na ordem correta (§7.4) |
| 11 | Servidor | Confere `sha` → escreve tmp + `rename` atômico → commit git. `sha` divergente ⇒ **409** |
| 12 | Servidor | `chokidar` observa o arquivo; mudança externa reindexa e re-resolve a seleção **por seletor CSS** |

**Achado que elimina uma classe de bugs:** o carimbo `data-zk-id` nunca precisa ser removido, porque só existe na cópia servida em memória. O disco jamais o vê.

### 5.3 Módulos

| Módulo | Responsabilidade | Depende de |
|---|---|---|
| `server/serve.ts` | HTTP, injeção do overlay, cópia carimbada | `parse5`, `magic-string` |
| `server/index.ts` | Índice DOM→offset e CSS→offset do arquivo | `parse5`, `postcss` |
| `server/policy.ts` | **Decide onde gravar.** O coração do produto | `specificity`, `css-select` |
| `server/write.ts` | Aplica patches num único `MagicString`, grava atômico | `magic-string` |
| `server/git.ts` | `init` (com confirmação), commit por edição | `git` CLI |
| `server/watch.ts` | Reconciliação com edições externas | `chokidar` |
| `server/channel.ts` | Canal servidor↔overlay | `@stagewise/karton` (MIT) ou WebSocket próprio |
| `client/overlay.ts` | Shadow DOM, Popover, hover/seleção | — |
| `client/cascade.ts` | Resolve cascata in-page sobre `__ZK_RULES` | — |
| `client/panel.ts` | Painel de propriedades, badge, diálogo de N alvos | — |
| `client/handoff.ts` | Gera artefato de contexto + clipboard + fila | fork ClickDeck |

Cada módulo deve ser compreensível e testável sozinho. `policy.ts` é o único com lógica de negócio real e recebe testes desproporcionais ao seu tamanho.

## 6. Reuso: o que vem de onde

Síntese pública da descoberta em [`POR-QUE-ASSIM.md`](../../POR-QUE-ASSIM.md).

> **Errata (2026-07-30, na preparação do repositório público).** A tabela abaixo é o
> planejamento aprovado em 2026-07-25, não o que foi de fato executado. Do que está
> previsto aqui, **só o ClickDeck (MIT) rendeu código de terceiro nesta árvore**, em
> `third_party/clickdeck/`. O diretório `third_party/visbug/` **nunca foi criado**: os
> itens Apache-2.0 acabaram reimplementados do zero ou não implementados, e as técnicas
> da linha seguinte não geram obrigação de licença. De `stagewise`, nada foi copiado —
> nem o pacote MIT. As linhas ficam como registro da decisão de licença tomada na época.

| Origem | Licença | Uso |
|---|---|---|
| **ClickDeck** | MIT | Fork: gerador de prompt (`unified-prompt.ts`, `intent-prompt.ts`), `change-summary.ts`, `css-facts.ts`, snap ao layout (`intent-ghost.ts:60-142`), `selection.ts` |
| **VisBug** | Apache-2.0 | Cópia em `third_party/visbug/` com header de modificação: `measurements.js`, `deepElementFromPoint`, `getStyles`+`desiredPropMap`, `getComputedBackgroundColor`, `box-model.element.js`, contraste APCA |
| **VisBug** | — | Técnicas (sem obrigação): Popover API para top layer, shadow closed + `adoptedStyleSheets`, feature-como-factory-com-teardown |
| **stagewise** | MIT (`packages/karton` apenas) | Canal RPC tipado bidirecional sobre WebSocket |
| **stagewise** | AGPL — **não copiar** | Reimplementar as ideias: contexto como artefato em disco, envelope `<file><metadata>`, `<user-msg>` por último, anexo íntegro vs menção resumida, XPath posicional + recorte de tela como par anti-ambiguidade |

**Obrigações de licença:**
- Apache-2.0 (VisBug): cópia da LICENSE em `third_party/visbug/`, header "Modified by ZARK" em cada arquivo copiado, NOTICE próprio. Permissiva, não copyleft — nosso código pode ser fechado. **Proibido usar os nomes "VisBug" ou "Google".**
- AGPL (stagewise): nenhum código de `apps/browser/**`, `stage-ui`, `icons`, `website`, `update-server`, `stagewise-cli`, `deprecated-cli`. `agent-core` e `agent-shell` são zona cinza (MIT no `package.json` × AGPL na raiz, `private:true`) — **estudar, não copiar**.
- MIT (ClickDeck, karton): atribuição no NOTICE.

**Correções a aplicar no código forkado do ClickDeck:**
- `style-actions.ts:453,461` usam `\\d` onde deveria ser `\d` — imagem com `width:50%` vira `70px`.
- `intent-prompt.ts:596,619,725` furam o type system com `(input as any).__promptLanguage`.

## 7. Regras de gravação

### 7.1 Invariantes do acervo (medidos em 6 arquivos reais)

- **Exatamente 1 bloco `<style>`** por arquivo. Sem `@import`, sem folha própria externa.
- **Variáveis CSS sempre presentes** (9 a 62 por arquivo).
- **2 a 6 blocos `@media`**, desktop-first (`max-width`).
- **~40% das classes se repetem** (`.card` ×8, `.reveal` ×25).

### 7.2 Âncora

Consequência direta de 40% das classes repetirem: **o seletor de classe não é âncora**. A âncora é posicional — `parse5` `sourceCodeLocation` no servidor, `data-zk-id` na cópia servida, XPath posicional no artefato de contexto.

`data-zk-id` é ordinal e muda se o autor inserir um elemento acima. Portanto: **após qualquer recarga, a seleção é re-resolvida por seletor CSS, nunca pelo id guardado.**

### 7.3 Política de onde gravar

Em ordem, parando no primeiro que se aplica:

1. **Editar o valor no lugar** — a regra existe e já declara a propriedade.
2. **Adicionar a declaração** na regra mais específica que já bate no elemento.
3. **Criar regra nova** dentro do `@media` correto.
4. **Inline** — último recurso, registrado em log com o motivo.

O nível 4 só é alcançável em duas situações, ambas exibidas ao usuário antes de gravar: (a) o elemento não tem seletor estável — sem `id`, sem classe, e a posição estrutural é ambígua a ponto de um seletor posicional quebrar ao primeiro elemento inserido acima; (b) o usuário escolheu "só este" num elemento onde adicionar classe modificadora alteraria o significado semântico do HTML. Fora desses dois casos, cair em inline é **bug**, não fallback, e o teste de round-trip falha.

`specificity` desempata. **Nunca `!important`. Nunca seletor empilhado artificialmente.**

**Contagem de alvos:** antes de gravar, o servidor conta quantos elementos a regra atinge. Se `> 1`, devolve ao overlay a pergunta com a contagem; o overlay pisca os afetados e oferece [mudar todos] ou [só este → cria classe modificadora]. Sem default silencioso.

**Preservação de notação — inviolável:**
- Valor herdado nunca é achatado. Editar `font-size` no mobile escreve `34px` **dentro do `@media`**; o `clamp()` do desktop fica intacto.
- Cor nunca é convertida de notação. `var(--lava)` continua `var(--lava)`; o pega-cor oferece as variáveis do arquivo antes de hex.
- Arrasto nunca gera `position:absolute`.

### 7.4 `@media`

Convenção detectada contando `min-width` vs `max-width` no arquivo. Bloco novo entra na ordem correta: desktop-first ⇒ `max-width` decrescente; mobile-first ⇒ `min-width` crescente. Só condições dimensionais são alvo — `prefers-reduced-motion` e afins nunca recebem escrita automática.

## 8. Camadas de entrega

| Marco | Entrega | Critério de pronto |
|---|---|---|
| **M1 — espinha dorsal** | Pipeline completo dos 12 passos, **um controle só** (`font-size`) | Editar o `h1` de `zark-ensaios-landing/index.html` em largura mobile grava dentro do `@media (max-width:760px)`; o `clamp()` do desktop fica intacto; `git diff` mostra só as linhas esperadas; reparse do CSS sem erro; Claude Code continua entendendo o arquivo |
| **M2 — painel** | Tipografia, cor (com variáveis), espaçamento. Badge de breakpoint, diálogo de N alvos | Cada propriedade tem teste de round-trip; nenhuma escreve inline salvo fallback registrado |
| **M3 — estrutura** | Duplicar, deletar, esconder, trocar imagem; arrastar com snap | Nenhuma operação produz `position:absolute`; reordenar usa `order` ou move o nó |
| **M4 — handoff** | Artefato de contexto, fila, clipboard | Um roteiro fixo de 10 pedidos reais (versionado em `test/handoff-casos.md`, escrito pelo Renan a partir de dores que ele teve de fato) é executado colando a linha no Claude Code. Critério: **a maioria acerta na primeira tentativa**, e nenhum caso erra o *elemento* — errar o estilo é aceitável, errar de elemento significa que o contexto não desambiguou |

**"V1" nesta spec significa M1 a M4 completos.** Cada marco é utilizável isoladamente, mas o produto só substitui o fluxo atual do Renan quando os quatro estiverem de pé.

## 9. Riscos e limites

### 9.1 Limite duro: conteúdo gerado por JavaScript
Elemento criado em runtime existe no DOM mas não no arquivo — sem `data-zk-id`, sem âncora, sem onde gravar. **O overlay bloqueia a seleção e explica o motivo**, em vez de fingir que funcionou. Nos arquivos-alvo isso quase não ocorre (o JS faz apenas `IntersectionObserver` no `.reveal`), mas é o teto do projeto.

### 9.2 Demais riscos

| Risco | Gravidade | Mitigação |
|---|---|---|
| `postcss` `source.end.offset` é **exclusivo**; última declaração pode não ter `;` | Alta — já causou CSS quebrado no POC | Teste de regressão que **reparseia o CSS após toda escrita**. Barato e pega tudo |
| Seletor compartilhado / lista com vírgula | Média | Contagem de alvos (§7.3). Fatiar lista só com confirmação explícita |
| Claude Code reescreve o arquivo durante a edição | Média | `sha` + 409 + `chokidar` com `awaitWriteFinish`, ignorando a própria escrita |
| `data-zk-id` ordinal desloca | Média | Re-resolver por seletor após recarga |
| `el.matches()` lança em pseudo-elemento; `:hover`/`:focus` refletem estado real | Baixa | Limpeza por regex; estados tratados como variante explícita na UI |
| CSS aninhado, `@layer`, `@container` | Baixa | `postcss` parseia; detectar e degradar para "só editar valor existente" |
| Folha externa com CORS (Google Fonts) quebra o walk do CSSOM | Trivial | `try/catch`; não são editáveis mesmo |

## 10. Testes

- **Round-trip por propriedade:** editar → gravar → reparsear HTML e CSS → comparar árvore. Qualquer divergência fora do alvo é falha.
- **Golden files:** os 6 arquivos reais do acervo como corpus. Uma bateria de edições sobre cada um, com `git diff` esperado versionado.
- **Teste de não-regressão do CSS:** reparse obrigatório após toda escrita (§9.2).
- **Concorrência:** escrever pelo overlay e por fora simultaneamente; verificar 409 e reconciliação.
- **Preservação de notação:** casos dedicados para `clamp()`, `var()`, `calc()`, cores em todas as notações.
- **Política de gravação:** testes desproporcionais em `policy.ts` — é onde mora o valor e o risco.

## 11. Dependências

| Papel | Pacote | Versão |
|---|---|---|
| Parser HTML com localização | `parse5` | 8.0.1 |
| Árvore compatível com `css-select` | `parse5-htmlparser2-tree-adapter` | 8.0.1 |
| Patch por offset | `magic-string` | 1.1.0 |
| Leitor de offsets do CSS | `postcss` | 8.5.23 |
| Matching de seletor no servidor | `css-select` | 7.0.0 |
| Desempate de cascata | `specificity` | 1.0.0 |
| Watcher | `chokidar` | ^4 — **5.0.0 já disponível**, avaliar no M1 |
| Canal servidor↔overlay | `@stagewise/karton` | MIT — avaliar vs WebSocket próprio |
| Diagnóstico (dev) | `chrome-remote-interface` | 0.34.0 — opcional |

Descartados após teste: `node-html-parser`, `htmlparser2`, `angular-html-parser` — nenhum dá localização de tag, atributo **e** nó de texto.

## 12. Plano B documentado

O **Chrome DevTools Workspaces** grava edições de CSS no arquivo, inclusive em `<style>` inline (via `ResourceMapping`), sem custo nenhum. Não serve como produto porque mudanças de DOM nunca persistem, exige o usuário abrir o DevTools e conceder permissão manualmente, e não é acionável por programa. Fica registrado como caminho para o usuário avançado — os dois escrevem no mesmo arquivo e nosso watcher reconcilia — e como **ferramenta de diagnóstico**, validando nosso resolvedor contra a verdade do motor do Chrome.

Fórmula de mapeamento validada, útil para o diagnóstico:
`linhaNoHTML (1-based) = header.startLine + range.startLine + 1`

## 13. Em aberto

- Nome definitivo do produto.
- `@stagewise/karton` vs WebSocket próprio — decidir no M1, quando o canal for exercitado de verdade.
- Distribuição: pacote npm próprio, ou módulo dentro de `zark-skills`.
- Se a `zark-skill` deve subir o Pincel automaticamente ao terminar um build.
