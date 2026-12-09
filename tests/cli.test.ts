import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execa } from 'execa';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const TSX = resolve('node_modules/.bin/tsx');
const ENTRY = resolve('src/cli/index.ts');

let home: string;
const env = () => ({ ALLMYMCP_HOME: home, ALLMYMCP_TEST_KEYCHAIN: 'memory' });
const run = (...args: string[]) =>
  execa(TSX, [ENTRY, ...args], { env: env(), extendEnv: true, reject: false, stdin: 'ignore' });

const seed = (cfg: object) => writeFile(join(home, 'config.json'), JSON.stringify(cfg), 'utf8');
const readCfg = async () => JSON.parse(await readFile(join(home, 'config.json'), 'utf8'));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'allmymcp-cli-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('cli', () => {
  it('list with no accounts prints "Nenhuma conta conectada."', async () => {
    const r = await run('list');
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe('Nenhuma conta conectada.');
  });

  it('list prints the same line format as allmymcp_list_accounts', async () => {
    await seed({
      version: 1,
      allowFileSecrets: false,
      defaults: { github: 'pessoal' },
      accounts: [
        { service: 'github', alias: 'pessoal', readOnly: false, host: 'github.com', status: 'ok', login: 'octo' },
        { service: 'github', alias: 'leitura', readOnly: true, host: 'github.com', status: 'needs_reconnect' },
      ],
      services: {},
    });
    const r = await run('list');
    expect(r.stdout).toBe('github · pessoal (padrão) · escrita · ok · @octo\ngithub · leitura · só leitura · needs_reconnect');
  });

  it('default for a missing account exits 1 with a message on stderr', async () => {
    const r = await run('default', 'github', 'x');
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('Conta "x" não encontrada em github.');
    expect(r.stdout).toBe('');
  });

  it('remove of an unknown account exits 1', async () => {
    const r = await run('remove', 'github', 'nada');
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('não encontrada');
  });

  it('default and remove update config.json', async () => {
    const acc = (alias: string) => ({ service: 'github', alias, readOnly: false, host: 'github.com', status: 'ok' });
    await seed({ version: 1, allowFileSecrets: false, defaults: { github: 'a' }, accounts: [acc('a'), acc('b')], services: {} });
    expect((await run('default', 'github', 'b')).exitCode).toBe(0);
    expect((await readCfg()).defaults.github).toBe('b');
    expect((await run('remove', 'github', 'b')).exitCode).toBe(0);
    const cfg = await readCfg();
    expect(cfg.accounts.map((a: { alias: string }) => a.alias)).toEqual(['a']);
    expect(cfg.defaults.github).toBe('a');
  });

  it('add github with an invalid alias exits 1', async () => {
    const r = await run('add', 'github', 'Inválido!', '--pat');
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('Apelido inválido');
  });

  it('add github without --pat and without client ID points to --pat', async () => {
    const r = await execa(TSX, [ENTRY, 'add', 'github', 'pessoal'], {
      env: { ...env(), ALLMYMCP_GITHUB_CLIENT_ID_RW: '', ALLMYMCP_GITHUB_CLIENT_ID_RO: '' },
      reject: false,
      stdin: 'ignore',
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('npx -y allmymcp add github pessoal --pat');
  });

  it('doctor --allow-file-secrets saves allowFileSecrets:true', async () => {
    const bin = join(home, 'fake-github-mcp-server');
    await writeFile(bin, '#!/bin/sh\n', { mode: 0o755 });
    const r = await execa(TSX, [ENTRY, 'doctor', '--allow-file-secrets'], {
      env: { ...env(), ALLMYMCP_GITHUB_MCP_BIN: bin },
      reject: false,
      stdin: 'ignore',
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('✔ Node');
    expect(r.stdout).toContain(`✔ github-mcp-server: ${bin}`);
    expect(r.stdout).not.toContain('✖');
    expect((await readCfg()).allowFileSecrets).toBe(true);
  });

  it('serve speaks MCP over stdio and exposes exactly the 4 management tools', async () => {
    const transport = new StdioClientTransport({
      command: TSX,
      args: [ENTRY, 'serve'],
      env: { ...(process.env as Record<string, string>), ...env() },
      stderr: 'ignore',
    });
    const client = new Client({ name: 'cli-test', version: '0.0.0' });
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
  });

  it('with no args and piped stdin it serves, answers initialize, and exits 0 when stdin closes', async () => {
    const child = execa(TSX, [ENTRY], { env: env(), extendEnv: true, reject: false, stdin: 'pipe' });
    child.stdin!.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } },
      }) + '\n',
    );
    // wait for the response line before closing stdin
    await new Promise<void>((res, rej) => {
      let buf = '';
      const t = setTimeout(() => rej(new Error('sem resposta do initialize')), 15000);
      child.stdout!.on('data', (d) => {
        buf += d;
        if (buf.includes('\n')) { clearTimeout(t); res(); }
      });
    });
    child.stdin!.end();
    const r = await child;
    expect(r.exitCode).toBe(0);
    const lines = r.stdout.split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(JSON.parse(l).jsonrpc).toBe('2.0');
    expect(JSON.parse(lines[0]!).result.serverInfo.name).toBe('allmymcp');
  });

  it('add --read-only on a writable account being reconnected says the mode is kept (stderr)', async () => {
    await seed({
      version: 1,
      allowFileSecrets: false,
      defaults: { github: 'a' },
      accounts: [{ service: 'github', alias: 'a', readOnly: false, host: 'github.com', status: 'needs_reconnect', login: 'octo' }],
      services: {},
    });
    const r = await run('add', 'github', 'a', '--read-only');
    expect(r.stderr).toContain('Modo da conta mantido (escrita). Para mudar, remova e adicione de novo.');
    expect(r.stdout).toBe('');
  });

  it('--version prints the package.json version and no source file hardcodes it (M8)', async () => {
    const pkg = JSON.parse(await readFile(resolve('package.json'), 'utf8')) as { version: string };
    const r = await run('--version');
    expect(r.stdout).toBe(pkg.version);
    for (const f of ['src/cli/index.ts', 'src/core/server.ts', 'src/core/child.ts']) {
      expect(await readFile(resolve(f), 'utf8')).not.toContain(`'${pkg.version}'`);
    }
  });
});
