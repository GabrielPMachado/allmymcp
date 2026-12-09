import { chmod } from 'node:fs/promises';
import { defineConfig } from 'tsup';

// O shebang vem do próprio src/cli/index.ts (o esbuild o preserva).
export default defineConfig({
  entry: { 'cli/index': 'src/cli/index.ts' },
  format: ['esm'],
  target: 'node20',
  clean: true,
  async onSuccess() {
    await chmod('dist/cli/index.js', 0o755);
  },
});
