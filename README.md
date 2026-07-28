# ZARK Pincel

Editor visual para HTML estático que grava as mudanças **no arquivo fonte**, na regra CSS certa e dentro do `@media` certo.

## Uso

```bash
npm run pincel -- caminho/do/index.html
```

Abre o Chrome com o editor. Clique num elemento, ajuste, e a mudança é gravada no arquivo.

## Estado: M1 (espinha dorsal)

Funciona: selecionar elemento, ver a regra governante e o breakpoint ativo, ajustar `font-size`, gravação cirúrgica com commit git por edição.

Ainda não: cor, espaçamento, texto, estrutura, arrastar, handoff para IA. Ver o plano em `docs/superpowers/plans/`.

## Limite conhecido

Elemento criado por JavaScript não existe no arquivo fonte, logo não pode ser editado. O overlay bloqueia a seleção e explica.
