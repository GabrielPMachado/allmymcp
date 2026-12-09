import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ChildSpec } from '../../src/core/child.js';

const require = createRequire(import.meta.url);
const SERVER = fileURLToPath(new URL('./fake-mcp-server.ts', import.meta.url));

/**
 * Builds a ChildSpec that runs the fake MCP server under tsx.
 * Uses process.execPath + `--import <tsx/esm>` (absolute file URL) so it works
 * on any OS and regardless of cwd, without relying on .bin shims.
 */
export function fakeSpec(opts: {
  tools: { name: string; readOnly?: boolean }[];
  token: string;
  failAuth?: boolean;
  errorText?: string;
  readOnlyFlag?: boolean;
}): ChildSpec {
  const tsxEsm = pathToFileURL(require.resolve('tsx/esm')).href;
  const env: Record<string, string> = {
    FAKE_TOOLS: JSON.stringify(opts.tools),
    FAKE_TOKEN: opts.token,
  };
  if (opts.failAuth) env.FAKE_FAIL_AUTH = '1';
  if (opts.errorText !== undefined) env.FAKE_ERROR = opts.errorText;
  return {
    command: process.execPath,
    args: ['--import', tsxEsm, SERVER, ...(opts.readOnlyFlag ? ['--read-only'] : [])],
    env,
  };
}
