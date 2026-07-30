# NOTICE — código de terceiros

## Origem

Este diretório contém código derivado de **ClickDeck** (https://github.com/ningsiii/ClickDeck),
licenciado sob MIT. A cópia da licença original está em `./LICENSE`.

Copyright (c) 2026 ClickDeck contributors.

O repositório completo do ClickDeck (versão 1.3.4, analisado em
`research/ClickDeck/`) foi dissecado antes desta portagem — ver
`research/_reports/clickdeck.md` para o mapeamento completo de módulos e o
veredito de reaproveitamento.

## Arquivos derivados

### `css-facts.ts`

Derivado de `src/content/css-facts.ts` do ClickDeck (173 linhas, MIT).

**O que foi modificado:**
- Comentários traduzidos de inglês para português.
- Removido qualquer acoplamento a tipos internos do ClickDeck (não havia
  nenhum de fato — o arquivo original já era puro, sem `chrome.*` e sem
  imports de outros módulos do content script).
- Adaptado ao `strict` do TypeScript deste projeto (`tsconfig.json`):
  nenhuma mudança de tipo foi necessária — o original já compilava limpo
  sob `strict: true`.
- Verificado o defeito conhecido do ClickDeck (regex `\\d` em vez de `\d`
  dentro de literal, presente em `style-actions.ts:453/461` do repo
  original — ver `research/_reports/clickdeck.md`, seção 3): **não
  encontrado em `css-facts.ts`**. O arquivo portado não precisou de correção
  nesse ponto porque o defeito vivia num arquivo diferente (`style-actions.ts`,
  que não foi trazido — ver "O que NÃO foi trazido" abaixo).
- **Reescrito table-driven** (`[propriedade, defaultsIgnorados][]` + um laço
  `preencher()`, em vez de uma chamada de função por propriedade como no
  original) — mesma cobertura de propriedades e mesma lista de defaults
  ignorados, só que dirigida por dados.
- **Categoria `kind`/`hints` removida** (heurística "isto parece um
  overlay/badge?" do original — só alimentava um hint de prompt que não é
  consumido por `handoff.ts`, que achata todas as categorias num
  `Record<string,string>` só).
- **Categoria `media` removida** (`object-fit`/`object-position`/
  `aspect-ratio`/`border-radius`/`css-size`, específica de `img`/`svg`/
  `canvas`/`video`).
- As duas remoções de categoria e a reescrita table-driven existem pelo
  MESMO motivo: manter o bundle do overlay (`src/client/bootstrap.ts`
  empacotado por `esbuild`) dentro do limite de 40 KiB — regra permanente #8
  do projeto — sem cortar nenhuma checagem de segurança (nunca `!important`,
  nunca achatar valor herdado, nunca converter notação de cor, carimbo nunca
  vai ao disco). `base`/`text`/`layout`/`positioning` continuam com a MESMA
  lista de defaults ignorados por propriedade que o original tinha.

**Por que só este arquivo:** `css-facts.ts` produz um snapshot CURADO de
computed styles — só o que diverge do default do navegador (`font-size` só
aparece se ≠16px, `color` só se ≠ preto, etc.). É a peça que evita o payload
de contexto virar um despejo de centenas de propriedades computadas, e é
exatamente o tipo de trabalho braçal (a lista de defaults ignorados por
propriedade) que vale copiar em vez de redescobrir.

## O que NÃO foi trazido

`style-actions.ts` (aplica edição como inline style — o oposto do que este
projeto faz, que grava na regra CSS/`@media` de origem) e o restante do
content script (seleção, painel, exportação) não foram portados — são
específicos da arquitetura de extensão de navegador do ClickDeck ou
incompatíveis com o modelo de escrita cirúrgica no arquivo fonte deste
projeto. Ver `research/_reports/clickdeck.md` para o inventário completo.

## Restrição de nomenclatura

Este projeto também analisou o ProjectVisBug (Apache-2.0, mantido pelo
Google) em `research/ProjectVisBug/`. Nenhum código daquele projeto foi
portado para `third_party/`. Por força da cláusula de marca (Apache-2.0 §6)
daquele projeto, os nomes "VisBug" e "Google" não aparecem em nenhum lugar
deste diretório ou do código que o importa — o que está aqui é
exclusivamente ClickDeck/MIT.
