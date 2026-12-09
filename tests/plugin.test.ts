import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(root + p, 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string };

describe('plugin files', () => {
  it('.mcp.json runs allmymcp@<package version> serve', () => {
    const mcp = JSON.parse(read('plugin/.mcp.json'));
    expect(mcp.mcpServers.allmymcp.command).toBe('npx');
    const args: string[] = mcp.mcpServers.allmymcp.args;
    expect(args).toEqual(['-y', `allmymcp@${pkg.version}`, 'serve']);
  });

  it('plugin.json is valid and versioned like the package', () => {
    const p = JSON.parse(read('plugin/.claude-plugin/plugin.json'));
    expect(p.name).toBe('allmymcp');
    expect(p.version).toBe(pkg.version);
  });

  it('marketplace.json lists the allmymcp plugin at ./plugin', () => {
    const m = JSON.parse(read('.claude-plugin/marketplace.json'));
    expect(m.name).toBe('allmymcp');
    expect(m.owner.name).toBe('Demonity');
    expect(m.plugins).toEqual([expect.objectContaining({ name: 'allmymcp', source: './plugin' })]);
  });

  it('SKILL.md has frontmatter with name and description and the key rules', () => {
    const s = read('plugin/skills/allmymcp/SKILL.md');
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(s);
    expect(fm).not.toBeNull();
    expect(fm![1]).toMatch(/^name: allmymcp$/m);
    expect(fm![1]).toMatch(/^description: .{20,}/m);
    for (const k of ['account', 'allmymcp_list_accounts', 'allmymcp_connect', 'npx -y allmymcp add github <alias> --pat', 'precisa ser reconectada', 'conta usada', 'falhou:'])
      expect(s).toContain(k);
  });
});

describe('package.json metadata (M7)', () => {
  const p = JSON.parse(read('package.json'));
  it('has no npm-init leftovers and real author/keywords', () => {
    expect(p.directories).toBeUndefined();
    expect(p.author).toBe('Demonity');
    expect(p.keywords).toEqual(['mcp', 'claude', 'multi-account', 'github']);
  });
  it('points at the GitHub repo', () => {
    expect(p.repository).toEqual({ type: 'git', url: 'git+https://github.com/GabrielPMachado/allmymcp.git' });
    expect(p.homepage).toBe('https://github.com/GabrielPMachado/allmymcp#readme');
    expect(p.bugs).toEqual({ url: 'https://github.com/GabrielPMachado/allmymcp/issues' });
  });
  it('publishes dist without the .mcpb bundle or its staging dir', () => {
    expect(p.files).toEqual(['dist', '!dist/*.mcpb', '!dist/mcpb-staging']);
  });
});
