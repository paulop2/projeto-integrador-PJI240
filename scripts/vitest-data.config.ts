import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/data.test.ts', 'tests/contracts.test.ts', 'tests/fgv-peb1-normalizer.test.ts'],
  },
});
