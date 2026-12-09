import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readdir, writeFile, readFile, stat, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as tar from 'tar';
import AdmZip from 'adm-zip';
import {
  assetName, ensureGithubBinary, BinaryError, GITHUB_MCP_VERSION,
} from '../src/providers/github/binary.js';

const BASE = `https://github.com/github/github-mcp-server/releases/download/v${GITHUB_MCP_VERSION}/`;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const noWhich = async () => null;

async function makeTarGz(work: string, subdir?: string): Promise<Buffer> {
  const src = join(work, 'src-tar');
  const target = subdir ? join(src, subdir) : src;
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'github-mcp-server'), '#!/bin/sh\necho fake\n');
  await writeFile(join(target, 'README.md'), 'x');
  const out = join(work, 'a.tar.gz');
  await tar.create({ gzip: true, file: out, cwd: src }, await readdir(src));
  return readFile(out);
}

function makeZip(): Buffer {
  const z = new AdmZip();
  z.addFile('github-mcp-server.exe', Buffer.from('MZfake'));
  z.addFile('LICENSE', Buffer.from('mit'));
  return z.toBuffer();
}

function fakeFetch(asset: string, archive: Buffer, checksum = sha(archive)) {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u === `${BASE}github-mcp-server_${GITHUB_MCP_VERSION}_checksums.txt`) {
      return new Response(`${checksum}  ${asset}\n${'0'.repeat(64)}  other_asset\n`);
    }
    if (u === `${BASE}${asset}`) return new Response(new Uint8Array(archive));
    return new Response('nope', { status: 404 });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe('assetName', () => {
  it('maps platforms and archs', () => {
    expect(assetName('linux', 'x64')).toBe('github-mcp-server_Linux_x86_64.tar.gz');
    expect(assetName('darwin', 'arm64')).toBe('github-mcp-server_Darwin_arm64.tar.gz');
    expect(assetName('win32', 'x64')).toBe('github-mcp-server_Windows_x86_64.zip');
    expect(assetName('linux', 'ia32')).toBe('github-mcp-server_Linux_i386.tar.gz');
  });
  it('rejects unsupported', () => {
    expect(() => assetName('freebsd', 'x64')).toThrow(BinaryError);
    expect(() => assetName('linux', 'mips')).toThrow(BinaryError);
  });
});

describe('ensureGithubBinary', () => {
  let work: string; let dir: string;
  beforeEach(async () => { work = await mkdtemp(join(tmpdir(), 'amm-bin-')); dir = join(work, 'bin'); });
  afterEach(async () => { await rm(work, { recursive: true, force: true }); });
  const base = () => ({ dir, platform: 'linux' as const, arch: 'x64', env: {}, which: noWhich });

  it('downloads, verifies, extracts a tar.gz and cleans up', async () => {
    const f = fakeFetch('github-mcp-server_Linux_x86_64.tar.gz', await makeTarGz(work));
    const p = await ensureGithubBinary({ ...base(), fetchImpl: f });
    expect(p).toBe(join(dir, `github-mcp-server-${GITHUB_MCP_VERSION}`));
    expect(await readFile(p, 'utf8')).toContain('fake');
    expect((await stat(p)).mode & 0o111).not.toBe(0);
    expect(await readdir(dir)).toEqual([`github-mcp-server-${GITHUB_MCP_VERSION}`]);
  });

  it('finds the executable in a subdirectory of the archive', async () => {
    const f = fakeFetch('github-mcp-server_Linux_x86_64.tar.gz', await makeTarGz(work, 'nested'));
    const p = await ensureGithubBinary({ ...base(), fetchImpl: f });
    expect(await readFile(p, 'utf8')).toContain('fake');
  });

  it('downloads a zip on Windows', async () => {
    const f = fakeFetch('github-mcp-server_Windows_x86_64.zip', makeZip());
    const p = await ensureGithubBinary({ ...base(), platform: 'win32', fetchImpl: f });
    expect(p).toBe(join(dir, `github-mcp-server-${GITHUB_MCP_VERSION}.exe`));
    expect(await readFile(p, 'utf8')).toBe('MZfake');
    expect(await readdir(dir)).toEqual([`github-mcp-server-${GITHUB_MCP_VERSION}.exe`]);
  });

  it('wrong checksum -> BinaryError and nothing left in dir', async () => {
    const f = fakeFetch('github-mcp-server_Linux_x86_64.tar.gz', await makeTarGz(work), 'a'.repeat(64));
    await expect(ensureGithubBinary({ ...base(), fetchImpl: f })).rejects.toThrow(BinaryError);
    expect(await readdir(dir)).toEqual([]);
  });

  it('asset missing from checksums -> BinaryError', async () => {
    const f = fakeFetch('github-mcp-server_Linux_arm64.tar.gz', await makeTarGz(work));
    await expect(ensureGithubBinary({ ...base(), fetchImpl: f })).rejects.toThrow(BinaryError);
    expect(await readdir(dir)).toEqual([]);
  });

  it('offline -> BinaryError mentioning ALLMYMCP_GITHUB_MCP_BIN', async () => {
    const f = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const err = await ensureGithubBinary({ ...base(), fetchImpl: f }).catch((e) => e);
    expect(err).toBeInstanceOf(BinaryError);
    expect(err.message).toContain('ALLMYMCP_GITHUB_MCP_BIN');
    expect(await readdir(dir).catch(() => [])).toEqual([]);
  });

  it('timeout -> BinaryError mentioning env var, and fetch gets a signal', async () => {
    const f = vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    await expect(ensureGithubBinary({ ...base(), fetchImpl: f as unknown as typeof fetch }))
      .rejects.toThrow(/ALLMYMCP_GITHUB_MCP_BIN/);
    expect((f.mock.calls[0] as unknown[])[1]).toHaveProperty('signal');
  });

  it('symlink entry named github-mcp-server -> BinaryError, nothing left', async () => {
    const src = join(work, 'src-link');
    await mkdir(src, { recursive: true });
    await writeFile(join(work, 'victim'), 'v');
    await symlink(join(work, 'victim'), join(src, 'github-mcp-server'));
    const out = join(work, 'l.tar.gz');
    await tar.create({ gzip: true, file: out, cwd: src }, ['github-mcp-server']);
    const f = fakeFetch('github-mcp-server_Linux_x86_64.tar.gz', await readFile(out));
    await expect(ensureGithubBinary({ ...base(), fetchImpl: f })).rejects.toThrow(BinaryError);
    expect(await readdir(dir)).toEqual([]);
    expect((await stat(join(work, 'victim'))).mode & 0o111).toBe(0);
  });

  it('HTTP error status -> BinaryError mentioning env var', async () => {
    const f = vi.fn(async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    await expect(ensureGithubBinary({ ...base(), fetchImpl: f })).rejects.toThrow(/ALLMYMCP_GITHUB_MCP_BIN/);
  });

  it('already downloaded -> no fetch', async () => {
    await mkdir(dir, { recursive: true });
    const existing = join(dir, `github-mcp-server-${GITHUB_MCP_VERSION}`);
    await writeFile(existing, 'x');
    const f = vi.fn() as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    expect(await ensureGithubBinary({ ...base(), fetchImpl: f })).toBe(existing);
    expect(f).not.toHaveBeenCalled();
  });

  it('env var wins; missing file -> BinaryError', async () => {
    const bin = join(work, 'mine');
    await writeFile(bin, 'x');
    const f = vi.fn() as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    expect(await ensureGithubBinary({ ...base(), env: { ALLMYMCP_GITHUB_MCP_BIN: bin }, fetchImpl: f })).toBe(bin);
    await expect(
      ensureGithubBinary({ ...base(), env: { ALLMYMCP_GITHUB_MCP_BIN: join(work, 'nope') }, fetchImpl: f }),
    ).rejects.toThrow(BinaryError);
    expect(f).not.toHaveBeenCalled();
  });

  it('PATH lookup beats downloaded and download', async () => {
    const f = vi.fn() as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const which = vi.fn(async (c: string) => (c === 'github-mcp-server' ? '/usr/bin/github-mcp-server' : null));
    expect(await ensureGithubBinary({ ...base(), which, fetchImpl: f })).toBe('/usr/bin/github-mcp-server');
    expect(f).not.toHaveBeenCalled();
  });

  it('concurrent calls share one download', async () => {
    const f = fakeFetch('github-mcp-server_Linux_x86_64.tar.gz', await makeTarGz(work));
    const [a, b] = await Promise.all([
      ensureGithubBinary({ ...base(), fetchImpl: f }),
      ensureGithubBinary({ ...base(), fetchImpl: f }),
    ]);
    expect(a).toBe(b);
    expect(f).toHaveBeenCalledTimes(2); // checksums + archive, once
  });
});
