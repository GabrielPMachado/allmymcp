import { createHash } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import * as tar from 'tar';
import AdmZip from 'adm-zip';
import { binDir } from '../../core/paths.js';

export const GITHUB_MCP_VERSION = '2.3.0';
const REPO_BASE = `https://github.com/github/github-mcp-server/releases/download/v${GITHUB_MCP_VERSION}/`;
const CHECKSUMS_NAME = `github-mcp-server_${GITHUB_MCP_VERSION}_checksums.txt`;
const ENV_VAR = 'ALLMYMCP_GITHUB_MCP_BIN';

export class BinaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinaryError';
  }
}

const OS: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', darwin: 'Darwin', win32: 'Windows' };
const ARCH: Record<string, string> = { x64: 'x86_64', arm64: 'arm64', ia32: 'i386' };

export function assetName(platform: NodeJS.Platform, arch: string): string {
  const os = OS[platform];
  const cpu = ARCH[arch];
  if (!os || !cpu) {
    throw new BinaryError(
      `Plataforma não suportada: ${platform}/${arch}. Defina ${ENV_VAR} com o caminho de um github-mcp-server.`,
    );
  }
  return `github-mcp-server_${os}_${cpu}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
}

export interface EnsureOptions {
  fetchImpl?: typeof fetch;
  dir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  which?: (cmd: string) => Promise<string | null>;
}

async function exists(p: string, mode = constants.F_OK): Promise<boolean> {
  try { await access(p, mode); return true; } catch { return false; }
}

async function defaultWhich(cmd: string): Promise<string | null> {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    if (!d) continue;
    for (const e of exts) {
      const p = join(d, cmd + e);
      if (await exists(p, process.platform === 'win32' ? constants.F_OK : constants.X_OK)) return p;
    }
  }
  return null;
}

const inFlight = new Map<string, Promise<string>>();

export async function ensureGithubBinary(opts: EnsureOptions = {}): Promise<string> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const dir = opts.dir ?? binDir();
  const which = opts.which ?? defaultWhich;
  const exe = platform === 'win32' ? 'github-mcp-server.exe' : 'github-mcp-server';

  const fromEnv = env[ENV_VAR];
  if (fromEnv) {
    if (!(await exists(fromEnv))) {
      throw new BinaryError(`${ENV_VAR} aponta para um arquivo que não existe: ${fromEnv}`);
    }
    return fromEnv;
  }

  const onPath = await which('github-mcp-server');
  if (onPath) return onPath;

  const finalPath = join(dir, `github-mcp-server-${GITHUB_MCP_VERSION}${platform === 'win32' ? '.exe' : ''}`);
  if (await exists(finalPath)) return finalPath;

  const asset = assetName(platform, arch);
  let pending = inFlight.get(finalPath);
  if (!pending) {
    pending = download({ fetchImpl: opts.fetchImpl ?? fetch, dir, asset, exe, platform, finalPath })
      .finally(() => inFlight.delete(finalPath));
    inFlight.set(finalPath, pending);
  }
  return pending;
}

interface DownloadArgs {
  fetchImpl: typeof fetch; dir: string; asset: string; exe: string;
  platform: NodeJS.Platform; finalPath: string;
}

async function get(fetchImpl: typeof fetch, name: string, timeoutMs: number): Promise<Buffer> {
  try {
    const res = await fetchImpl(REPO_BASE + name, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new BinaryError(
      `Não foi possível baixar ${name} (${e instanceof Error ? e.message : String(e)}). ` +
      `Sem conexão? Instale o github-mcp-server manualmente e defina ${ENV_VAR} com o caminho do executável.`,
    );
  }
}

async function download(a: DownloadArgs): Promise<string> {
  await mkdir(a.dir, { recursive: true, mode: 0o700 });
  const tmp = await mkdtemp(join(a.dir, '.part-'));
  try {
    const checksums = (await get(a.fetchImpl, CHECKSUMS_NAME, 30_000)).toString('utf8');
    const line = checksums.split(/\r?\n/).map((l) => l.trim().split(/\s+/))
      .find((p) => p.length >= 2 && p[1].replace(/^\*/, '') === a.asset);
    if (!line) throw new BinaryError(`Checksum de ${a.asset} não encontrado em ${CHECKSUMS_NAME}.`);

    const archive = await get(a.fetchImpl, a.asset, 120_000);
    const actual = createHash('sha256').update(archive).digest('hex');
    if (actual !== line[0].toLowerCase()) {
      throw new BinaryError(`Checksum sha256 inválido para ${a.asset}: esperado ${line[0]}, obtido ${actual}. Download descartado.`);
    }

    const extracted = join(tmp, 'out');
    await mkdir(extracted);
    if (a.asset.endsWith('.zip')) {
      const entry = new AdmZip(archive).getEntries()
        .find((e) => !e.isDirectory && e.entryName.split('/').pop() === a.exe);
      if (!entry) throw new BinaryError(`${a.exe} não encontrado dentro de ${a.asset}.`);
      await writeFile(join(extracted, a.exe), entry.getData());
    } else {
      const file = join(tmp, a.asset);
      await writeFile(file, archive);
      await tar.extract({
        file, cwd: extracted,
        filter: (_p, entry) => 'type' in entry && (entry.type === 'File' || entry.type === 'Directory'),
      });
    }

    const found = await findFile(extracted, a.exe);
    if (!found) throw new BinaryError(`${a.exe} não encontrado dentro de ${a.asset}.`);
    if (a.platform !== 'win32') await chmod(found, 0o755);
    await rename(found, a.finalPath);
    return a.finalPath;
  } catch (e) {
    if (e instanceof BinaryError) throw e;
    throw new BinaryError(
      `Falha ao preparar o github-mcp-server (${e instanceof Error ? e.message : String(e)}). ` +
      `Você pode instalá-lo manualmente e definir ${ENV_VAR}.`,
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function findFile(root: string, name: string): Promise<string | null> {
  for (const ent of await readdir(root, { withFileTypes: true })) {
    const p = join(root, ent.name);
    if (ent.isDirectory()) {
      const r = await findFile(p, name);
      if (r) return r;
    } else if (ent.isFile() && ent.name === name) return p;
  }
  return null;
}
