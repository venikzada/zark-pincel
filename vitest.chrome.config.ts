import { defineConfig } from 'vitest/config'

// Config separada só pro teste de aceitação em Chrome real — ele sobe um
// processo Chrome de verdade e fala DevTools Protocol por WebSocket, coisa
// que não faz sentido rodar junto da suíte rápida (`npm test`) a cada save.
// vitest.config.ts EXCLUI este arquivo do `include` normal; aqui é o
// inverso: só ele.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/aceitacao-chrome.test.ts'],
    // Chrome sobe, navega, e o teste ainda espera condições por CDP — folga
    // maior que o timeout default (5s) do vitest.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
