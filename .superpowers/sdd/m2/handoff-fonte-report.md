# Handoff pra IA — HTML vem do arquivo fonte, não do DOM vivo (m2/handoff-fonte)

Branch `m1-espinha-dorsal`, partindo do HEAD `cff1246`. Corrige um defeito descoberto ao consumir
de verdade o artefato do handoff (lendo o JSON como se fosse a IA que executa o pedido): o campo
`html` vinha de `el.outerHTML`, o DOM VIVO — mas quem consome o pedido edita o ARQUIVO FONTE, que é
outra coisa.

## O defeito

Comparação real (artefato vs. arquivo, linha 406 do projeto que revelou o problema):

**Arquivo:**
```html
<a class="btn btn-primary" data-cta>Acessar o gerador</a>
```

**JSON entregue à IA (ANTES desta correção):**
```html
<a data-zk-id="17" class="btn btn-primary" data-cta="" href="https://zark-ensaios.vercel.app"
   target="_blank" rel="noopener"
   style="color: var(--ink); background-color: var(--ink-faint); border-color: var(--lava-dark);">Acessar o gerador</a>
```

Três contaminações de origens diferentes:
1. `data-zk-id="17"` — nosso carimbo. Se a IA copiar de volta, escreve no entregável do cliente.
2. `style="…"` — o preview que `overlay.ts` aplica via `style.setProperty` após cada edição, só
   pra feedback visual. Nunca existiu no arquivo.
3. `href`/`target`/`rel` — acrescentados em runtime pelo JavaScript da PRÓPRIA página do usuário
   (o `<a>` do exemplo tinha `href` relativo/vazio no fonte; um script resolvia o destino final).

Mostrar isso como se fosse o arquivo é pior que não dar contexto nenhum — tem aparência de precisão
sem ser precisa.

**JSON entregue à IA (DEPOIS desta correção)**, para o mesmo tipo de elemento (fixture
`handoff-fonte.html`, que reproduz o cenário: `<a>` com atributos + `<script>` que acrescentaria
`href`/`target`/`rel` em runtime):
```json
{
  "seletor": ".btn",
  "xpath": "/html[1]/body[1]/a[1]",
  "zkId": 1,
  "regras": [],
  "cssFacts": { "tag": "a" },
  "breakpointAtivo": null,
  "textoVisivel": "Acessar o gerador",
  "htmlNoFonte": "<a class=\"btn btn-primary\" data-cta>Acessar o gerador</a>",
  "htmlVizinhosNoFonte": "anterior: <p>antes</p> · seguinte: <div class=\"wrap\">\n    <span class=\"aninhado\">bem lá dentro</span>\n  </div>",
  "pedido": "confere o CTA",
  "linhaNoArquivo": 12,
  "criadoEm": "2026-07-30T14:00:00.000Z"
}
```
Byte a byte igual à tag no arquivo — sem carimbo, sem preview, sem atributo de runtime.

## A correção

- **`src/client/handoff.ts`**: `coletarContexto` para de montar `html`/`htmlVizinhos` a partir de
  `outerHTML`. `ContextoElemento` (o que o cliente manda pelo WebSocket) agora só tem campos de
  RUNTIME: `seletor`, `xpath`, `zkId`, `regras`, `cssFacts`, `breakpointAtivo`, `textoVisivel` —
  tudo que só existe observando a página carregada (CSSOM computado, geometria, breakpoint, texto
  renderizado), nunca a marcação em si.
- **`src/server/handoff-store.ts`**: nova função `htmlDoFonte(ctx: DocContext, zkId: number)`, que
  fatia o ARQUIVO (nunca o DOM) via `sourceCodeLocation` do `parse5` — o mesmo índice que
  `linhaDoElemento` já usava para resolver `zkId` → linha. Produz `htmlNoFonte` (fatia
  `startTag.startOffset`..`endTag.endOffset`, ou `startOffset`..`endOffset` inteiro quando não há
  tag de fechamento — void elements) e `htmlVizinhosNoFonte` (irmão anterior/seguinte, andando por
  `prev`/`next` na árvore do `parse5-htmlparser2-tree-adapter` até achar o próximo nó do tipo
  `tag`/`script`/`style`, pulando texto/comentário — equivalente a
  `previousElementSibling`/`nextElementSibling` do DOM, só que sobre a árvore do ARQUIVO). Mesmos
  limites de truncamento de antes (1500/400 chars), mesma marca `…` de corte.
- **`src/server/zkid.ts`**: `ElementoCarimbavel`/`NoDeTexto` ganham campos opcionais (`type`,
  `prev`, `next`, e o restante de `sourceCodeLocation`) — puramente aditivo, nada que já existia
  mudou de forma; é só o suficiente pra `handoff-store.ts` andar pela árvore sem precisar de um
  segundo índice.
- **`src/server/serve.ts`**: o dispatcher de `handoff` chama `htmlDoFonte(ctx, parsed.ctx.zkId)` e
  funde o resultado com o contexto de runtime ANTES de `gravarPedido` — `htmlNoFonte`/
  `htmlVizinhosNoFonte` nunca vêm do payload da rede. `ehContextoElemento` (guarda de tipo) para de
  checar `html`/`htmlVizinhos` (não existem mais) e continua sem checar `htmlNoFonte`/
  `htmlVizinhosNoFonte` (são produzidos aqui, não aceitos do cliente). Se o zkId não resolver
  contra o `DocContext` atual (arquivo mudou por fora entre a seleção e o clique), o servidor
  responde `error` em vez de gravar um pedido com HTML ausente.

## Nomes escolhidos e por quê

`htmlNoFonte` / `htmlVizinhosNoFonte` (em vez de reaproveitar `html`/`htmlVizinhos`): a orientação
era deixar explícita, no NOME do campo, a distinção entre marcação (o que o arquivo diz) e
comportamento (o que o navegador observa). Nomes considerados e descartados:
- `htmlOriginal` / `htmlReal` — "original"/"real" sugerem que o antigo `html` era uma cópia
  degradada do mesmo conceito; a mudança é de NATUREZA (arquivo vs. DOM), não de qualidade.
- `sourceHtml` — mistura idioma (o resto da API interna é PT-BR); `NoFonte` é o equivalente natural
  de "in the source" e already ecoa `linhaDoElemento`/"arquivo fonte" que o resto do módulo usa.
- `htmlNoFonte` venceu porque lido ao lado de `cssFacts`/`textoVisivel`/`breakpointAtivo` (os
  campos de runtime) a intenção fica auto-explicativa: "isto é o que está NO FONTE", contra "isto é
  o que o navegador está fazendo agora". Simetria com `htmlVizinhosNoFonte` reforça o mesmo padrão.

## Testes

- `test/client/handoff.test.ts`: `coletarContexto` não produz mais NENHUM campo de HTML
  (`html`/`htmlVizinhos`/`htmlNoFonte`/`htmlVizinhosNoFonte`) — provado por `Object.keys`, não só
  por um campo específico. Um teste dedicado aplica `style.setProperty` (simulando o preview do
  overlay) e confere que o `JSON.stringify` do contexto de runtime não contém `style="` nem
  `data-zk-id` (só o `cssFacts.color` computado, que É legítimo — descreve comportamento, não
  marcação).
- `test/fixtures/handoff-fonte.html`: fixture nova com `<p>antes</p>` (zkId 0, SEM atributos),
  `<a class="btn btn-primary" data-cta>` (zkId 1, COM atributos), `<div class="wrap">` (zkId 2)
  envolvendo `<span class="aninhado">` (zkId 3, AninhaDO), `<p class="depois">` (zkId 4), e um
  `<script>` que acrescentaria `href`/`target`/`rel` no `<a>` SE fosse executado num navegador
  (nunca é: só `parse5` lê o arquivo).
- `test/server/handoff-store.test.ts` (`describe('htmlDoFonte…')`):
  - `htmlNoFonte` bate BYTE A BYTE com o arquivo pros três elementos exigidos (sem atributos, com
    atributos, aninhado).
  - Nenhum `data-zk-id` em nenhuma fatia (as cinco).
  - Atributo posto por JS em runtime (`href`/`target`/`rel`) não aparece.
  - Preview de estilo (`style="…"`) não aparece.
  - Vizinhos vêm do fonte, incluindo truncamento no limite com a marca de corte, e o caso sem
    irmãos (`(nenhum irmão)`).
  - `zkId` inexistente devolve `null`.
  - Plural: dois zkIds produzem `htmlNoFonte` distintos, cada um batendo com sua própria posição.
  - `describe('artefato gravado por inteiro…')`: pipeline completo (runtime + `htmlDoFonte` +
    `gravarPedido`) — o JSON GRAVADO NO DISCO, serializado por inteiro (não campo a campo), não
    contém `data-zk-id` nem `style=`.
- `test/server/serve-handoff.test.ts`: os dois testes de integração existentes ganharam asserções
  de `htmlNoFonte` (igual byte a byte à tag em `minimo.html`) e de ausência de `data-zk-id` no JSON
  bruto (string inteira, não só o objeto parseado).
- `test/aceitacao-chrome.test.ts` (Chrome real): novo teste no describe de handoff — edita o estilo
  de `.hero-sub` de verdade (`ArrowUp`, gravação confirmada em disco), confirma a PRÉ-condição de
  que o preview (`style="font-size:…"`) está de fato no DOM naquele momento, e SÓ DEPOIS pede o
  handoff pro MESMO elemento. Confere que o JSON gravado não tem `data-zk-id` nem o `style` exato
  que está no DOM.

## Assertions de testes EXISTENTES alteradas (regra 3 — reportado antes de mexer)

A correção troca o formato do payload (`ContextoElemento` perde `html`/`htmlVizinhos`; o registro
gravado ganha `htmlNoFonte`/`htmlVizinhosNoFonte` em vez deles) — mudança de contrato pedida pelo
próprio escopo desta tarefa, não uma tentativa de fazer um teste passar. Alterações, por arquivo:

- `test/client/handoff.test.ts`: helper `ctxDe`/literais dos testes removem `html`/`htmlVizinhos`
  (campos que não existem mais no tipo). Dois testes que existiam só pra checar truncamento de
  `html`/`htmlVizinhos` (`'elemento com HTML gigante é truncado…'` e as asserções de
  `htmlVizinhos` dentro de `'…vizinhos gigantes truncam…'`) foram removidos — a RESPONSABILIDADE de
  truncar HTML mudou de módulo (agora vive em `handoff-store.ts`, coberta lá contra um arquivo
  real); o teste de truncamento de `textoVisivel` (que continua no cliente) foi preservado.
- `test/server/handoff-store.test.ts` / `test/server/serve-handoff.test.ts`: helpers `ctxDe`
  perdem `html`/`htmlVizinhos`; testes que chamam `gravarPedido` passam a montar
  `ContextoComFonte` (novo helper `ctxComFonteDe`) em vez de `ContextoElemento` cru, porque
  `gravarPedido` agora exige os campos de fonte. Nenhuma asserção sobre COMPORTAMENTO de
  `gravarPedido` (nome de arquivo, fila, `.gitignore`, saneamento) mudou — só o formato do
  `ctx` de entrada.

## Bundle

Antes: 31.693 bytes. Depois: **31.435 bytes** (teto 48 KiB / 49.152 bytes) — caiu, como esperado:
o cliente não monta mais `outerHTML`/percorre irmãos/trunca HTML; essa lógica só existe agora do
lado do servidor (Node, fora do bundle do navegador).

## Falsificabilidade

Reintroduzi a contaminação diretamente em `htmlDoFonte` (temporário, revertido em seguida) —
depois de fatiar o arquivo, um `.replace` inseria `data-zk-id="${zkId}" style="color: red"` na tag
de abertura, simulando exatamente o que o `outerHTML` do DOM vivo carregava antes da correção.
Rodei `test/server/handoff-store.test.ts` + `test/server/serve-handoff.test.ts`:

```
 FAIL  test/server/handoff-store.test.ts > … nenhum data-zk-id em nenhuma fatia …
 FAIL  test/server/handoff-store.test.ts > … atributo posto por JS em runtime … NÃO aparece …
 FAIL  test/server/handoff-store.test.ts > … preview de estilo … não aparece …
 FAIL  test/server/handoff-store.test.ts > … plural: dois zkIds diferentes produzem htmlNoFonte …
 FAIL  test/server/handoff-store.test.ts > artefato gravado por inteiro … não contém data-zk-id …
 FAIL  test/server/serve-handoff.test.ts > … grava o pedido, devolve handoff-ok …
 FAIL  test/server/serve-handoff.test.ts > … plural: dois pedidos em zkIds diferentes …

 Test Files  2 failed (2)
      Tests  8 failed | 15 passed (23)
```

Restaurado `src/server/handoff-store.ts` a partir do backup (`git diff --stat` confirmou zero
diferença contra o commit), suíte completa voltou a 446 + 1 todo / 11 Chrome, `typecheck` limpo.

## Auto-revisão

- Nenhum `any`, `@ts-ignore`/`@ts-expect-error`, nem relaxamento de `tsconfig.json` (`git diff
  --stat -- tsconfig.json` vazio; grep de `\bany\b` em `src/` só bate num COMENTÁRIO pré-existente
  em `convention.ts`, não relacionado a esta mudança).
- `ContextoElemento` (campos de runtime) e `ContextoComFonte` (runtime + fonte) são dois tipos
  distintos — `gravarPedido` exige `ContextoComFonte`, então é impossível, no nível de tipo, gravar
  um pedido sem `htmlNoFonte`/`htmlVizinhosNoFonte` resolvidos pelo servidor.
- `htmlDoFonte` devolve `null` (não lança, não inventa HTML vazio) quando o `zkId` não resolve —
  `serve.ts` trata isso como erro explícito pro cliente, nunca grava um pedido capenga.
- Nada regrediu: setas (`teclado: ArrowUp…`), edição de texto, diálogo de N elementos, barra,
  reposicionamento e o resto do handoff (linha real, XPath, fila que acumula, `.gitignore`)
  continuam cobertos e verdes, em `npm test` e em `npm run test:chrome`.
