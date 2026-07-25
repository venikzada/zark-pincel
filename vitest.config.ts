import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    environmentMatchGlobs: [['test/client/**', 'happy-dom']],
    // Restrito a este projeto: sem isso, o vitest varre `research/**`, que
    // contém repositórios clonados de terceiros (cada um com seu próprio
    // .git e suíte de testes) e os executa por engano.
    include: ['test/**/*.test.ts'],
  },
})
