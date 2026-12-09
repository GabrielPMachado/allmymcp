// Gera dist/allmymcp-<versão>.mcpb (extensão do Claude Desktop). Uso: npm run build:mcpb
//
// Estratégia de dependências (R18, bundle multiplataforma): o staging recebe um package.json só com
// as `dependencies` + o package-lock.json do projeto, e `npm install --omit=dev` instala a árvore de
// produção exatamente nas versões travadas. O @napi-rs/keyring só instala o binding da plataforma de
// quem builda (optionalDependencies com os/cpu), então forçamos os bindings das demais plataformas
// com `npm install --no-save --force`, na mesma versão do @napi-rs/keyring.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packExtension, validateManifest } from '@anthropic-ai/mcpb';

export const KEYRING_BINDINGS = ['darwin-x64', 'darwin-arm64', 'win32-x64-msvc', 'linux-x64-gnu', 'linux-arm64-gnu'];

/** Copia o template do manifest com a versão do package.json injetada. */
export function renderManifest<T extends { version: string }>(template: T, version: string): T {
  return { ...template, version };
}

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (args: string[], cwd: string) =>
  execFileSync(npm, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
const readJson = async (p: string) => JSON.parse(await readFile(p, 'utf8'));

export async function buildMcpb(): Promise<string> {
  const pkg = await readJson(join(root, 'package.json'));
  const staging = join(root, 'dist', 'mcpb-staging');
  const out = join(root, 'dist', `allmymcp-${pkg.version}.mcpb`);

  run(['run', 'build'], root);
  try {
    await rm(staging, { recursive: true, force: true });
    await mkdir(join(staging, 'server'), { recursive: true });

    const template = await readJson(join(root, 'mcpb', 'manifest.json'));
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(renderManifest(template, pkg.version), null, 2) + '\n');
    await cp(join(root, 'dist', 'cli'), join(staging, 'server', 'cli'), { recursive: true });

    // package.json do staging: "type": "module" é necessário para o node tratar server/cli/index.js como ESM.
    await writeFile(
      join(staging, 'package.json'),
      JSON.stringify({ name: 'allmymcp-mcpb', version: pkg.version, private: true, type: 'module', dependencies: pkg.dependencies }, null, 2) + '\n',
    );
    await cp(join(root, 'package-lock.json'), join(staging, 'package-lock.json'));
    run(['install', '--omit=dev', '--no-audit', '--no-fund'], staging);

    const keyring = await readJson(join(staging, 'node_modules', '@napi-rs', 'keyring', 'package.json'));
    run(
      ['install', '--no-save', '--force', '--no-audit', '--no-fund', ...KEYRING_BINDINGS.map((b) => `@napi-rs/keyring-${b}@${keyring.version}`)],
      staging,
    );

    if (!validateManifest(join(staging, 'manifest.json'))) throw new Error('mcpb validate falhou');
    const tmp = `${out}.tmp`;
    await rm(tmp, { force: true });
    if (!(await packExtension({ extensionPath: staging, outputPath: tmp, silent: true }))) throw new Error('mcpb pack falhou');
    await rename(tmp, out);
  } catch (e) {
    await rm(`${out}.tmp`, { force: true });
    throw e;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildMcpb().then((f) => console.log(`Gerado: ${f}`), (e) => { console.error(e); process.exit(1); });
}
