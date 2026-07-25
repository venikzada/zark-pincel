# Task 7 — Política de gravação e contagem de alvos — RELATÓRIO

## Status final: DONE (após adjudicação do controlador — ver seção "Resolução" no fim)

## Status original ao reportar: NEEDS_CONTEXT (bloqueado, não commitado)

Transcrevi o Step 1 (teste) e o Step 3 (implementação) verbatim do brief
`task-7-brief.md`, rodei o ciclo TDD como instruído e encontrei um conflito
real entre o teste e a implementação/fixture — não um erro de transcrição
minha. Documentei tudo abaixo e **não commitei** nada, conforme a regra 2
("Nunca dobre a implementação para um teste passar... PARE e reporte
NEEDS_CONTEXT explicando o conflito. Quem decide é o controlador.").

## O que foi feito

1. Criado `test/server/policy.test.ts` — transcrição exata do Step 1 do brief.
2. Rodado `npx vitest run test/server/policy.test.ts` → falhou como esperado
   (`Cannot find module '../../src/server/policy.js'`) — Step 2 confirmado.
3. Criado `src/server/policy.ts` — transcrição exata do Step 3 do brief
   (`countTargets`, `decide`, `execute`, tipos `PatchRequest`/`Decision`).
4. Rodado `npx vitest run test/server/policy.test.ts` novamente (Step 4) →
   **8 de 9 testes passam, 1 falha**. Ver detalhe do conflito abaixo.
5. Rodado `npm run typecheck` → encontrado um segundo problema, mecânico (não
   de lógica): erro de tipo em `test/server/policy.test.ts` porque
   `expect(d.level).toBe(4)` não estreita a união discriminada `Decision`
   para o TypeScript (só `if`/assertion function estreitam). Resolvido com
   cast explícito e nomeado, conforme a regra 1 do projeto ("Diante de erro
   de tipo, estreite com cast EXPLÍCITO e nomeado, comentando o motivo
   REAL"). Ver diff abaixo — não altera nenhuma asserção nem valor esperado,
   só corrige o motivo (estreitamento de tipo) que de fato existe.
6. **Não commitei** — Step 5 do brief pede commit só depois de "PASS, 9
   testes", e isso não foi alcançado por um conflito genuíno, não por falha
   minha de execução.

## O conflito (o motivo do bloqueio)

Teste (verbatim do brief, `decide` describe block):

```ts
it('nível 3 quando a regra não existe naquele @media', () => {
  const d = decide(ctx, req({ media: '(max-width: 600px)', prop: 'font-size' }))
  expect(d.level).toBe(3)
  expect(d.kind).toBe('create-rule')
})
```

`req` base (mesmo describe block): `selector: '.titulo'`, `targetSelector:
'.titulo'`. Então a requisição final é: seletor `.titulo`, propriedade
`font-size`, media `(max-width: 600px)`.

Fixture `test/fixtures/minimo.html` (já existente, de Tasks anteriores, e
confirmado nos "FATOS DO FIXTURE" que recebi no meu brief de tarefa):

```css
@media (max-width: 600px) {
  .titulo { line-height: 1.1; }
}
```

A regra `.titulo` **já existe** dentro desse `@media` exato — só não tem a
declaração `font-size` (tem `line-height`). Confirmei isso com um script de
debug isolado chamando `findRule(ctx, '.titulo', '(max-width: 600px)')`
diretamente (de `src/server/convention.ts`, Task 4, já commitada):

```
rule found: .titulo { line-height: 1.1; }
nodes: [ 'line-height:1.1' ]
```

Pela política documentada no próprio `decide()` do brief (e pela definição
dos 4 níveis dada no meu prompt de tarefa: nível 2 = "regra existe mas a
propriedade não", nível 3 = "regra não existe naquele @media"), esse cenário
é **exatamente** o nível 2 (`add-decl`): a regra `.titulo` existe no
`@media (max-width: 600px)`, só falta a declaração `font-size`. `decide()`
retorna `{ level: 2, kind: 'add-decl' }`, e o teste espera `{ level: 3, kind:
'create-rule' }`.

O nome do teste ("regra não existe naquele @media") é factualmente falso
para este fixture — a regra existe, só a propriedade específica não. Ou o
teste deveria mirar em um seletor/media onde a regra `.titulo` realmente não
existe (não há combinação assim no fixture atual, já que `.titulo` aparece
nos dois `@media` blocks), ou a fixture deveria ganhar um terceiro `@media`
sem `.titulo`, ou o valor esperado do teste está simplesmente errado e
deveria ser nível 2.

**Não alterei o teste, a implementação, nem a fixture** para resolver isso —
essa é uma decisão de produto (qual dos quatro níveis é o correto aqui), e
errar essa decisão é precisamente o risco que este brief descreve como
catastrófico ("a ferramenta escreve no lugar errado do arquivo de um cliente
real").

## Correção mecânica aplicada (não é o conflito acima — sancionada pela regra 1)

`npm run typecheck` falhava independentemente do problema de lógica acima:

```
test/server/policy.test.ts(61,14): error TS2339: Property 'reason' does not
exist on type 'Decision'.
```

Motivo real: `expect(d.level).toBe(4)` é uma chamada de função comum para o
TypeScript — ele não sabe que ela implica `d.level === 4` em runtime, então
o tipo de `d` continua sendo a união `Decision` inteira na linha seguinte, e
o campo `reason` só existe no ramo `level: 4`. Apliquei um cast explícito e
nomeado, comentado com o motivo real, sem alterar nenhuma asserção:

```diff
     expect(d.level).toBe(4)
     expect(d.kind).toBe('inline')
-    expect(d.reason).toBeTruthy()
+    // expect(...).toBe(4) não estreita o tipo de união discriminada para o TS —
+    // só um `if`/assertion function faz isso. Cast explícito e nomeado para o
+    // único ramo que tem `reason`, já confirmado acima em runtime pelas duas asserções.
+    const inlineDecision = d as Extract<Decision, { level: 4 }>
+    expect(inlineDecision.reason).toBeTruthy()
```

Também adicionei `type Decision` ao import de `../../src/server/policy.js`
para poder nomear o cast.

Depois dessa correção, `npm run typecheck` termina limpo.

## Comandos rodados e saída real

### Step 2 — ver falhar

```
$ npx vitest run test/server/policy.test.ts
 FAIL  test/server/policy.test.ts [ test/server/policy.test.ts ]
Error: Failed to load url ../../src/server/policy.js ... Does the file exist?
 Test Files  1 failed (1)
      Tests  no tests
```

### Step 4 — ver passar (primeira rodada, antes da correção de typecheck)

```
$ npx vitest run test/server/policy.test.ts
 ❯ test/server/policy.test.ts (9 tests | 1 failed) 7ms
   × decide > nível 3 quando a regra não existe naquele @media 3ms
     → expected 2 to be 3 // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 8 passed (9)
```

### `npm run typecheck` (antes da correção)

```
test/server/policy.test.ts(61,14): error TS2339: Property 'reason' does not
exist on type 'Decision'.
```

### `npm run typecheck` (depois da correção do cast)

```
> zark-pincel@0.1.0 typecheck
> tsc --noEmit
(saída vazia — limpo)
```

### Rodada final — estado atual

```
$ npx vitest run test/server/policy.test.ts
 Test Files  1 failed (1)
      Tests  1 failed | 8 passed (9)
   (única falha: 'decide > nível 3 quando a regra não existe naquele @media')

$ grep -rnE "as any|: any\b|@ts-ignore|@ts-expect-error" src/ test/
(vazio)
```

## Desvios do brief e por quê

1. **Não commitei.** O brief pede commit no Step 5 condicionado a "PASS, 9
   testes" no Step 4, o que não foi alcançado. Commitar um estado com teste
   vermelho, ou alterar teste/implementação sem aval, violaria as regras 2 e
   3 do projeto.
2. **Adicionei um cast explícito e nomeado** em `test/server/policy.test.ts`
   (import de `type Decision` + `d as Extract<Decision, { level: 4 }>`) para
   destravar `npm run typecheck`, que é gate obrigatório antes de declarar
   DONE. Essa correção é puramente mecânica (estreitamento de tipo), não
   toca em nenhuma asserção, valor esperado ou comportamento em runtime — é
   exatamente o tipo de correção que a regra 1 do projeto prescreve
   ("Diante de erro de tipo, estreite com cast EXPLÍCITO e nomeado").
3. Tudo o mais (`src/server/policy.ts` inteiro, e o resto de
   `test/server/policy.test.ts`) é transcrição literal do brief, sem
   nenhuma alteração de lógica.

## Auto-revisão do diff

- `src/server/policy.ts`: idêntico ao Step 3 do brief, char por char, com os
  imports (`css-select`, tipos de `postcss`, `DocContext`, `findMedia`/
  `findRule`/`parseMediaQuery` de `convention.js`, `Editor` de `apply.js`)
  todos batendo com o que já existe nos módulos das Tasks 2–6. Nenhum `any`,
  `@ts-ignore` ou `@ts-expect-error`. Nenhum `!important` gerado — `execute`
  lança erro se `req.value` contém a string `!important`, e nenhum teste
  tenta contornar isso.
- `test/server/policy.test.ts`: idêntico ao Step 1 do brief, exceto pelo
  cast mecânico descrito acima (uma linha de import + 3 linhas no teste de
  nível 4, todas comentadas com o motivo real).
- `countTargets` devolve `0` tanto para seletor vazio (`if (!selector.trim())
  return 0`) quanto para seletor inválido (`try/catch` em volta de
  `CSSselect.selectAll`) — bate com a exigência do meu prompt de tarefa de
  nunca explodir em seletor inválido.
- O teste "nível 3 no @media: o valor do desktop fica INTACTO" (a garantia
  central do produto, segundo meu prompt de tarefa) usa `.titulo` com
  `media: '(max-width: 600px)'` e `prop: 'font-size'` — mas devido ao mesmo
  fato de fixture acima (a regra `.titulo` já existe nesse `@media`, com
  `line-height`), `decide()` para essa requisição específica retorna nível 2
  (`add-decl`), não nível 3 (`create-rule`) como o teste supõe implicitamente
  no comentário ("nível 3 no @media"). Esse teste **passa** mesmo assim,
  porque `execute()` no caminho `add-decl` chama `ed.addDecl(rule, 'font-size',
  '24px')`, que acrescenta a declaração dentro da regra `.titulo` já
  existente no `@media (max-width: 600px)`, preservando intocado o
  `font-size: clamp(...)` do bloco raiz — o resultado observável (valor do
  desktop intacto, valor do mobile presente no bloco certo) é o mesmo que o
  teste verifica, mas por um caminho de política (nível 2) diferente do que
  o rótulo do teste sugere (nível 3). Isso reforça que o teste "nível 3"
  companheiro, que falha, tem o rótulo/expectativa desalinhados com o
  fixture, e não é um acaso isolado — o padrão se repete nos dois testes que
  usam `.titulo` + `(max-width: 600px)`.

## Pergunta para o controlador

Como resolver o teste `'nível 3 quando a regra não existe naquele @media'`?
Três caminhos possíveis, cada um uma decisão de produto que não me cabe
tomar sozinho:

(a) O valor esperado do teste está errado — deveria ser nível 2
    (`add-decl`), já que a regra `.titulo` existe nesse `@media` (só falta a
    declaração `font-size`). Alterar a asserção esperada.

(b) A fixture deveria ganhar uma terceira condição — ex.: um seletor que
    realmente não existe em nenhum `@media` (ex.: `.chip` dentro de
    `(max-width: 600px)`), e o teste deveria usar esse seletor/media em vez
    de `.titulo`.

(c) Algum outro entendimento da política de nível 2 vs. 3 que eu não
    enxerguei — nesse caso preciso de esclarecimento sobre a definição
    pretendida antes de tocar em qualquer código.

Aguardo direção antes de alterar teste, implementação ou fixture, e antes de
commitar.

## Resolução (adjudicação do controlador)

O controlador confirmou o diagnóstico — regra `.titulo` de fato existe nos
dois blocos `@media` do fixture, o defeito era do teste no brief, não da
implementação — e decidiu pela opção (b) da minha pergunta: usar um seletor
que genuinamente não existe naquele `@media` (`.chip`, que só existe na
raiz), em vez de mudar o valor esperado do nível. `src/server/policy.ts` e
`test/fixtures/minimo.html` não foram tocados, como instruído.

Três mudanças aplicadas em `test/server/policy.test.ts`, todas dentro do
escopo exato que o controlador especificou:

1. **Teste `'nível 3 quando a regra não existe naquele @media'`** (describe
   `decide`) — trocado `.titulo` por `.chip` (seletor + targetSelector) na
   requisição, mantendo `media: '(max-width: 600px)'` e `prop: 'font-size'`.
   `.chip` existe na raiz mas em nenhum `@media`, então `findRule` agora
   genuinamente não encontra nada e `decide` devolve nível 3. Nome do teste
   mantido — agora ele descreve com precisão o que exercita.

2. **Describe `execute`:**
   - Renomeado `'nível 3 no @media: o valor do desktop fica INTACTO'` para
     `'nível 2 dentro de @media: o valor do desktop fica INTACTO'` — as
     asserções não mudaram (continuam sendo a garantia central do produto:
     editar mobile não achata o valor do desktop), só o nome, que estava
     enganoso porque esse cenário sempre foi nível 2 (a regra `.titulo` já
     existe no `@media`, só falta `font-size`).
   - Acrescentado o teste novo `'nível 3 dentro de @media: cria a regra sem
     contaminar a regra da raiz'`, usando `.chip` + `media: '(max-width:
     600px)'` + `prop: 'font-size'`. Ele roda `execute` de ponta a ponta e
     verifica três coisas: (a) o bloco `@media (max-width: 600px)` passa a
     conter `.chip` com `font-size: 12px`; (b) a regra `.chip` original na
     raiz continua exatamente `.chip { display: inline-block; padding: 4px
     8px }`, sem alteração; (c) o resultado reparseia sem erro. Esse é o
     caminho de nível 3 que antes não tinha nenhuma cobertura via `execute`
     (só era exercitado — incorretamente rotulado — via nível 2).

3. **Cast trocado por estreitamento idiomático** no teste `'nível 4 só
   quando não há seletor utilizável'`: removido `const inlineDecision = d as
   Extract<Decision, { level: 4 }>` e o import de `type Decision`. No lugar,
   `expect(d.kind).toBe('inline')` seguido de `if (d.kind === 'inline') {
   expect(d.level).toBe(4); expect(d.reason).toBeTruthy() }` — o TypeScript
   estreita a união sozinho dentro do `if`, sem cast, e a asserção de fora
   garante que o ramo é de fato alcançado em runtime (se `decide` algum dia
   parar de devolver `kind: 'inline'` para seletor vazio, o teste falha na
   primeira linha, não silenciosamente por dentro de um `if` que nunca
   entra).

### Saída real dos quatro comandos de verificação, depois da correção

**1. `npx vitest run test/server/policy.test.ts`**

```
 ✓ test/server/policy.test.ts (10 tests) 5ms

 Test Files  1 passed (1)
      Tests  10 passed (10)
```

(9 testes do brief + 1 novo teste de nível 3 via `execute`, todos verdes.)

**2. `npm run typecheck`**

```
> zark-pincel@0.1.0 typecheck
> tsc --noEmit
```

(saída vazia — limpo, sem erros)

**3. `npm test`**

```
 ✓ test/fixtures.test.ts (2 tests) 3ms
 ✓ test/server/css-offsets.test.ts (8 tests) 2ms
 ✓ test/server/load.test.ts (4 tests) 17ms
 ✓ test/server/apply-decl.test.ts (8 tests) 20ms
 ✓ test/server/convention.test.ts (7 tests) 31ms
 ✓ test/server/apply-media.test.ts (7 tests) 32ms
 ✓ test/server/policy.test.ts (10 tests) 15ms

 Test Files  7 passed (7)
      Tests  46 passed (46)
```

**4. `grep -rnE "as any|: any\b|@ts-ignore|@ts-expect-error" src/ test/`**

```
(sem saída — grep devolveu exit code 1, sem nenhuma ocorrência)
```

### Commit

```
git add src/server/policy.ts test/server/policy.test.ts
git commit -m "feat: política de gravação em 4 níveis com contagem de alvos"
```

Hash: `98d32d8`. Relatório desta rodada commitado separadamente em `e710cb8`
(seguindo o padrão já estabelecido no repositório de commitar
`taskN-report.md` como `docs:` à parte, force-adicionado por estar sob
`.superpowers/` no `.gitignore`).

## Rodada de revisão — dois achados Important (cobertura, não lógica)

A revisão aprovou a implementação e a fidelidade da adjudicação anterior,
mas apontou dois achados Important: em ambos **o código estava certo**, só
a cobertura de teste é que não exercitava a guarda de verdade. Não toquei
em `src/server/policy.ts` nem no fixture nesta rodada — confirmado por
`git diff` vazio nos dois antes de commitar.

### Achado 1 — `'nunca escreve !important'` nunca enviava `!important`

O teste original passava `value: '34px'` e conferia que a saída não continha
`!important` — verdade trivial, já que ninguém pediu isso. A guarda em
`execute()` (`if (req.value.includes('!important')) throw ...`) ficava sem
nenhuma cobertura de que ela de fato dispara.

Mantive o teste original (edição normal não introduz `!important` — cobre um
lado) e acrescentei um teste irmão, `'rejeita !important lançando, em vez de
silenciosamente gravar'`, que chama `execute` com `value: '34px !important'`
e assere `toThrow()` — cobre o outro lado, exercitando a guarda de verdade.

### Achado 2 — teste de nível 3 não alcançava `ensureMedia`

O teste de nível 3 existente usa `media: '(max-width: 600px)'`, que já
existe no fixture — então `execute` entra por `findMedia` → `addRuleTo` e
nunca chega em `ensureMedia`/`parseMediaQuery`. Mantive esse teste como
estava (ele prova corretamente a não contaminação da regra da raiz) e
acrescentei dois testes novos:

**(a)** `'nível 3 num @media que ainda não existe: ensureMedia cria o bloco
na posição certa'` — pede `.titulo` com `media: '(max-width: 480px)'`
(ausente do fixture) e `prop: 'font-size'`. Roda `execute` de ponta a ponta
e assere: existe `@media (max-width: 480px)` na saída com `.titulo` e
`font-size: 18px` dentro; a ordem dos três blocos no arquivo final é
900 → 600 → 480 (`i900 < i600 < i480`), coerente com a convenção
desktop-first detectada em `detectConvention`; e o resultado reparseia.
Rodei o teste e ele passou de primeira — confirma que `ensureMedia` (Task 6,
já commitada) ancora corretamente o novo bloco de 480px logo após o de
600px (o `bp` imediatamente maior), sem precisar de nenhum ajuste na
implementação.

**(b)** `'media query não dimensional é recusada — nunca recebe escrita
automática'` — pede `.titulo` com `media: '(prefers-color-scheme: dark)'`.
`decide()` retorna nível 3 corretamente (nenhuma regra `.titulo` existe sob
essa media, então `findRule` não encontra nada). `execute()` então cai no
ramo `create-rule` com `d.media !== null`; `findMedia` não encontra o bloco
(não existe no fixture); `parseMediaQuery('(prefers-color-scheme: dark)')`
devolve `null` (não é `min-width`/`max-width` em px); a guarda
`if (!parsed) throw ...` dispara. Assere `execute(...)` lança — prova que a
ferramenta nunca escreve automaticamente dentro de uma media query que não
seja dimensional.

### Menores, aplicados porque saíram baratos

- `countTargets`: novo teste `'seletor sintaticamente inválido devolve 0 em
  vez de lançar'`, usando o seletor quebrado `:::inválido[` — assere que não
  lança e que devolve `0`, fechando cobertura do ramo `catch`.
- `decide` nível 4: acrescentada `expect(d.targets).toBe(0)` dentro do
  `if (d.kind === 'inline')` já existente (o `targetSelector` da requisição
  é `''`, e `countTargets` devolve `0` para seletor vazio sem precisar
  chamar `CSSselect`).

### Saída real dos quatro comandos, depois desta rodada

**1. `npx vitest run test/server/policy.test.ts`**

```
 ✓ test/server/policy.test.ts (14 tests) 9ms

 Test Files  1 passed (1)
      Tests  14 passed (14)
```

(10 testes da rodada anterior + 4 novos desta rodada — !important-throws,
ensureMedia-novo-bloco, media-não-dimensional-recusada,
countTargets-seletor-inválido — todos verdes na primeira execução, sem
nenhum ajuste de implementação.)

**2. `npm run typecheck`**

```
> zark-pincel@0.1.0 typecheck
> tsc --noEmit
```

(saída vazia — limpo)

**3. `npm test`**

```
 ✓ test/fixtures.test.ts (2 tests) 3ms
 ✓ test/server/css-offsets.test.ts (8 tests) 4ms
 ✓ test/server/load.test.ts (4 tests) 23ms
 ✓ test/server/convention.test.ts (7 tests) 31ms
 ✓ test/server/apply-media.test.ts (7 tests) 30ms
 ✓ test/server/apply-decl.test.ts (8 tests) 28ms
 ✓ test/server/policy.test.ts (14 tests) 25ms

 Test Files  7 passed (7)
      Tests  50 passed (50)
```

**4. `grep -rnE "as any|: any\b|@ts-ignore|@ts-expect-error" src/ test/`**

```
(sem saída — grep devolveu exit code 1, sem nenhuma ocorrência)
```

### Verificação de escopo antes de commitar

```
$ git diff -- src/server/policy.ts
(vazio)
$ git diff -- test/fixtures/minimo.html
(vazio)
$ git status --short
 M test/server/policy.test.ts
```

Só `test/server/policy.test.ts` foi tocado nesta rodada, como instruído.

### Commit desta rodada

Hash e mensagem registrados na resposta final ao controlador.
