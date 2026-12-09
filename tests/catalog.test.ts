import { describe, expect, it } from 'vitest';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Account } from '../src/core/config.js';
import { buildCatalog } from '../src/core/catalog.js';

const acc = (alias: string, o: Partial<Account> = {}): Account => ({
  service: 'github', alias, readOnly: false, host: 'github.com', status: 'ok', ...o,
});
const tool = (name: string, o: Partial<Tool> = {}): Tool => ({
  name, description: `desc ${name}`,
  inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] }, ...o,
});

describe('buildCatalog', () => {
  const accounts = [acc('pessoal'), acc('trabalho', { readOnly: true })];

  it('unites tools by name, prefixes, and adds account enum outside required', () => {
    const m = new Map([
      ['pessoal', [tool('create_issue'), tool('get_me')]],
      ['trabalho', [tool('get_me'), tool('list_repos')]],
    ]);
    const cat = buildCatalog('github', m, accounts, 'pessoal');
    expect(cat.map((t) => t.exposedName).sort()).toEqual(
      ['github_create_issue', 'github_get_me', 'github_list_repos']);
    const t = cat.find((x) => x.exposedName === 'github_create_issue')!;
    expect(t.service).toBe('github');
    expect(t.originalName).toBe('create_issue');
    expect(t.accountParam).toBe('account');
    const props = t.tool.inputSchema.properties as Record<string, any>;
    expect(props.account.enum).toEqual(['pessoal', 'trabalho']);
    expect(props.account.description).toBe('Conta a usar. Padrão: pessoal.');
    expect(t.tool.inputSchema.required).toEqual(['repo']);
    expect(t.tool.description).toContain('(padrão)');
    expect(t.tool.description).toContain('(só leitura)');
    expect(t.tool.description).toContain('\n\nContas: pessoal (padrão), trabalho (só leitura).');
  });

  it('prefers the variant from a non-read-only account, keeping its annotations', () => {
    const w = tool('get_me', { annotations: { readOnlyHint: false } });
    const r = tool('get_me', { annotations: { readOnlyHint: true }, description: 'ro' });
    const cat = buildCatalog('github', new Map([['trabalho', [r]], ['pessoal', [w]]]), accounts, 'pessoal');
    expect(cat).toHaveLength(1);
    expect(cat[0].tool.annotations).toEqual({ readOnlyHint: false });
    expect(cat[0].tool.description).toMatch(/^desc get_me/);
  });

  it('renames to allmymcp_account on conflict and documents it', () => {
    const t = tool('x', { inputSchema: { type: 'object', properties: { account: { type: 'string' } } } });
    const cat = buildCatalog('github', new Map([['pessoal', [t]]]), accounts, 'pessoal');
    const props = cat[0].tool.inputSchema.properties as Record<string, any>;
    expect(cat[0].accountParam).toBe('allmymcp_account');
    expect(props.account).toEqual({ type: 'string' });
    expect(props.allmymcp_account.enum).toEqual(['pessoal', 'trabalho']);
    expect(cat[0].tool.description).toContain('allmymcp_account');
  });

  it('does not mutate inputs and handles missing schema parts', () => {
    const t = tool('x');
    const before = JSON.stringify(t);
    buildCatalog('github', new Map([['pessoal', [t]]]), accounts, undefined);
    expect(JSON.stringify(t)).toBe(before);
    const bare = { name: 'b', inputSchema: {} } as unknown as Tool;
    const cat = buildCatalog('github', new Map([['pessoal', [bare]]]), accounts, undefined);
    expect(cat[0].tool.inputSchema.type).toBe('object');
    expect((cat[0].tool.inputSchema.properties as any).account.enum).toEqual(['pessoal', 'trabalho']);
  });

  it('ignores unknown aliases and excludes pending accounts', () => {
    const accs = [acc('pessoal'), acc('novo', { status: 'pending' }), acc('outro', { service: 'x' })];
    const m = new Map([['pessoal', [tool('a')]], ['fantasma', [tool('ghost')]], ['novo', [tool('p')]]]);
    const cat = buildCatalog('github', m, accs, 'pessoal');
    expect(cat.map((t) => t.originalName)).toEqual(['a']);
    expect((cat[0].tool.inputSchema.properties as any).account.enum).toEqual(['pessoal']);
    expect(cat[0].tool.description).not.toContain('novo');
  });
});
