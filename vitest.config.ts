import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    environmentMatchGlobs: [['test/client/**', 'happy-dom']],
    // Restrito a este projeto: sem isso, o vitest varre `research/**`, que
    // contém repositórios clonados de terceiros (cada um com seu próprio
    // .git e suíte de testes) e os executa por engano.
    include: ['test/**/*.test.ts'],
    // O teste de aceitação em Chrome real sobe um processo Chrome de
    // verdade e é lento — não roda junto da suíte rápida. Tem config e
    // script próprios: `npm run test:chrome` (vitest.chrome.config.ts).
    exclude: ['**/node_modules/**', 'test/aceitacao-chrome.test.ts'],
  },
})
