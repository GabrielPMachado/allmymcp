import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(root + p, 'utf8');
const READMES = ['README.md', 'README.pt-BR.md'];

const SLUG = 'GabrielPMachado/allmymcp';
const INSTALL = [
  'claude mcp add allmymcp -- npx -y allmymcp serve',
  `/plugin marketplace add ${SLUG}`,
  '/plugin install allmymcp@allmymcp',
];

describe('docs', () => {
  it.each(READMES)('%s has the install commands and allmymcp_connect', (f) => {
    expect(existsSync(root + f)).toBe(true);
    const t = read(f);
    for (const c of INSTALL) expect(t).toContain(c);
    expect(t).toContain('allmymcp_connect');
  });

  it.each(READMES)('%s mentions the global install', (f) => {
    expect(read(f)).toContain('npm i -g allmymcp');
  });

  it.each(READMES)('%s security notes name npm and GitHub Releases as the only network use', (f) => {
    const t = read(f);
    expect(t).toContain('`npx`');
    expect(t).toContain('GitHub Releases');
    expect(t).not.toMatch(/Nothing is sent anywhere except to GitHub|Nada é enviado a lugar nenhum além do GitHub/);
  });

  it('the READMEs link to each other', () => {
    expect(read('README.md')).toContain('README.pt-BR.md');
    expect(read('README.pt-BR.md')).toContain('README.md');
  });

  it('CONTRIBUTING and maintainers guide exist', () => {
    expect(existsSync(root + 'CONTRIBUTING.md')).toBe(true);
    expect(existsSync(root + 'docs/maintainers/github-apps.md')).toBe(true);
  });

  it.each(READMES)('every `allmymcp <command>` in %s is a real CLI command', (f) => {
    const cli = read('src/cli/index.ts');
    const known = new Set<string>();
    for (const m of cli.matchAll(/(?:program|add)\s*\.command\('([a-z-]+)/g)) known.add(m[1]!);
    expect(known).toContain('doctor');
    const t = read(f);
    const code = [...t.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`/g)].map((m) => m[1] ?? m[2] ?? '');
    const used = new Set<string>();
    for (const c of code) {
      for (const m of c.matchAll(/npx -y allmymcp ([a-z][a-z-]*)/g)) used.add(m[1]!);
    }
    expect(used.size).toBeGreaterThan(0);
    expect(t).not.toMatch(/(?<!npx -y )(?<![\w@\/-])allmymcp (add|doctor|list|remove|default)\b/);
    for (const cmd of used) expect(known, `unknown command: allmymcp ${cmd}`).toContain(cmd);
  });

  it('the marketplace install command matches .claude-plugin/marketplace.json', () => {
    const m = JSON.parse(read('.claude-plugin/marketplace.json')) as { name: string; plugins: { name: string }[] };
    const t = read('README.md');
    expect(t).toContain(`/plugin install ${m.plugins[0]!.name}@${m.name}`);
    expect(t).toContain(`/plugin marketplace add ${SLUG}`);
  });
});
