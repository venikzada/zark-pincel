# Task 14 — Relatório

## Status: DONE

O critério de pronto do M1 está provado: os 3 testes de aceitação passam contra uma cópia do arquivo real de produção, a suíte inteira continua verde, typecheck limpo, sem `any`/`@ts-ignore`/`@ts-expect-error`. Commitado.

---

## Histórico da adjudicação

Na primeira rodada, `test/aceitacao.test.ts` (transcrito verbatim do brief) tinha 1 de 3 testes falhando. Investigando, a causa não era a implementação: a asserção `expect(readFileSync(file,'utf8')).not.toContain('99px')` do teste "sobrevive a edição concorrente" colidia com `border-radius: 999px` que já existe duas vezes em `test/fixtures/landing.html` (linhas 200 e 320) — `999px` contém a substring `99px`, então a asserção falhava sempre, mesmo com a implementação correta. Provei isso com um script de diagnóstico descartável comparando o arquivo em disco byte a byte antes/depois da resposta `conflict`: `depois === externo` deu `true`, ou seja, nenhum byte da edição rejeitada foi gravado.

Reportei NEEDS_CONTEXT sem alterar a asserção nem a implementação, com duas opções de correção. O coordenador adjudicou: o defeito é do plano (não da implementação, que fica exonerada), e mandou aplicar **as duas** correções propostas, por resolverem coisas diferentes:

- **(a)** trocar `99px` → `77px` no `req.value` e na asserção — elimina a colisão de substring com `999px`.
- **(b)** apertar a asserção pra conferir a declaração inteira (`'font-size: 77px'`) em vez do número solto (`'77px'`) — amarra o teste ao que ele realmente prova (a edição rejeitada não foi gravada), em vez de a qualquer aparição incidental do número em outra propriedade.

## Mudanças aplicadas

### 1. `test/aceitacao.test.ts` — teste "sobrevive a edição concorrente do Claude Code"

Antes (brief original):
```ts
req: { selector: '.hero h1', prop: 'font-size', value: '99px', media: null, targetSelector: '.hero h1' },
})

expect(r.type).toBe('conflict')
expect(readFileSync(file, 'utf8')).not.toContain('99px')
```

Depois:
```ts
req: { selector: '.hero h1', prop: 'font-size', value: '77px', media: null, targetSelector: '.hero h1' },
})

expect(r.type).toBe('conflict')
expect(readFileSync(file, 'utf8')).not.toContain('font-size: 77px')
```

### 2. Ajuste mecânico de tipo (já aprovado pelo coordenador, mesma classe de correção da Task 2)

`walkRules` do postcss espera callback `(rule) => false | void`; a forma do brief `() => ra++` devolve `number` e quebra `tsc --noEmit`. Trocado para bloco, sem mudar semântica:
```ts
a.root.walkRules(() => { ra++ }); b.root.walkRules(() => { rb++ })
```

### 3. Varredura por outras asserções "número/fragmento solto onde caberia a declaração inteira"

Revisei as 15 chamadas `toContain`/`toBe` restantes de `test/aceitacao.test.ts`. Nenhuma outra precisou de aperto — todas já conferem token completo e específico:

| Linha | Asserção | Por que já está apertada |
|---|---|---|
| 61 | `toContain('font-size: clamp(2.6rem, 7vw, 5.4rem);')` | declaração inteira, com `;` |
| 65 | `toContain('font-size: 34px')` | já é `prop: value`, não número solto |
| 79 | `not.toContain('data-zk-id')` | token exclusivo do carimbo interno |
| 80 | `not.toContain('__ZK_RULES')` | token exclusivo do carimbo interno |
| 83 | `not.toContain('!important')` | token exclusivo |
| 84 | `not.toContain('position: absolute')` | declaração inteira |
| 88 | `toContain('pincel: .hero h1')` | prefixo da mensagem de commit, específico |
| 127 | `toContain('font-size: 39px')` | já é `prop: value` |
| 129 | `not.toContain(';;')` | token exclusivo de CSS quebrado |

**Nenhuma asserção além da pedida foi apertada** — todas as outras já usavam a forma `prop: value` ou um token que não tem como colidir por acaso com outro conteúdo do fixture.

## Saídas reais das 4 verificações pedidas

### 1. `npx vitest run test/aceitacao.test.ts`
```
 RUN  v2.1.9 /Users/renankennedy/Projetos/Renanzk/zark-visual-editor

 ✓ test/aceitacao.test.ts (3 tests) 759ms
   ✓ M1 — critério de pronto > dez edições seguidas não degradam o arquivo 514ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
```

### 2. `npm run typecheck`
```
> zark-pincel@0.1.0 typecheck
> tsc --noEmit

(saída vazia, exit 0)
```

### 3. `npm test`
```
 ✓ test/server/write.test.ts (8 tests | 1 skipped) 10ms
 ✓ test/server/apply-decl.test.ts (8 tests) 12ms
 ✓ test/server/apply-media.test.ts (7 tests) 26ms
 ✓ test/server/stamp.test.ts (6 tests) 27ms
 ✓ test/server/policy.test.ts (14 tests) 22ms
 ✓ test/server/serve.test.ts (8 tests) 185ms
 ✓ test/server/css-offsets.test.ts (8 tests) 2ms
 ✓ test/server/convention.test.ts (7 tests) 15ms
 ✓ test/server/load.test.ts (4 tests) 17ms
 ✓ test/server/bundle.test.ts (3 tests) 21ms
 ✓ test/fixtures.test.ts (2 tests) 8ms
 ✓ test/client/cascade.test.ts (16 tests) 6ms
 ✓ test/client/overlay.test.ts (10 tests) 7ms
 ✓ test/server/git.test.ts (5 tests) 764ms
 ✓ test/aceitacao.test.ts (3 tests) 1124ms
   ✓ M1 — critério de pronto > edita o h1 do hero em largura mobile e o desktop fica intacto 361ms
   ✓ M1 — critério de pronto > dez edições seguidas não degradam o arquivo 655ms

 Test Files  15 passed (15)
      Tests  108 passed | 1 todo (109)
```
(105 testes pré-existentes + 1 todo + os 3 novos do arquivo de aceitação = 108 + 1 todo.)

### 4. `grep -rnE "as any|: any\b|@ts-ignore|@ts-expect-error" src/ test/`
```
(sem saída — exit 1, nenhuma ocorrência)
```

## Verificação independente da correção nº 1 do enunciado (`npm run pincel`)

```
$ npm run pincel -- /tmp/does-not-exist-pincel/index.html
> vite-node src/cli.ts -- /tmp/does-not-exist-pincel/index.html
✗ arquivo não encontrado: /tmp/does-not-exist-pincel/index.html
(exit 1)
```
Confirma que o script `pincel` (`vite-node src/cli.ts --`) carrega o grafo de módulos inteiro (todos os imports `.js`→`.ts`) e chega até a checagem `existsSync` do `cli.ts`, imprimindo a mensagem esperada.

## O git diff real produzido pela ferramenta no arquivo de produção

Capturado num script de diagnóstico descartável (não commitado) reproduzindo o cenário do teste 1 — edição de `.hero h1` `font-size: 34px` dentro de `(max-width: 760px)` numa cópia de `test/fixtures/landing.html`:

```
$ git log --oneline
5bbb8a3 pincel: .hero h1 @(max-width: 760px) font-size
a2119ee chore: estado antes do ZARK Pincel

$ git diff HEAD~1 HEAD
diff --git a/index.html b/index.html
index 85f9913..cb0df88 100644
--- a/index.html
+++ b/index.html
@@ -371,6 +371,7 @@
       .step { grid-template-columns: 60px 1fr; gap: 16px; }
       .step-n { font-size: 2rem; }
       .hero { padding: 64px 0 56px; }
+      .hero h1 { font-size: 34px; }
     }
     @media (prefers-reduced-motion: reduce) {
       .reveal { opacity: 1; transform: none; transition: none; }
```

Uma linha adicionada, dentro do `@media (max-width: 760px)` já existente, mensagem de commit `pincel: .hero h1 @(max-width: 760px) font-size`. Isso é exatamente o que as 7 asserções do teste 1 verificam: clamp do desktop intacto, valor novo dentro do `@media` certo, CSS reparseia com +1 regra, diff de +1 linha, nenhum `data-zk-id`/`__ZK_RULES` vazado, nenhum `!important`/`position: absolute`, commit git registrado.

## Auto-revisão do diff final

- `test/aceitacao.test.ts`: idêntico ao brief, exceto (1) `99px→77px` + asserção completa `'font-size: 77px'` (adjudicado), e (2) as duas chamadas `walkRules` em bloco (aprovado, correção de tipo).
- `package.json`: só o script `"pincel": "vite-node src/cli.ts --"` acrescentado.
- `README.md`: idêntico ao brief, exceto o bloco de Uso corrigido para `npm run pincel -- caminho/do/index.html`.
- Nenhum arquivo em `src/` foi tocado.
- Nenhum `any`, `@ts-ignore`, `@ts-expect-error`, nem relaxamento de `tsconfig.json`.
- Step 3 (verificação manual no Chrome) não foi tentado — é responsabilidade do dono do projeto.

## Commit

```
30e2455 test: aceitação ponta a ponta do M1 no arquivo real
 3 files changed, 160 insertions(+), 1 deletion(-)
 create mode 100644 README.md
 create mode 100644 test/aceitacao.test.ts
```

Working tree limpo depois do commit (confirmado com `git status`).
