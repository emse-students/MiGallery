import { defineConfig } from 'vitest/config';
import path from 'path';
import { paraglideVitePlugin } from '@inlang/paraglide-js';

export default defineConfig({
  plugins: [
    // Paraglide 3 compiles messages as virtual modules that only its Vite plugin supplies, so a test
    // that imports a module using `m.*` needs it too. Same project and outdir as vite.config.ts.
    paraglideVitePlugin({
      project: './project.inlang',
      outdir: './src/lib/paraglide',
      strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
    }),
  ],
  test: {
    globals: true,
    passWithNoTests: true,
    testTimeout: 30000, // 30 secondes pour les tests d'API
    hookTimeout: 30000, // 30 secondes pour les hooks (setup/teardown)
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Exécution séquentielle pour éviter les conflits de ressources
    sequence: {
      concurrent: false,
    },
    // Exécuter les fichiers de test en série (pas en parallèle)
    fileParallelism: false,
    // Reporter compact : affiche uniquement le résumé
    reporters: [['default', { summary: true }]],
    // Désactiver les logs stdout/stderr des tests
    silent: true,
    // Désactiver les logs console.log/error dans les tests
    onConsoleLog() {
      return false; // Masquer tous les logs console
    },
    // Coverage configuration
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/**/*.test.ts', 'src/**/*.spec.ts', '**/*.config.ts'],
    },
  },
  resolve: {
    alias: {
      // `svelte-kit sync` generates this module inside .svelte-kit, which vitest does not build.
      // Aliasing it is what lets a server module be imported at all outside a SvelteKit run.
      '$app/env/private': path.resolve('./tests/mocks/app-env-private.ts'),
      // Listed AFTER `$app/env/private`: the first alias that matches wins.
      '$app/env': path.resolve('./tests/mocks/app-env.ts'),
    },
  },
});
