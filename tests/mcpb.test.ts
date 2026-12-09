import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { validateManifest } from '@anthropic-ai/mcpb';
import { renderManifest, KEYRING_BINDINGS } from '../scripts/build-mcpb.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(await readFile(root + 'package.json', 'utf8')) as { version: string };
const template = JSON.parse(await readFile(root + 'mcpb/manifest.json', 'utf8'));

describe('mcpb manifest', () => {
  it('renderManifest injects the package version and keeps the required fields', () => {
    const m = renderManifest(template, pkg.version);
    expect(m.version).toBe(pkg.version);
    expect(m.name).toBe('allmymcp');
    expect(m.display_name).toBe('AllMyMCP');
    expect(m.description).toContain('All your accounts, one MCP.');
    expect(m.author).toEqual({ name: 'Demonity' });
    expect(m.license).toBe('MIT');
    expect(m.server.type).toBe('node');
    expect(m.server.entry_point).toBe('server/cli/index.js');
    expect(m.server.mcp_config.command).toBe('node');
    expect(m.server.mcp_config.args).toEqual(['${__dirname}/server/cli/index.js', 'serve']);
    expect(m.compatibility.platforms).toEqual(['darwin', 'win32', 'linux']);
    expect(m.compatibility.runtimes.node).toBe('>=20');
    expect(m.user_config).toBeUndefined();
  });

  it('template keeps the 0.0.0 placeholder and renderManifest does not mutate it', () => {
    expect(template.version).toBe('0.0.0');
    const before = JSON.stringify(template);
    const m = renderManifest(template, '9.9.9');
    expect(m.version).toBe('9.9.9');
    expect(m).not.toBe(template);
    expect(JSON.stringify(template)).toBe(before);
  });

  it('rendered manifest passes the official mcpb validator', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'allmymcp-mf-'));
    try {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(dir, 'manifest.json'), JSON.stringify(renderManifest(template, pkg.version)));
      // entry_point não precisa existir para o validador de manifest
      expect(validateManifest(join(dir, 'manifest.json'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('forces the keyring bindings of every supported desktop platform', () => {
    expect(KEYRING_BINDINGS).toEqual([
      'darwin-x64',
      'darwin-arm64',
      'win32-x64-msvc',
      'linux-x64-gnu',
      'linux-arm64-gnu',
    ]);
  });
});

// Lento (npm install + pack): opt-in com MCPB_E2E=1.
describe.skipIf(!process.env.MCPB_E2E)('mcpb package (e2e)', () => {
  it('builds a cross-platform bundle whose server starts and lists the 4 tools', async () => {
    execFileSync('npm', ['run', 'build:mcpb'], { cwd: root, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' });
    const file = join(root, 'dist', `allmymcp-${pkg.version}.mcpb`);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(join(root, 'dist', 'mcpb-staging'))).toBe(false);

    const tmp = await mkdtemp(join(tmpdir(), 'allmymcp-mcpb-'));
    try {
      const zip = new AdmZip(file);
      const names = zip.getEntries().map((e) => e.entryName);
      expect(names).toContain('manifest.json');
      expect(names).toContain('server/cli/index.js');
      for (const b of KEYRING_BINDINGS) {
        expect(names.some((n) => n.startsWith(`node_modules/@napi-rs/keyring-${b}/`) && n.endsWith('.node'))).toBe(true);
      }
      for (const dev of ['vitest', 'tsup', 'typescript', '@anthropic-ai/mcpb', 'execa', 'tsx']) {
        expect(names.some((n) => n.startsWith(`node_modules/${dev}/`)), `dev dep ${dev} leaked`).toBe(false);
      }
      expect(names.some((n) => n.startsWith('node_modules/@napi-rs/keyring/'))).toBe(true);
      expect(names.some((n) => n.startsWith('node_modules/@modelcontextprotocol/sdk/'))).toBe(true);
      zip.extractAllTo(join(tmp, 'x'), true);
      const manifest = JSON.parse(await readFile(join(tmp, 'x', 'manifest.json'), 'utf8'));
      expect(manifest.version).toBe(pkg.version);

      const client = new Client({ name: 'mcpb-test', version: '0.0.0' });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [join(tmp, 'x', 'server', 'cli', 'index.js'), 'serve'],
        env: { ...(process.env as Record<string, string>), ALLMYMCP_HOME: join(tmp, 'home'), ALLMYMCP_TEST_KEYCHAIN: 'memory' },
      });
      try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name).sort()).toEqual([
          'allmymcp_connect',
          'allmymcp_list_accounts',
          'allmymcp_remove',
          'allmymcp_set_default',
        ]);
      } finally {
        await client.close();
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }, 300_000);
});
