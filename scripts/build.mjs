import { build } from 'esbuild'
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron', 'node-llama-cpp', '@kitlangton/hex'],
  logLevel: 'info',
}
await build({
  ...common,
  entryPoints: ['src/desktop/main.ts', 'src/desktop/worker.ts', 'src/desktop/research-worker.ts'],
  format: 'esm',
  outdir: 'dist/desktop',
  outExtension: { '.js': '.mjs' },
})
await build({
  ...common,
  entryPoints: ['src/desktop/preload.ts', 'src/desktop/recorder-preload.ts', 'src/desktop/picker-preload.ts'],
  format: 'cjs',
  outdir: 'dist/desktop',
  outExtension: { '.js': '.cjs' },
})
