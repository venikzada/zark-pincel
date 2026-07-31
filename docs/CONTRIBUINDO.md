# Contribuindo com o ZARK Pincel

## Preparando

```bash
git clone <repositório>
cd zark-pincel
npm install
```

Rodar a ferramenta a partir do código fonte, sem build:

```bash
npm run pincel -- caminho/do/index.html
```

Gerar o pacote distribuível (o que a equipe instala):

```bash
npm run build          # produz dist/cli.js (executável) e dist/overlay.js
node dist/cli.js caminho/do/index.html
```

## Rodando os testes

São **duas suítes**, de propósito.

```bash
npm test              # suíte rápida — node + happy-dom. Roda a cada save.
npm run test:chrome   # aceitação em Chrome real. Lenta, roda antes de fechar trabalho.
npm run typecheck     # tsc --noEmit
```

As duas precisam estar verdes antes de qualquer commit que se considere pronto. `npm run typecheck` também.

### Por que existe uma suíte em Chrome real

Porque existe uma **classe inteira de defeito que o DOM simulado não pega**. O happy-dom não tem contexto de empilhamento, não pinta nada, não calcula layout de verdade e não entrega evento de clique como o navegador entrega.

Isso não é hipótese: já aconteceu neste projeto. Havia 153 testes verdes em happy-dom com a ferramenta **inutilizável no navegador** — a barra ficava atrás da página por z-index, e a seleção pegava a folha de estilo errada. Nenhum teste simulado podia ver isso. O arquivo `test/aceitacao-chrome.test.ts` sobe um Chrome headless de verdade, fala DevTools Protocol por WebSocket, clica em coordenadas reais e confere o resultado — inclusive o que foi gravado no arquivo em disco.

Ela roda separada (`vitest.chrome.config.ts`) porque é lenta e não faz sentido a cada save. Numa máquina sem Chrome/Chromium instalado, a suíte **pula com mensagem clara** em vez de falhar; `ZK_CHROME_PATH` no ambiente aponta um binário específico quando a heurística de caminho não serve.

### O teste do pacote

`test/pacote.test.ts` roda o build e prova que o resultado é instalável de verdade: `dist/cli.js` tem shebang e bit de execução, não contém `vite-node` nem carrega o `esbuild` em runtime, imprime erro tratado em português com saída 1 para arquivo inexistente, e — copiado para uma pasta **fora do repositório**, onde `src/` não existe — ainda serve o overlay que foi embutido no build. Se alguém quebrar o empacotamento, é aqui que aparece, e não na máquina de quem instalou.

## Regras do projeto

Não são preferências de estilo. São as regras que mantêm a ferramenta confiável para mexer no arquivo de um cliente.

**1. Sem `any`, sem `@ts-ignore`, sem `@ts-expect-error`.** E o `tsconfig.json` não é relaxado para fazer algo compilar. Se o tipo não fecha, ou o desenho está errado ou falta um tipo — as duas coisas se resolvem escrevendo tipo, não silenciando o compilador.

**2. Todo teste afirma com matcher.** Nada de teste que só executa código e "passa porque não lançou exceção". Se não há `expect(...)` descrevendo o que se espera, não é teste, é smoke.

**3. Nunca dobre a implementação para um teste passar.** Se um teste está vermelho e o caminho mais curto é afrouxar o produto (aceitar um valor que não deveria, transformar erro em aviso, remover uma guarda), **pare**. Ou o teste está errado — e aí ele é discutido, não editado às escondidas — ou o produto tem um defeito real. Falhas de teste são informação; apagá-las é apagar a informação.

**4. Não altere asserção de teste existente** para acomodar uma mudança nova sem que essa mudança de contrato esteja explícita e justificada.

**5. Idioma.** A superfície de API exportada (nomes de função, tipos, campos) fica em **inglês**. Comentários, documentação e toda mensagem que o usuário lê ficam em **português**. Não é inconsistência: é código legível para quem programa e produto legível para quem usa.

**6. Nada que funciona pode regredir.** Antes de dar trabalho por encerrado: as duas suítes e o `typecheck`.

## Nota sobre terceiros

`third_party/clickdeck/` contém código vendorizado sob MIT, com licença e atribuição preservadas em `third_party/clickdeck/NOTICE.md`. Ao mexer ali, mantenha o arquivo de aviso em dia. `research/` guarda material de estudo e **não** faz parte do pacote publicado (ver `files` no `package.json`).
