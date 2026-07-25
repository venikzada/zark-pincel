# Motor de Write-Back — relatório de pesquisa

**Data:** 2026-07-24
**Alvo real usado nos testes:** `/Users/renankennedy/Projetos/Renanzk/zark-ensaios-landing/index.html` (586 linhas, `<style>` inline de 10.595 bytes, 79 regras CSS, 2 blocos `@media`, convenção **desktop-first**)
**Ambiente:** Node v24.14.1, Chrome 150.0.7871.182, macOS 25.5.0
**Provas de conceito:** 13 scripts executados de verdade em `scratchpad/poc/` (descartáveis). Nada em `zark-ensaios-landing/` foi modificado — todas as escritas foram para `/tmp`.

> **Veredito curto:** o projeto é **viável como desenhado**. Todas as peças foram provadas funcionando no arquivo real. A alternativa "DevTools Workspaces" **não mata o projeto** — resolve no máximo ~40% (só CSS, e só pela UI do DevTools).

---

## 0. Resumo dos achados que mudam decisão

| # | Achado | Impacto |
|---|---|---|
| 1 | `parse5` é o **único** dos 5 candidatos que dá localização de tag de abertura, de fechamento, de **cada atributo** e de **nós de texto** | Define o parser |
| 2 | O carimbo DOM→fonte **não precisa ser removido**: ele só existe na cópia servida em memória, o disco nunca o vê | Elimina uma classe inteira de bugs |
| 3 | `postcss` faz round-trip **byte-idêntico** (verificado no CSS real) e expõe `source.start.offset` / `source.end.offset` | Permite patch por offset |
| 4 | `source.end.offset` do postcss 8.5 é **EXCLUSIVO** — a doc não deixa isso óbvio e eu **quebrei o CSS na primeira tentativa** por causa disso | Bug real encontrado e corrigido |
| 5 | Resolver a cascata **dentro da página** com `el.matches()` dá resultado **idêntico** ao `CSS.getMatchedStylesForNode` do CDP (comparado lado a lado) | Dispensa CDP e dispensa Chrome com porta de debug |
| 6 | O Chrome **realmente** pede `/.well-known/appspecific/com.chrome.devtools.json` sozinho (capturado no log do servidor) | Workspaces é real… |
| 7 | …mas exige o usuário **abrir o DevTools e clicar "Connect"** + conceder permissão, não persiste **nenhuma** mudança de DOM, e não é acionável por programa | …e não serve como motor |

---

## 1. Âncora DOM→fonte

### 1.1 Comparação medida (POC `01-parsers.mjs`)

Mesmo HTML de teste nos 5 candidatos:

| Biblioteca | Versão | Tag abertura | Tag fechamento | Atributos (por atributo) | Nós de texto | Conteúdo do `<style>` |
|---|---|---|---|---|---|---|
| **parse5** | 8.0.1 | ✅ `startTag.{start,end}Offset` | ✅ `endTag.{start,end}Offset` | ✅ `attrs['class'].{start,end}` | ✅ | ✅ (via `startTag.end` → `endTag.start`) |
| **angular-html-parser** | 10.11.0 | ✅ `startSourceSpan` | ✅ `endSourceSpan` | ✅ + **`valueSpan`** (só o valor) | ✅ | ✅ |
| **htmlparser2 + domhandler** | 12.0.0 / 6.0.1 | ⚠️ só `startIndex` do nó | ⚠️ só `endIndex` do nó | ❌ | ✅ | ⚠️ |
| **node-html-parser** | 9.0.0 | ⚠️ só `range: [s,e]` | ❌ | ❌ | ⚠️ | ⚠️ |
| **domhandler** (sozinho) | 6.0.1 | — (é só a árvore, precisa do htmlparser2) | — | ❌ | — | — |

Saída real do POC:

```
parse5:
  section  node[150-343] startTag[150-172] endTag[333-343] line 11 col 3
     attr class  [159-171] => "class=\"hero\""
  img      node[246-294] startTag[246-294] endTag[undefined]
     attr src [251-265]  attr alt [266-276]  attr class [277-293]

htmlparser2 + domhandler:
  img      start 246 end 293   | per-attr offsets: NAO EXISTE

node-html-parser:
  h1 range: [177, 241]  | has endTag loc? NO | attribute location? undefined
```

**Vencedor: `parse5`.** `angular-html-parser` empata tecnicamente e até ganha em um ponto (`valueSpan` isola o *valor* do atributo, o parse5 dá o atributo inteiro `class="hero"` e você calcula o valor), mas é um fork do parser do Angular com semânticas próprias (blocos `@if`, interpolação `{{ }}`) — risco desnecessário para HTML puro.

### 1.2 O carimbo: a sacada que simplifica tudo

**Não existe "remover o carimbo ao salvar", porque o carimbo nunca chega ao disco.**

O servidor mantém duas representações:
- **disco** — o arquivo original, intocado;
- **servido** — uma cópia em memória, gerada a cada request, com `data-zk-id="N"` injetado.

Todas as edições recebidas do navegador são traduzidas para **offsets do arquivo original** (guardados no índice) e aplicadas sobre o **texto original**. O texto carimbado é descartável.

Ponto de inserção do carimbo, provado correto:
`startTag.startOffset + 1 + tagName.length` → logo depois do nome da tag, antes dos atributos existentes.

```js
import * as parse5 from 'parse5';
import MagicString from 'magic-string';

function indexElements(source) {
  const doc = parse5.parse(source, { sourceCodeLocationInfo: true });
  const map = new Map(); let i = 0;
  (function walk(n) {
    if (n.tagName && n.sourceCodeLocation) map.set(String(i++), n.sourceCodeLocation);
    for (const c of n.childNodes || []) walk(c);
  })(doc);
  return map;                      // id -> { startOffset, endOffset, startTag, endTag, attrs }
}

function stamp(source, map) {      // só para SERVIR — nunca vai para o disco
  const ms = new MagicString(source);
  for (const [id, loc] of map) {
    if (!loc.startTag) continue;
    const tag = source.slice(loc.startTag.startOffset + 1).match(/^[a-zA-Z0-9-]+/)[0];
    ms.appendLeft(loc.startTag.startOffset + 1 + tag.length, ` data-zk-id="${id}"`);
  }
  return ms.toString();
}
```

Resultado medido no arquivo real: **151 elementos indexados**, 20.979 → 23.406 bytes na cópia servida, e a checagem `fs.readFileSync(SRC) === html` continuou `true` (disco intacto).

```html
<!-- servido -->
<header data-zk-id="23">
  <div data-zk-id="24" class="container nav">
    <img data-zk-id="25" src="logo-zark-branco.png" alt="ZARK" class="nav-logo">
```

**Detalhe importante:** o índice é válido só para uma versão do arquivo. Ele é reconstruído a cada leitura do disco e vem acompanhado de um `sha` (ver §6).

---

## 2. Patch cirúrgico no HTML — `magic-string`

`magic-string@1.1.0` é exatamente a ferramenta certa: mantém o texto original e uma lista de operações por offset, e só materializa no `toString()`. Nunca reserializa nada que você não tocou.

API que importa:
- `ms.overwrite(s, e, txt)` — troca um range
- `ms.remove(s, e)` — apaga
- `ms.appendLeft(i, txt)` / `ms.appendRight(i, txt)` — insere (a diferença importa quando duas operações caem no **mesmo** offset: `appendLeft` fica antes de um `remove` que começa ali, `appendRight` fica depois)
- Todas usam **offsets do documento ORIGINAL**, então não existe drift entre operações da mesma passada.

### Operações provadas (POC `13-dom-ops.mjs`), todas numa passada só:

```js
// bloco de um nó + a indentação da própria linha
function blockOf(node, html) {
  const L = node.sourceCodeLocation;
  const lineStart = html.lastIndexOf('\n', L.startOffset) + 1;
  return { start: L.startOffset, end: L.endOffset,
           indent: html.slice(lineStart, L.startOffset), lineStart,
           text: html.slice(L.startOffset, L.endOffset) };
}

// TEXTO — troca só o nó de texto, preserva <em>/<b> filhos
const t = h1.children.filter(c => c.type === 'text')[0].sourceCodeLocation;
ms.overwrite(t.startOffset, t.endOffset, 'Prompts que a IA ');

// DUPLICAR — cópia byte a byte + indentação herdada
const b = blockOf(card, html);
ms.appendRight(b.end, '\n' + b.indent + b.text);

// DELETAR — engole o \n anterior, não deixa linha em branco
ms.remove(b.lineStart - 1, b.end);

// MOVER-ANTES-DE — recorta e cola
ms.remove(sb.lineStart - 1, sb.end);
ms.appendLeft(pb.start, sb.text + '\n' + pb.indent);
```

Diff real produzido (as 4 operações juntas):

```diff
-      <nav class="nav-links">
-        <a href="#problema">O problema</a>
-        ...
-      </nav>
-      <h1>Prompts de ensaio que a IA <em>entende de verdade</em>.</h1>
+      <h1>Prompts que a IA <em>entende de verdade</em>.</h1>
       <div class="hero-actions">
-        <a class="btn btn-primary" data-cta>Acessar o gerador</a>
         <a class="btn btn-ghost" href="#como-funciona">Ver como funciona</a>
+        <a class="btn btn-primary" data-cta>Acessar o gerador</a>
+        <div class="compare bad reveal">
+          <div class="compare-tag">Prompt comum</div>
+          ...
```

Validação pós-patch: elementos 151 → 149, `nav.nav-links` sumiu, `.compare.bad` virou 2, **`<em>` do h1 preservado**. Nenhuma outra linha do arquivo tocada.

**Regra de ouro:** o "texto" que o navegador manda deve ser endereçado ao **nó de texto** (índice do filho), não ao elemento. Se você endereçar ao elemento e sobrescrever `startTag.end → endTag.start`, você destrói os filhos inline (`<em>`, `<b>`, `<br>`) — que é justamente onde mora a formatação editorial do arquivo.

---

## 3. Motor de CSS

### 3.a Resolver a cascata: onde fazer o matching

**`getMatchedCSSRules` está morto** (removido do Chrome em 2016, era WebKit-only). O que existe hoje, em ordem de custo:

| Caminho | Precisão | Custo | Veredito |
|---|---|---|---|
| **`el.matches()` + CSSOM, dentro da página** | **100%** (é o motor nativo) | zero | ✅ **usar este** |
| CDP `CSS.getMatchedStylesForNode` | 100% + regras do user-agent + ranges de origem | exige Chrome com `--remote-debugging-port` | ferramenta de diagnóstico, não de produção |
| `postcss` + `css-select` no servidor | ~95% (falha em `:has()`, `:nth-child(of)`, casos exóticos) | zero | ✅ fallback / validação |
| `CSS.supports` | irrelevante (só testa se uma propriedade existe) | — | ❌ não resolve cascata |

**Prova de equivalência (POC `07-inpage-cascade.mjs`):** rodei o resolvedor in-page e o `CSS.getMatchedStylesForNode` do CDP contra o mesmo elemento (`.nav-links`) com viewport emulado em 500px, e comparei os conjuntos:

```
=== IN-PAGE (el.matches + CSSOM), viewport 500 ===
   *            | media []                    | ativo true
   .nav-links   | media []                    | ativo true
   .nav-links   | media ["(max-width: 760px)"]| ativo true

=== CDP (verdade) ===
   *            | media []                     | HTML linha 44
   .nav-links   | media []                     | HTML linha 119
   .nav-links   | media ["(max-width: 760px)"] | HTML linha 369

in-page == CDP ?  true
```

**Conclusão: não precisa de CDP.** Isso é decisivo — significa que o editor funciona no Chrome normal do usuário, sem flag, sem porta de debug, sem perfil separado.

### O detalhe que faz a ponte funcionar: tabela de regras injetada

O navegador não deve casar contra o CSSOM cru, por dois motivos: (1) o CSSOM **normaliza shorthand** (`gap: 28px` vira `row-gap` + `column-gap`; `margin: 0` vira 4 longhands), então você perde a visão do que está escrito no arquivo; (2) o CSSOM descarta regras que o browser não entende, quebrando o alinhamento por índice.

Solução: o servidor injeta, junto com o HTML carimbado, uma tabela derivada do **postcss** (a verdade do arquivo):

```js
// no serve
const rules = [];
root.walkRules(rule => {
  if (rule.parent.type === 'atrule' && /keyframes/.test(rule.parent.name)) return;
  const media = rule.parent.type === 'atrule' && rule.parent.name === 'media' ? rule.parent.params : null;
  rules.push({
    id: rules.length,
    selectorList: rule.selector,
    selectors: rule.selectors,
    media,
    props: rule.nodes.filter(n => n.type === 'decl').map(d => d.prop),  // como está NO ARQUIVO
    start: cssStart + rule.source.start.offset,                          // offset ABSOLUTO no HTML
    end:   cssStart + rule.source.end.offset
  });
});
// -> injeta como window.__ZK_RULES
```

E no navegador:

```js
function regrasQueBatem(el) {
  return window.__ZK_RULES.filter(r =>
    r.selectors.some(s => {
      const t = s.replace(/::?(before|after|first-line|first-letter|selection|placeholder|marker|backdrop)\b/gi, '');
      try { return t.trim() && el.matches(t); } catch { return false; }
    })
  ).map(r => ({ ...r, mediaAtivo: !r.media || matchMedia(r.media).matches }));
}
```

Isso dá, para cada regra que bate: o **offset exato no arquivo**, a lista de propriedades **como escritas**, e se o `@media` dela está ativo agora. Tudo que o motor de decisão precisa.

**Cuidados obrigatórios no matching:**
- Seletor com vírgula → testar cada parte separadamente (a decisão de onde gravar é por parte, mas a *edição* afeta a regra inteira — ver §3.c).
- **Pseudo-elemento** (`::before`) → remover antes do `matches()`, senão `el.matches('.eyebrow::before')` lança `SyntaxError`. O arquivo real tem `.eyebrow::before` e `body::before`/`body::after`.
- **Pseudo-classe de estado** (`:hover`, `:focus`) → `el.matches(':hover')` reflete o estado *real* do mouse. Para edição, tratar como uma "variante" separada, nunca misturar com a regra base.

### 3.b `postcss` preserva formatação? — teste real, resposta com ressalva

Testei no CSS real do arquivo (10.595 bytes, 354 linhas). POC `03-postcss-fidelity.mjs`:

```
[A] round-trip sem edição, byte-idêntico?  true
[B] editou 1 declaração  -> linhas diferentes: 1
[D] append em regra de 1 linha:
    antes : "    .nav-logo { height: 22px; width: auto; display: block; }"
    depois: "    .nav-logo { height: 22px; width: auto; display: block; opacity: 0.8; }"
```

**Sim, `postcss` preserva de verdade** — round-trip byte-idêntico, e edições pontuais mexem só no que foi editado. Ele guarda a formatação original em `node.raws` (`before`, `between`, `after`, `semicolon`) e até herda o estilo ao inserir (numa regra de uma linha ele insere na mesma linha; numa multilinha, com a indentação das irmãs).

**Mas mesmo assim eu recomendo NÃO usar `root.toString()`.** Motivos:

1. O `<style>` está **dentro** do HTML. Reserializar o CSS e trocar o bloco inteiro faz o diff do git mostrar o bloco todo como alterado sempre que a serialização divergir num único byte.
2. Uma edição de CSS e uma edição de DOM na mesma passada precisam sair no **mesmo** `MagicString`, sobre o **mesmo** texto original. Misturar "CSS reserializado" com "HTML por offset" é pedir para desalinhar.
3. `raws` é heurístico; casos de borda (comentário no meio da declaração, `!important` com espaçamento estranho, CSS aninhado) podem normalizar silenciosamente.

**Portanto: `postcss` só como LEITOR de offsets.** A escrita é sempre `magic-string` sobre o HTML original.

`postcss` expõe os offsets que precisamos:

```
rule .section-title  → source.start = { line:183, column:5, offset:5161 }, source.end.offset = 5399
decl font-size       → source.start.offset = 5248, source.end.offset = 5286
decl.raws            = {"before":"\n      ","between":": "}
```

### ⚠️ Bug real encontrado: `source.end.offset` é EXCLUSIVO

Na primeira versão do motor (POC `10-engine.mjs`) eu assumi que `end.offset` apontava para o último caractere e usei `+1`. **Produziu CSS quebrado:**

```diff
-    .nav-logo { height: 22px; width: auto; display: block; }
+    .nav-logo { height: 22px; width: auto; display: block;; opacity: 0.92; }   ← ;; duplo
-      margin-bottom: 20px;
-    }
+      margin-bottom: 20px;
+
+      text-wrap: balance;    }                                                  ← } engolido
+    }    @media (prefers-reduced-motion: reduce) {                              ← blocos colados
```

Isolei a semântica (POC `11-offset-semantics.mjs`) no postcss 8.5.23:

```
DECL color   start 7  end 18  | slice(s,e) = "color: red;"          ← EXATO
RULE .a      start 0  end 39  | slice(s,e) = ".a {\n  color: red;\n  font-size: 12px;\n}"
DECL padding start 56 end 68  | slice(s,e) = "padding: 1px"         ← última decl SEM ';'
```

**Contrato correto:**
- `slice(node.source.start.offset, node.source.end.offset)` devolve o nó **exato**. `end.offset` é o índice *seguinte* ao último caractere.
- Ponto de inserção "logo depois deste nó" = `node.source.end.offset` (**sem `+1`**).
- A **última declaração de uma regra pode não ter `;`**. Antes de anexar, cheque: `!textoDaDecl.trimEnd().endsWith(';')` → prefixe um `;`.
- Offset do **valor** de uma declaração: `start.offset + prop.length + raws.between.length` (verificado: devolveu `"clamp(1.9rem, 4vw, 3.1rem)"` exato). Isso permite trocar só o valor, preservando `prop`, espaçamento e `!important`.

### Motor corrigido (POC `12-engine-fixed.mjs`) — diff final

```js
const abs      = (o) => cssStart + o;
const textOf   = (n) => css.slice(n.source.start.offset, n.source.end.offset);
const indentOf = (n) => (n.raws.before || '\n').match(/\n([ \t]*)$/)?.[1] ?? '  ';
const isOneLine= (r) => !textOf(r).includes('\n');

function setDeclValue(rule, prop, value) {                 // EDITAR
  const d = rule.nodes.find(n => n.type === 'decl' && n.prop === prop);
  const s = abs(d.source.start.offset) + d.prop.length + d.raws.between.length;
  ms.overwrite(s, s + d.value.length, value);
}

function addDecl(rule, prop, value) {                      // CRIAR declaração
  const decls = rule.nodes.filter(n => n.type === 'decl');
  if (!decls.length) {
    const at = abs(rule.source.start.offset) + textOf(rule).indexOf('{') + 1;
    return ms.appendLeft(at, ` ${prop}: ${value};`);
  }
  const last = decls.at(-1);
  const semi = textOf(last).trimEnd().endsWith(';') ? '' : ';';
  const at = abs(last.source.end.offset);                  // EXCLUSIVO — sem +1
  ms.appendLeft(at, isOneLine(rule)
    ? `${semi} ${prop}: ${value};`
    : `${semi}\n${indentOf(last)}${prop}: ${value};`);
}

function addRuleTo(container, selector, decls) {           // CRIAR regra
  const last = container.nodes.at(-1);
  const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ');
  ms.appendLeft(abs(last.source.end.offset), `\n${indentOf(last)}${selector} { ${body} }`);
}
```

Diff produzido pelas 5 operações (editar valor, add decl multilinha, add decl em one-liner, nova regra em `@media` existente, novo bloco `@media`):

```diff
-    .nav-logo { height: 22px; width: auto; display: block; }
+    .nav-logo { height: 22px; width: auto; display: block; opacity: 0.92; }
@@
-      font-size: clamp(2.6rem, 7vw, 5.4rem);
+      font-size: 4rem;
@@
       margin-bottom: 20px;
+      text-wrap: balance;
     }
@@
       .hero { padding: 64px 0 56px; }
+      .hero h1 { font-size: 34px; }
     }
+    @media (max-width: 480px) {
+      .hero h1 { font-size: 28px; }
+    }
     @media (prefers-reduced-motion: reduce) {
```

`CSS reparseia? true` · regras 79 → 81 · indentação herdada correta · one-liner continuou one-liner · nenhuma outra linha tocada. **Indistinguível de edição manual.**

### 3.c Editar regra existente vs criar regra nova — heurística menos destrutiva

A regra é: **escrever o mais perto possível de onde o autor já escreveu, e nunca aumentar a especificidade sem necessidade.** Em ordem de preferência:

```
1. EDITAR VALOR NO LUGAR
   Existe regra que (a) bate no elemento, (b) está no mesmo contexto @media,
   (c) já declara essa propriedade, e (d) o seletor casa com UM único elemento
   ou com um grupo que o usuário quis mesmo mudar junto.
   -> troca só o range do valor. Zero ruído no diff.

2. ADICIONAR DECLARAÇÃO À REGRA MAIS ESPECÍFICA QUE JÁ BATE
   Ninguém declara a propriedade, mas existe regra "dona" do elemento
   (a mais específica, e entre empates a mais tardia) no mesmo @media.
   -> append de uma linha dentro do bloco existente.

3. CRIAR REGRA NOVA no mesmo bloco/@media
   Nenhuma regra bate. Cria com o seletor mais barato que identifica o alvo
   (classe existente > tag+classe do pai > classe nova gerada).

4. ÚLTIMO RECURSO: estilo inline no elemento
   Só quando o alvo não tem identidade estável (nó de texto solto, elemento
   gerado por JS). Marca visualmente na UI como "dívida" a resolver depois.
```

**Os dois casos que exigem parar e perguntar:**

- **Seletor compartilhado.** `.compare { padding: 26px }` bate em `.compare.bad` **e** `.compare.good`. Se o usuário clicou num card e mudou o padding, editar `.compare` muda os dois. O motor **detecta** isso (`document.querySelectorAll(r.selectorList).length > 1`) e a UI pergunta: *"mudar os 2 cards ou só este?"*. "Só este" → cai para o passo 3 com um seletor mais específico.
- **Lista de seletores.** `.problem-grid, .cards { grid-template-columns: 1fr }` — editar essa declaração afeta ambos. Mesma pergunta. Se for "só este", a operação correta **não** é criar `.problem-grid { ... }` depois (funciona, mas polui); é **fatiar a lista**: tirar `.problem-grid` da lista e criar a regra dele. Isso é uma edição mais invasiva — deixar atrás de confirmação explícita.

**O que NUNCA fazer:** empilhar `.hero h1.hero h1 { }`, `#id .classe { }` ou `!important` para "vencer" a cascata. Isso é o que apodrece o arquivo em 20 edições e é exatamente o pecado do Webflow/VisBug exportado.

Cálculo de especificidade com `specificity@1.0.0` (`calculate()` → `{A,B,C}`), removendo pseudo-elementos antes:

```js
const spec = (sel) => calculate(sel.replace(/::[a-z-]+/g, ''));
const maisEspecifica = (a, b) => {
  const A = spec(a.selector), B = spec(b.selector);
  return (A.a - B.a) || (A.b - B.b) || (A.c - B.c) || (a.start - b.start); // empate = ordem no arquivo
};
```

Saída real do motor de decisão (POC `04-cascade-server.mjs`), para o `h1` do hero:

```
regras que batem: "*" (0,0,0) offs=2044 · ".hero h1" (0,1,1) offs=5469
decisão font-size (sem breakpoint)     : EDITAR_DECL em .hero h1
decisão font-size (@media max-760px)   : CRIAR_REGRA
decisão color    (sem breakpoint)      : ADICIONAR_DECL_EM_REGRA_EXISTENTE (.hero h1)
```

---

## 4. `@media` — detectar o breakpoint e achar/criar o bloco

### 4.1 Detectar o breakpoint atual, no navegador

Não invente uma tabela de breakpoints. **Leia os que o arquivo já usa** e pergunte ao browser quais estão ativos:

```js
function breakpointAtual() {
  const conds = new Set();
  for (const sh of document.styleSheets) {
    let rs; try { rs = sh.cssRules } catch { continue }          // CORS (Google Fonts)
    (function w(rules) { for (const r of rules)
      if (r.media && r.conditionText !== undefined) { conds.add(r.conditionText); w(r.cssRules) }
    })(rs);
  }
  return { width: innerWidth,
           condicoes: [...conds].map(c => ({ c, ativo: matchMedia(c).matches })) };
}
```

Saída real com viewport em 500px:

```json
{"width":500,"condicoes":[{"c":"(max-width: 760px)","ativo":true},
                          {"c":"(prefers-reduced-motion: reduce)","ativo":false}]}
```

Regras práticas:
- Só condições **dimensionais** (`min-width`/`max-width`) entram na escolha de destino. `prefers-reduced-motion`, `prefers-color-scheme`, `print` são **contextos**, não breakpoints — filtre-os por regex e nunca grave neles automaticamente.
- Com vários breakpoints dimensionais ativos, o destino é o **mais restritivo** (maior `min-width` / menor `max-width`) — é o que efetivamente ganha a cascata.
- Se nenhum bate, o destino é o **escopo base** (fora de qualquer `@media`).
- A UI deve mostrar explicitamente onde vai gravar (*"gravando em @media (max-width: 760px)"*). Ambiguidade aqui é a fonte nº 1 de "editei e não mudou nada".

### 4.2 Descobrir a convenção do arquivo

Contagem simples, e ela é confiável porque um arquivo bem feito não mistura:

```js
function detectConvention(root) {
  let min = 0, max = 0; const bps = [];
  root.walkAtRules('media', a => {
    const mn = a.params.match(/min-width:\s*(\d+)/), mx = a.params.match(/max-width:\s*(\d+)/);
    if (mn)      { min++; bps.push({ kind: 'min', px: +mn[1], node: a }); }
    else if (mx) { max++; bps.push({ kind: 'max', px: +mx[1], node: a }); }
  });
  return { convention: min > max ? 'mobile-first' : max > min ? 'desktop-first' : 'indefinido', bps };
}
```

No arquivo real: `convenção: desktop-first | bps: max:760` ✅ (0 `min-width`, 1 `max-width`).

Em caso de empate ou arquivo sem `@media` nenhum: **não adivinhe** — pergunte uma vez na UI e grave a escolha num `.zark-editor.json` ao lado do arquivo.

### 4.3 Criar o bloco na posição certa

A ordem importa porque `@media` **não altera especificidade** — entre regras de mesma especificidade, **a última vence**. Se você inserir `@media (max-width: 760px)` depois de `@media (max-width: 480px)` num arquivo desktop-first, o bloco de 760 passa a sobrescrever o de 480 em telas pequenas, e o layout mobile quebra silenciosamente.

- **desktop-first** (`max-width`): blocos em ordem **decrescente** de px. Um breakpoint novo entra **depois** de todos os maiores que ele.
- **mobile-first** (`min-width`): ordem **crescente**. Entra **depois** de todos os menores.

```js
function ensureMedia(px, kind, selector, decls) {
  const params = `(${kind}-width: ${px}px)`;
  const found = findMedia(params);
  if (found) return addRuleTo(found, selector, decls);          // já existe: só insere a regra

  const desktopFirst = conv.convention === 'desktop-first';
  const ordered = conv.bps.filter(b => b.kind === kind)
                          .sort((a, b) => desktopFirst ? b.px - a.px : a.px - b.px);
  let anchor = null;
  for (const b of ordered) { if (desktopFirst ? b.px > px : b.px < px) anchor = b; else break; }

  const ind  = indentOf((anchor || ordered[0]).node);
  const body = Object.entries(decls).map(([p, v]) => `${p}: ${v};`).join(' ');
  const block = `\n${ind}@media ${params} {\n${ind}  ${selector} { ${body} }\n${ind}}`;
  anchor ? ms.appendLeft(abs(anchor.node.source.end.offset), block)
         : ms.appendRight(abs(ordered[0].node.source.start.offset), block.slice(1) + `\n${ind}`);
}
```

Resultado real ao pedir um breakpoint de 480px num arquivo desktop-first que só tinha 760px — entrou **depois** do 760 e **antes** do `prefers-reduced-motion`, com indentação correta:

```diff
       .hero { padding: 64px 0 56px; }
     }
+    @media (max-width: 480px) {
+      .hero h1 { font-size: 28px; }
+    }
     @media (prefers-reduced-motion: reduce) {
```

---

## 5. A alternativa que podia matar o projeto: Chrome DevTools Workspaces

Investiguei a fundo, incluindo teste empírico com Chrome 150 real e leitura do código-fonte do `devtools-frontend`.

### 5.1 O que eu confirmei EXPERIMENTALMENTE

**O Chrome pede o arquivo sozinho — isso é real.** Subi um servidor Node em `localhost:8902` logando toda requisição, abri o Chrome com `--auto-open-devtools-for-tabs`, e **sem nenhum fetch manual da minha parte** o Chrome pediu (POC `09-wellknown-clean.mjs`):

```
REQ /index.html                                            | dest: document | mode: navigate
REQ /.well-known/appspecific/com.chrome.devtools.json      | dest: empty    | mode: no-cors
  >>>> WELL-KNOWN PEDIDO! headers: { host: "localhost:8902", sec-fetch-site: "same-origin", ... }
```

Formato aceito:

```json
{ "workspace": { "root": "/caminho/absoluto/do/projeto",
                 "uuid": "53b029bb-c989-4dca-969b-835fecec3717" } }
```

Disponível desde **M-135**, ligado por padrão desde **M-136**. No Chrome 150 (o que está na máquina) funciona sem flag. Serve para `localhost`, `*.localhost`, todo o bloco `127.0.0.0/8` e `::1` (a checagem é `Page.SecurityOriginDetails.isLocalhost`, não string match) — **e para mais nada**: nada de IP de LAN, domínio `.test`, ngrok ou túnel.

### 5.2 Então dá write-back de CSS de graça?

**Dá — mas "de graça" custa caro, e é só um pedaço do problema.**

Confirmei no código do `devtools-frontend` que o caminho para `<style>` inline **existe e é intencional**:

- `StylesSourceMapping.acceptsHeader()` **rejeita** `<style>` inline sem `sourceURL`:
  `if (header.isInline && !header.hasSourceURL && header.origin !== 'inspector') return false;`
- então cai em `ResourceMapping`, que amarra a folha ao `UISourceCode` **do próprio documento HTML**. `Binding.innerStyleSheetChanged()` recorta o `oldRange`/`newRange` da edição direto no texto do HTML (usando `header.startLine`/`startColumn` como deslocamento) e chama `addRevision()` → `PersistenceImpl.syncContent()` → grava o `.html` no disco.

Ou seja: **editar uma propriedade no painel Styles de um `<style>` inline pode, sim, gravar no `.html`.** Existe um portão suspeito no meio do caminho (`if (header.isInline && header.isMutable) return;` — folhas inline viram "mutable" depois de modificadas via CSSOM), que é a explicação mais provável para relatos de que isso "para de funcionar depois da primeira edição". Não consegui fechar essa questão sem ler o C++ do Blink.

### 5.3 As limitações reais — e por que elas são fatais para este projeto

| Limitação | Detalhe | Impacto |
|---|---|---|
| **Mudanças de DOM NÃO persistem. Nunca.** | Doc oficial: *"DevTools doesn't save changes to DOM that you make in the Elements panel"* e *"You can apply and save an HTML change from the Sources panel but not the Elements panel."* É arquitetural (o DOM vivo diverge do HTML fonte), não um bug a ser corrigido. | ☠️ **Mata.** Duplicar / deletar / mover / editar texto — metade do nosso escopo — fica de fora. |
| **Exige o usuário abrir o DevTools e clicar "Connect"** | `AutomaticFileSystemManager.connectAutomaticFileSystem(addIfMissing)`: na primeira vez pede permissão nativa de filesystem. Sem flag, sem policy, sem CDP para pular. Reconecta sozinho depois, mas só depois do primeiro "sim". | ☠️ **Mata a UX.** O produto é um overlay visual; mandar o usuário abrir o DevTools é admitir que o produto é o DevTools. |
| **Não é acionável por programa** | `connectAutomaticFileSystem` é host binding **interno do frontend do DevTools**, não é comando CDP. Não existe domínio `Workspace` no protocolo. O `FileSystem` do CDP é OPFS/Storage Bucket — nada a ver. | Impossível automatizar, empacotar ou embutir. |
| **A UI é do DevTools, não nossa** | Painéis Styles/Sources do Chrome. | Sem overlay ZARK, sem breakpoint switcher próprio, sem "duplicar seção". |
| **Só localhost, só Chromium** | Sem Safari, sem Firefox. | Restringe. |
| **`<style>` inline: caminho de segunda classe** | Passa por `ResourceMapping` (fallback), com o portão `isMutable`. | Justo o nosso caso é o menos testado. |

### 5.4 O CDP como caminho alternativo

Testei de verdade (POCs `05`/`06`) com Chrome 150 headless. **Funciona muito bem — para LER:**

```
=== styleSheetAdded ===
 id style-sheet-34373-1 | isInline true | startLine 25 startColumn 9 | length 10595

=== matchedCSSRules (h1 do hero) ===
 sel ".hero h1"  | sheet style-sheet-34373-1 | range {startLine:135, ...}
      font-size = clamp(2.6rem, 7vw, 5.4rem) | range {startLine:138, startColumn:6, endColumn:44}
```

**A fórmula de mapeamento para o arquivo HTML, que eu validei:**
`linhaNoHTML (1-based) = header.startLine + range.startLine + 1`

Conferido no arquivo real:
- `25 + 135 + 1 = 161` → linha 161 é `    .hero h1 {` ✅
- `25 + 342 + 1 = 368` → linha 368 é `    @media (max-width: 760px) {` ✅

E `getMatchedStylesForNode` resolve `@media` corretamente com viewport emulado, informando a linha do `@media` **e** da regra:

```
sel ".nav-links" | media [{text:"(max-width: 760px)", line:368}] | regra em HTML linha 369
```

**Mas o CDP não resolve o write-back:**
- `CSS.setStyleTexts` e `CSS.addRule` funcionam, porém **só em memória**. Confirmado: `>>> mas o ARQUIVO NO DISCO mudou? NAO — CDP só edita em memória`. A persistência é responsabilidade do *frontend* do DevTools (a camada Workspaces), não do protocolo.
- `CSS.addRule` insere sem indentação nenhuma (`.hero h1 { font-size: 34px; }` na coluna 0) — o DevTools formata na camada de cima.
- Não dá acesso nenhum à posição de origem dos **nós de DOM** no HTML (o DOM é pós-parse) — nosso problema nº 1 continua exigindo `parse5`.
- Exige lançar o Chrome com `--remote-debugging-port` e perfil separado.

**Veredito do ponto 5:** Workspaces **não mata o projeto**. Resolve, no melhor caso, o subconjunto "editar propriedade CSS que já existe", pela UI do DevTools, depois de um clique manual de permissão — e **nada** de DOM. Como comparei em §3.a que o `el.matches()` in-page entrega a mesma resposta que o CDP, o CDP também não é necessário. **Serve como ferramenta de diagnóstico** (validar nosso resolvedor contra a verdade do motor) e como **plano B documentado** para o usuário avançado que quiser mexer no CSS pelo DevTools — os dois caminhos escrevem no mesmo arquivo e o nosso watcher (§6) reconcilia.

---

## 6. Conflito de escrita (Claude Code vs navegador)

**Não use lock.** Lock em arquivo local trava a IA, complica o crash-recovery e resolve um problema que quase não acontece — enquanto o problema que *realmente* acontece é o navegador estar com âncoras velhas.

Estratégia em três camadas, todas provadas:

**1. Token de versão (`sha` curto) em cada request.** O servidor manda o HTML carimbado + `sha` do conteúdo original. Toda edição volta com esse `sha`. Na hora de gravar:

```js
function guardedWrite(file, token, content) {
  const cur = fs.readFileSync(file, 'utf8');
  const sha = crypto.createHash('sha256').update(cur).digest('hex').slice(0, 12);
  if (sha !== token.sha) return { ok: false, reason: 'stale', curSha: sha };   // 409
  const tmp = file + '.zktmp';
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);            // rename = atômico no mesmo filesystem
  return { ok: true, newSha: crypto.createHash('sha256').update(content).digest('hex').slice(0,12) };
}
```

Comportamento medido:
```
write 1 (limpo): {"ok":true,"newSha":"1aadda65b176"}
write 2 (stale): {"ok":false,"reason":"stale","curSha":"1aadda65b176"}
```

**2. Watcher (`chokidar`) → invalidar e recarregar.** Quando o arquivo muda no disco por fora (Claude Code editou), o servidor: relê → reindexa (`parse5` + `postcss`) → novo `sha` → empurra por WebSocket para o overlay. O overlay recarrega o iframe e **re-resolve a seleção pelo seletor CSS**, não pelo `data-zk-id` antigo (os IDs são ordinais e mudam quando o autor insere um elemento acima).

Detalhe operacional: use `awaitWriteFinish` no chokidar e **ignore o evento causado pela própria escrita** (compare o `sha` que você acabou de gravar) — senão o editor entra em loop de recarga a cada clique.

**3. Escrita atômica + backup.** `write tmp → rename` garante que nunca existe um HTML meio escrito no disco. Antes da primeira escrita da sessão, copie o original para `.zark-editor/backup/index.html.<timestamp>`. Se o projeto for git, `git status` limpo antes de abrir o editor é a rede de segurança de verdade — e vale sugerir isso na UI.

**Em caso de 409 (stale), a resposta certa é sempre a mais burra:** o servidor recusa, o overlay avisa *"o arquivo mudou por fora — recarregando"*, recarrega, e o usuário refaz a última ação. Não tente merge automático de três vias em HTML; o ganho é pequeno e o risco de corromper o arquivo é alto. Debounce de ~400ms nas edições contínuas (arrastar um slider de `font-size`) mantém a janela de conflito minúscula.

---

## 7. Recomendação final

```
ARQUITETURA (Node local, sem CDP, sem flag no Chrome)

 1. SERVE   fs.read → parse5@8.0.1 {sourceCodeLocationInfo:true, treeAdapter: parse5-htmlparser2-tree-adapter@8.0.1}
 2.         extrai <style> por offset (startTag.end→endTag.start) → postcss@8.5.23 (LEITOR de offsets, nunca .toString())
 3.         magic-string@1.1.0 injeta data-zk-id EM MEMÓRIA + window.__ZK_RULES (offsets abs.) + sha do original
 4.         >>> o carimbo nunca vai ao disco: não existe "remover carimbo" <<<
 5. CLIENTE overlay resolve a cascata com el.matches() sobre __ZK_RULES (== CDP, comprovado)
 6.         + matchMedia() para o breakpoint ativo; envia {zkId, prop, valor, breakpoint, sha}
 7. DECIDE  1º editar valor no lugar · 2º add decl na regra mais específica que já bate ·
 8.         3º criar regra no mesmo @media · 4º inline (último recurso). specificity@1.0.0 desempata.
 9.         seletor que bate em >1 elemento ⇒ PERGUNTA na UI. Nunca !important, nunca seletor empilhado.
10. @MEDIA  convenção pela contagem min-width vs max-width; bloco novo entra na ordem
11.         (desktop-first=max decrescente, mobile-first=min crescente). Só condições dimensionais.
12. WRITE   TODAS as edições (CSS + DOM) num ÚNICO MagicString sobre o texto ORIGINAL, offsets originais.
13.         ⚠ postcss source.end.offset é EXCLUSIVO (sem +1) · última decl pode não ter ';'
14. SALVA   sha confere? → write tmp + rename (atômico). Senão 409 → recarrega overlay. Backup na 1ª escrita.
15. WATCH   chokidar (awaitWriteFinish, ignora a própria escrita) → reindexa → re-resolve seleção por SELETOR.
```

### Bibliotecas e versões (todas instaladas e exercitadas)

| Papel | Pacote | Versão | Obrigatório |
|---|---|---|---|
| Parser HTML com localização | `parse5` | **8.0.1** | ✅ |
| Árvore compatível com `css-select` | `parse5-htmlparser2-tree-adapter` | **8.0.1** | ✅ |
| Patch por offset | `magic-string` | **1.1.0** | ✅ |
| Leitor de offsets do CSS | `postcss` | **8.5.23** | ✅ |
| Matching de seletor no servidor | `css-select` | **7.0.0** | ✅ (validação/fallback) |
| Desempate de cascata | `specificity` | **1.0.0** | ✅ |
| Watcher | `chokidar` | ^4 | ✅ |
| Diagnóstico contra a verdade do motor | `chrome-remote-interface` | 0.34.0 | ⚪ opcional (dev) |
| ~~Alternativa~~ | ~~`node-html-parser`~~ / ~~`htmlparser2`~~ / ~~`angular-html-parser`~~ | — | ❌ descartados (§1.1) |

### Riscos que sobram

| Risco | Gravidade | Mitigação |
|---|---|---|
| **Página com conteúdo gerado por JS.** Elemento existe no DOM mas não no arquivo → sem `data-zk-id`, sem âncora. | 🔴 Alta | Overlay bloqueia seleção de elemento sem `data-zk-id` e diz o porquê. No arquivo alvo isso quase não ocorre (JS só faz `IntersectionObserver` de `.reveal`), mas é o limite duro do projeto. |
| **Seletor compartilhado / lista com vírgula.** Editar `.compare` muda os 2 cards. | 🟠 Média | Detectar `querySelectorAll(selectorList).length > 1` e **perguntar**. Fatiar lista só com confirmação explícita. |
| **`postcss` `source.end.offset` exclusivo** e última decl sem `;`. | 🟠 Média | Já resolvido (§3.b). Blindar com um teste de regressão que reparseia o CSS depois de toda escrita — barato e pega tudo. |
| **`data-zk-id` ordinal muda** quando o autor insere um elemento acima. | 🟠 Média | Re-resolver a seleção por **seletor CSS** após qualquer recarga, nunca por ID guardado. |
| **`el.matches()` lança em pseudo-elemento**; `:hover`/`:focus` refletem estado real. | 🟡 Baixa | Regex de limpeza (já implementada) + tratar estados como variante explícita na UI. |
| **CSS aninhado / `@layer` / `@container`** — o arquivo atual não usa, mas um arquivo futuro pode. | 🟡 Baixa | `postcss` parseia; a decisão de cascata é que fica mais difícil. Detectar e degradar para "só editar valor existente". |
| **Folhas externas com CORS** (Google Fonts) quebram o walk do CSSOM. | 🟢 Trivial | `try/catch` no `sh.cssRules` (já implementado) — e elas não são editáveis mesmo. |
| **Só Chromium para o plano B (Workspaces).** | 🟢 Trivial | O motor principal não depende de browser nenhum. |

### Veredito

**Viável como desenhado.** Nenhuma peça é especulativa: o parser dá as âncoras, o `magic-string` aplica sem tocar no resto, o `postcss` lê os offsets do CSS com fidelidade byte-idêntica, a cascata resolvida in-page bate 1:1 com o motor do Chrome, e o `@media` novo entrou na ordem certa num arquivo desktop-first real. Os diffs gerados são indistinguíveis de edição manual. O que exige disciplina — e não pesquisa nova — é a **política de decisão** de onde gravar (§3.c): é ali que um editor visual vira gerador de dívida técnica, e é ali que o produto ganha ou perde.

---

## Apêndice — POCs

Em `scratchpad/poc/` (descartáveis):

| Script | O que prova |
|---|---|
| `01-parsers.mjs` | Comparação de localização nos 5 parsers |
| `02-stamp-and-patch.mjs` | Carimbo em memória + patch (9 linhas alteradas de 586) |
| `03-postcss-fidelity.mjs` | Round-trip byte-idêntico do postcss no CSS real |
| `04-cascade-server.mjs` | Cascata no servidor: `parse5`+adapter+`css-select`+`specificity` |
| `05-cdp.mjs` | `CSS.getMatchedStylesForNode` real + mapeamento sheet→HTML |
| `06-cdp-media.mjs` | `@media` com viewport emulado + `CSS.addRule` (memória only) |
| `07-inpage-cascade.mjs` | **in-page `el.matches()` == CDP** |
| `09-wellknown-clean.mjs` | Chrome pede o `com.chrome.devtools.json` sozinho |
| `10-engine.mjs` | Motor v1 — **quebrou o CSS** (off-by-one) |
| `11-offset-semantics.mjs` | `source.end.offset` é EXCLUSIVO |
| `12-engine-fixed.mjs` | Motor corrigido — diff limpo, 5 operações |
| `13-dom-ops.mjs` | Texto/duplicar/deletar/mover + conflito por sha |
