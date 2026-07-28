# Dissecação do Open Design — briefings prontos para disparar

> Bloqueado por limite semanal de API até **28/jul, 02h**. Quando resetar, disparar os 4 agentes em paralelo.
> Repo: `research/open-design/` (Apache-2.0, 495 MB, 11.746 arquivos, ativíssimo — commit de 2026-07-28).
> Preparado em 2026-07-25, após uma passada solo do controlador.

---

## O que a passada solo já estabeleceu (não repetir)

- **Open Design NÃO faz write-back cirúrgico.** Zero `parse5`, `magic-string`, `css-select`. O único `postcss` está no toolchain de build de `apps/web`, não em patch de arquivo. Preview é `<iframe sandbox="">`, fechado — nem dá para injetar overlay. **O fosso do ZARK Pincel continua intacto.**
- É um **estúdio que gera** artefatos comandando agentes locais (Claude Code, Codex, Cursor, ~25 CLIs) a partir de um `DESIGN.md`. O Pincel **edita** HTML existente. Complementares, não concorrentes.
- Estrutura: `apps/{daemon,desktop,web,landing-page,packaged}`, `craft/`, `design-systems/` (153), `clipper/` (extensão MV3), `figma-plugin/`, `design-templates/`, `e2e/`.
- Daemon em `127.0.0.1:7456` — mesma arquitetura local-first que escolhemos.
- Licença Apache-2.0: permissiva, exige atribuição e header de modificação em arquivo copiado.

---

## AGENTE 1 — O linter anti-AI-slop (o achado de maior valor)

Dissecar `craft/` (13 docs, 1.914 linhas) e, principalmente, o linter `lint-artifact` do daemon que **impõe** essas regras.

Perguntas:
1. Onde vive o `lint-artifact`? Mapeie o arquivo e a estrutura.
2. Quais regras são **auto-verificadas** (P0, bloqueiam) e quais são só orientação? O `anti-ai-slop.md` diz que os "sete pecados capitais" são bloqueados — liste os sete e mostre o código que os detecta.
3. **Como cada regra é detectada tecnicamente?** Parse de CSS? Regex? AST? Compare com o que teríamos de fazer para rodar isso sobre um HTML de arquivo único.
4. As regras são declarativas (dados) ou código? Dá para extrair a tabela de regras sem levar o motor?
5. `craft/laws-of-ux.md` (296 l), `color.md`, `typography-hierarchy.md`, `animation-discipline.md`, `accessibility-baseline.md` — o que é conteúdo reaproveitável direto na skill `zark-frontend` do Renan, e o que é específico do produto deles?
6. O `anti-ai-slop.md` diz ser adaptado do `refero_skill` (MIT). O que veio de lá e o que eles acrescentaram?
7. **Veredito:** dá para portar o linter para rodar sobre a saída do ZARK Pincel e da `zark-skill`? Qual o menor caminho?

## AGENTE 2 — Design systems e o schema de tokens

Dissecar `design-systems/` (153 sistemas) e `design-systems/_schema/`.

Perguntas:
1. Formato exato de um `DESIGN.md`. Cole um exemplo curto na íntegra (sugestão: um dos menores).
2. `_schema/tokens.schema.ts` e `manifest.schema.ts` — cole os tipos. O que é obrigatório vs opcional?
3. `_schema/defaults.css` — o que ele estabelece?
4. Como um `DESIGN.md` vira CSS aplicado? Existe compilador/gerador? Onde?
5. Os 153 sistemas são de marcas reais (apple, airbnb, ant, arc…) — são reproduções da identidade delas? **Avaliar risco de marca registrada** ao reutilizar.
6. Como isso se compara ao design system em HTML que a `zark-skill` do Renan congela no GATE 2? O schema deles tornaria aquele gate verificável por máquina?
7. **Veredito:** o que trazer — o schema, o formato, os sistemas, ou só a ideia?

## AGENTE 3 — Clipper e extração de marca

Dissecar `clipper/` (extensão MV3, 5.717 linhas), com foco em `brand-capture.js` (1.803 l).

Perguntas:
1. O que exatamente o `brand-capture.js` extrai de um site ao vivo? Cores, tipografia, espaçamento, logo, tom? Liste tudo com o código que faz cada extração.
2. Como ele decide o que é "a cor da marca" versus cor incidental? Qual a heurística? (comparar com o `extractColors` do VisBug, já dissecado no `visbug.md`)
3. `content.js` (1.661 l) — o que faz além de capturar? Tem seleção de elemento? Como desenha UI na página?
4. Como o clipper conversa com o daemon? Protocolo, autenticação, formato do payload.
5. Quanto do código depende de API de extensão (`chrome.*`)? O `brand-capture.js` roda fora de extensão?
6. **Veredito:** o que serve para a skill `zark-dossie` do Renan (que hoje monta dossiê de cliente a partir de fontes públicas)?

## AGENTE 4 — Arquitetura, plugins e o que NÃO trazer

Perguntas:
1. Arquitetura do daemon (`apps/daemon`): responsabilidades, protocolo com o web/desktop, como executa os CLIs de agente.
2. `apps/daemon/src/runtimes/registry.ts` — como eles abstraem 25 CLIs diferentes atrás de uma interface? Vale copiar o padrão?
3. Sistema de plugins: como um plugin é declarado, carregado, e o que ele pode fazer? Um "editor visual cirúrgico" caberia como plugin?
4. Pipeline de exportação (HTML/PDF/PPTX/MP4) — como é feito? Que dependências?
5. `figma-plugin/` — o que faz? Sobrepõe ao projeto `figma-to-elementor` do Renan?
6. Leia `CLAUDE.md`, `AGENTS.md` e `CONTEXT.md` da raiz — eles revelam a arquitetura pretendida em linguagem direta.
7. **Pergunta crítica de segunda opinião:** a passada solo do controlador concluiu que Open Design não tem write-back cirúrgico e que o fosso do Pincel está intacto. **Tente refutar isso.** Procure por qualquer caminho em que eles editem arquivo fonte a partir de interação visual. Se achar, é o achado mais importante da dissecação.
8. **Veredito:** tabela [subsistema | o que faz | TRAZER / ESTUDAR / IGNORAR | por quê], sendo honesto sobre o que é grande demais para um projeto de uma pessoa manter.

---

## Como disparar

Os 4 em paralelo, num único bloco de chamadas. Cada um escreve relatório em
`research/_reports/open-design-{craft,design-systems,clipper,arquitetura}.md`
e devolve só o resumo dos pontos de veredito.

Depois: síntese no `SINTESE.md`, e aí o Renan decide entre as opções que já estavam na mesa —
(a) trazer ativos para as skills mantendo o Pincel enxuto; (b) plugar o Pincel dentro do Open Design;
(c) reconstruir o Pincel como plataforma.
