import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// Two projects: logic tests in Node, and Svelte component tests in jsdom. Both get WXT's fake
// browser in place of `wxt/browser`, plus the extra fakes from tests/setup.ts.
export default defineConfig(async () => ({
  test: {
    projects: [
      {
        plugins: [await WxtVitest()],
        test: {
          name: 'unit',
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/ui/**'],
          environment: 'node',
          setupFiles: ['tests/setup.ts'],
        },
      },
      {
        plugins: [await WxtVitest(), svelte()],
        resolve: { conditions: ['browser'] },
        test: {
          name: 'ui',
          include: ['tests/ui/**/*.test.ts'],
          environment: 'jsdom',
          setupFiles: ['tests/setup.ts'],
        },
      },
    ],
  },
}));
