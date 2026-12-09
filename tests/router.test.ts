import { describe, it, expect, afterEach } from 'vitest';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { ChildPool } from '../src/core/pool.js';
import { buildCatalog, type ExposedTool } from '../src/core/catalog.js';
import { Router, type RouterDeps } from '../src/core/router.js';
import type { Account, Config } from '../src/core/config.js';
import { fakeSpec } from './fixtures/fake.js';

const fakeTools = [{ name: 'get_me', readOnly: true }, { name: 'create_issue' }, { name: 'search' }];
const toolDefs: Tool[] = fakeTools.map((t) => ({
  name: t.name,
  // "search" has its own "account" property, so the catalog renames the routing param to allmymcp_account
  inputSchema: { type: 'object', properties: t.name === 'search' ? { account: { type: 'string' } } : ({} as Record<string, object>) },
  ...(t.readOnly === undefined ? {} : { annotations: { readOnlyHint: t.readOnly } }),
}));
const acc = (alias: string, over: Partial<Account> = {}): Account =>
  ({ service: 'github', alias, readOnly: false, host: 'github.com', status: 'ok', ...over });

const pools: ChildPool[] = [];
function setup(accounts: Account[], opts: { failAuth?: string[]; resolver?: () => void; onConfigChange?: RouterDeps['onConfigChange']; refreshIfNeeded?: RouterDeps['refreshIfNeeded']; extraTools?: ExposedTool[]; emptyCatalog?: boolean } = {}) {
  let cfg: Config = { version: 1, allowFileSecrets: false, defaults: { github: 'pessoal' }, accounts, services: {} };
  const changes: Config[] = [];
  const pool = new ChildPool(async (_s, alias) => {
    opts.resolver?.();
    return fakeSpec({
      tools: fakeTools,
      token: alias === 'trabalho' ? 'tok-B' : 'tok-A',
      failAuth: opts.failAuth?.includes(alias),
    });
  });
  pools.push(pool);
  // Catalog is fixed (as if built before the config changed), so Router sees the tools even with zero live accounts.
  const catalogAccounts = [acc('pessoal'), acc('trabalho')];
  const byAcc = new Map(catalogAccounts.map((a) => [a.alias, toolDefs]));
  const router = new Router({
    pool,
    getConfig: () => cfg,
    onConfigChange: opts.onConfigChange ?? (async (c) => { cfg = c; changes.push(c); }),
    catalog: () => [...(opts.emptyCatalog ? [] : buildCatalog('github', byAcc, catalogAccounts, 'pessoal')), ...(opts.extraTools ?? [])],
    displayName: () => 'GitHub',
    services: () => ['github'],
    refreshIfNeeded: opts.refreshIfNeeded,
  });
  return { router, pool, changes, getCfg: () => cfg };
}
const texts = (r: { content: unknown }) => (r.content as { text: string }[]).map((c) => c.text);

afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.closeAll())); });

describe('Router', () => {
  it('uses the default account and appends the footer as a new last item', async () => {
    const { router } = setup([acc('pessoal'), acc('trabalho')]);
    const r = await router.call('github_get_me', {});
    expect(r.isError).toBeFalsy();
    const t = texts(r);
    expect(t[0]).toContain('by tok-A');
    expect(t.at(-1)).toBe('(conta usada: pessoal)');
  });

  it('routes an explicit account, omits the footer and strips the account arg', async () => {
    const { router } = setup([acc('pessoal'), acc('trabalho')]);
    const r = await router.call('github_get_me', { account: 'trabalho', x: 1 });
    const t = texts(r);
    expect(t).toHaveLength(1);
    expect(t[0]).toContain('by tok-B');
    expect(t[0]).toContain('args={"x":1}');
    expect(t[0]).not.toContain('account');
  });

  it('blocks write tools on read-only accounts but lets readOnlyHint tools pass', async () => {
    let starts = 0;
    const { router } = setup([acc('pessoal', { readOnly: true })], { resolver: () => { starts++; } });
    const blocked = await router.call('github_create_issue', {});
    expect(blocked.isError).toBe(true);
    expect(texts(blocked)).toEqual(['A conta "pessoal" é só leitura e "github_create_issue" pode alterar dados.']);
    expect(starts).toBe(0);
    const ok = await router.call('github_get_me', {});
    expect(ok.isError).toBeFalsy();
  });

  it('marks needs_reconnect on auth failure and keeps other accounts working', async () => {
    const { router, changes, getCfg } = setup([acc('pessoal'), acc('trabalho')], { failAuth: ['pessoal'] });
    const r = await router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['A conta "pessoal" precisa ser reconectada: use allmymcp_connect.']);
    expect(changes).toHaveLength(1);
    expect(getCfg().accounts.find((a) => a.alias === 'pessoal')!.status).toBe('needs_reconnect');
    const other = await router.call('github_get_me', { account: 'trabalho' });
    expect(texts(other)[0]).toContain('by tok-B');
    const again = await router.call('github_get_me', {});
    expect(texts(again)).toEqual(['A conta "pessoal" precisa ser reconectada: use allmymcp_connect.']);
  });

  it('reports no accounts', async () => {
    const { router } = setup([]);
    const r = await router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['Nenhuma conta GitHub conectada. Use allmymcp_connect.']);
  });

  it('reports unknown exposed tool', async () => {
    const { router } = setup([acc('pessoal')]);
    const r = await router.call('github_nope', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['Ferramenta desconhecida: github_nope.']);
  });

  it('treats pending accounts as absent', async () => {
    const { router } = setup([acc('pessoal', { status: 'pending' })]);
    const none = await router.call('github_get_me', {});
    expect(texts(none)).toEqual(['Nenhuma conta GitHub conectada. Use allmymcp_connect.']);
    const { router: r2 } = setup([acc('pessoal'), acc('trabalho', { status: 'pending' })]);
    const unk = await r2.call('github_get_me', { account: 'trabalho' });
    expect(unk.isError).toBe(true);
    expect(texts(unk)).toEqual(['Conta "trabalho" não existe em github. Contas: pessoal.']);
  });

  it('reports a tool missing in the account handle', async () => {
    const ghost: ExposedTool = { exposedName: 'github_ghost', service: 'github', originalName: 'ghost', accountParam: 'account', tool: { name: 'github_ghost', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } } };
    const { router } = setup([acc('pessoal')], { extraTools: [ghost] });
    const res = await router.call('github_ghost', {});
    expect(res.isError).toBe(true);
    expect(texts(res)).toEqual(['"github_ghost" não está disponível na conta "pessoal".']);
  });

  it('returns an error result instead of throwing when the child cannot start', async () => {
    const pool = new ChildPool(async () => { throw new Error('binário ausente'); });
    pools.push(pool);
    const accounts = [acc('pessoal')];
    const router = new Router({
      pool,
      getConfig: () => ({ version: 1, allowFileSecrets: false, defaults: { github: 'pessoal' }, accounts, services: {} }),
      onConfigChange: async () => {},
      catalog: () => buildCatalog('github', new Map([['pessoal', toolDefs]]), accounts, 'pessoal'),
      displayName: () => 'GitHub',
      services: () => ['github'],
    });
    const r = await router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['binário ausente']);
  });

  it('still returns the reconnect message when persisting the status fails', async () => {
    const rejecting = setup([acc('pessoal')], { failAuth: ['pessoal'], onConfigChange: async () => { throw new Error('disco cheio'); } });
    const r = await rejecting.router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['A conta "pessoal" precisa ser reconectada: use allmymcp_connect.']);
  });

  it('still returns the reconnect message when the account was removed meanwhile (setStatus throws)', async () => {
    const accounts = [acc('pessoal')];
    const { router } = setup(accounts, { failAuth: ['pessoal'], resolver: () => { accounts.splice(0); } });
    const r = await router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['A conta "pessoal" precisa ser reconectada: use allmymcp_connect.']);
  });

  it('reports no accounts with a real empty catalog when the service is registered', async () => {
    const { router } = setup([], { emptyCatalog: true });
    const r = await router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['Nenhuma conta GitHub conectada. Use allmymcp_connect.']);
    const other = await router.call('gitlab_get_me', {});
    expect(texts(other)).toEqual(['Ferramenta desconhecida: gitlab_get_me.']);
  });

  it('rejects a non-string account instead of falling back to the default', async () => {
    const { router } = setup([acc('pessoal'), acc('trabalho'), acc('x', { status: 'pending' })]);
    const r = await router.call('github_get_me', { account: 5 });
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['Conta inválida: use um dos apelidos: pessoal, trabalho.']);
    const empty = await router.call('github_get_me', { account: '' });
    expect(empty.isError).toBeFalsy();
    expect(texts(empty).at(-1)).toBe('(conta usada: pessoal)');
  });

  it('uses allmymcp_account when the tool has its own account property', async () => {
    const { router } = setup([acc('pessoal'), acc('trabalho', { readOnly: true })]);
    const blocked = await router.call('github_search', { allmymcp_account: 'trabalho' });
    expect(texts(blocked)).toEqual(['A conta "trabalho" é só leitura e "github_search" pode alterar dados.']);
    const ok = await router.call('github_search', { allmymcp_account: 'pessoal', account: 'repo-x' });
    expect(texts(ok)).toHaveLength(1);
    expect(texts(ok)[0]).toContain('by tok-A');
    expect(texts(ok)[0]).toContain('args={"account":"repo-x"}');
  });

  it('blocks writes on an explicitly chosen read-only account', async () => {
    const { router } = setup([acc('pessoal'), acc('trabalho', { readOnly: true })]);
    const r = await router.call('github_create_issue', { account: 'trabalho' });
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['A conta "trabalho" é só leitura e "github_create_issue" pode alterar dados.']);
  });

  it('calls refreshIfNeeded with (service, alias) after the read-only check, and turns a throw into an error result', async () => {
    const seen: string[] = [];
    const { router } = setup([acc('pessoal', { readOnly: true })], { refreshIfNeeded: async (s, a) => { seen.push(`${s}/${a}`); } });
    await router.call('github_create_issue', {});
    expect(seen).toEqual([]);
    await router.call('github_get_me', {});
    expect(seen).toEqual(['github/pessoal']);

    const boom = setup([acc('pessoal')], { refreshIfNeeded: async () => { throw new Error('refresh falhou'); } });
    const r = await boom.router.call('github_get_me', {});
    expect(r.isError).toBe(true);
    expect(texts(r)).toEqual(['refresh falhou']);
  });
});
