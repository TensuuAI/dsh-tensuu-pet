import { defineConfig } from 'tsdown';

const shared = {
  target: 'es2022',
  dts: false,
  outDir: 'lib',
  clean: false,
};

export default defineConfig([
  {
    ...shared,
    format: ['esm'],
    platform: 'node',
    entry: {
      index: 'src/index.ts',
    },
    external: [/^@deepseek-ai\//, /^@electron\//, /^@electron-internal\//, /^node:/],
  },
  {
    ...shared,
    format: ['iife'],
    platform: 'browser',
    entry: {
      client: 'src/client/index.ts',
    },
    outputOptions: {
      entryFileNames: '[name].js',
    },
    external: [/^@deepseek-ai\//, /^node:/],
  },
]);
