import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  platform: 'node',
  target: 'node26',
  fixedExtension: false,
  deps: { alwaysBundle: [/^@adrien\//] },
  dts: false,
  clean: true,
});
