import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createGithubProvider } from '../src/providers/github/provider.js';
import { GITHUB_MCP_VERSION } from '../src/providers/github/binary.js';
import { allProviders } from '../src/providers/index.js';
import { removeAccount, setLogin, setStatus, type Account, type Config } from '../src/core/config.js';
import { secretKey, type SecretStore, type StoredSecret } from '../src/core/secrets.js';

const empty = (): Config => ({ version: 1, allowFileSecrets: false, defaults: {}, accounts: [], services: {} });
const acct = (readOnly: boolean): Account => ({ service: 'github', alias: 'a', readOnly, host: 'github.com', status: 'ok' });

function memStore() {
  const m = new Map<string, StoredSecret>();
  const store: SecretStore = {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
  };
  return { store, m };
}

function ctxFor(cfg: { c: Config }, store: SecretStore, reconnect = false, failures: string[] = []) {
  return {
    store,
    reconnect,
    reportFailure: (m: string) => { failures.push(m); },
    update: async (f: (c: Config) => Config) => { cfg.c = f(cfg.c); },
  };
}

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
function scripted(tokenReplies: unknown[], seen: URLSearchParams[] = []) {
  return (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/login/device/code')) {
      seen.push(new URLSearchParams(init!.body as string));
      return json({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
    }
    if (url.endsWith('/login/oauth/access_token')) return json(tokenReplies.shift());
    if (url === 'https://api.github.com/user') return json({ login: 'octocat' });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

beforeEach(() => { vi.spyOn(process.stderr, 'write').mockImplementation(() => true); process.env.ALLMYMCP_GITHUB_CLIENT_ID_RW = 'rw-id'; process.env.ALLMYMCP_GITHUB_CLIENT_ID_RO = 'ro-id'; });
afterEach(() => { vi.restoreAllMocks(); delete process.env.ALLMYMCP_GITHUB_CLIENT_ID_RW; delete process.env.ALLMYMCP_GITHUB_CLIENT_ID_RO; });

describe('github provider', () => {
  it('is registered in allProviders', () => {
    expect(allProviders().map((p) => p.id)).toContain('github');
  });

  it('childSpec for a read-only account has --read-only and the token only in env', async () => {
    const p = createGithubProvider({ ensureBinary: async () => '/bin/ghmcp' });
    const spec = await p.childSpec(acct(true), { kind: 'pat', accessToken: 'TOK' }, empty());
    expect(spec.command).toBe('/bin/ghmcp');
    expect(spec.args).toEqual(['stdio', '--read-only', '--toolsets', 'repos,issues,pull_requests,users']);
    expect(spec.env).toEqual({ GITHUB_PERSONAL_ACCESS_TOKEN: 'TOK' });
    expect(spec.args.join(' ')).not.toContain('TOK');
  });

  it('childSpec for a writable account omits --read-only and honors configured toolsets', async () => {
    const p = createGithubProvider({ ensureBinary: async () => '/bin/ghmcp' });
    const cfg = { ...empty(), services: { github: { toolsets: ['repos'] } } };
    const spec = await p.childSpec(acct(false), { kind: 'pat', accessToken: 'T' }, cfg);
    expect(spec.args).toEqual(['stdio', '--toolsets', 'repos']);
  });

  it('connect without a configured client id explains and adds nothing', async () => {
    delete process.env.ALLMYMCP_GITHUB_CLIENT_ID_RW;
    const { store } = memStore();
    const cfg = { c: empty() };
    const p = createGithubProvider({ fetch: scripted([]), sleep: async () => {} });
    const r = await p.connect('pessoal', false, ctxFor(cfg, store));
    expect(r.message).toBe(
      'O login por código do GitHub ainda não está configurado nesta instalação. Use no terminal: npx -y allmymcp add github pessoal --pat',
    );
    expect(cfg.c.accounts).toEqual([]);
  });

  it('connect with readOnly uses the RO client id, adds pending, then stores secret and marks ok with login', async () => {
    const seen: URLSearchParams[] = [];
    const { store, m } = memStore();
    const cfg = { c: empty() };
    const p = createGithubProvider({
      fetch: scripted([{ access_token: 'AT', refresh_token: 'RT', expires_in: 28800, refresh_token_expires_in: 100 }], seen),
      sleep: async () => {},
    });
    const r = await p.connect('leitura', true, ctxFor(cfg, store));
    expect(seen[0].get('client_id')).toBe('ro-id');
    expect(r.message).toBe(
      'Abra https://github.com/login/device e digite o código ABCD-1234. Depois de autorizar, a conta "leitura" aparece em allmymcp_list_accounts.',
    );
    expect(cfg.c.accounts[0]).toMatchObject({ alias: 'leitura', readOnly: true, status: 'pending' });
    expect(m.size).toBe(0);
    await until(() => cfg.c.accounts[0]?.status === 'ok');
    expect(cfg.c.accounts[0]).toMatchObject({ status: 'ok', login: 'octocat' });
    expect(m.get(secretKey('github', 'leitura'))).toMatchObject({ kind: 'app', accessToken: 'AT', clientId: 'ro-id' });
  });

  it('connect with write access uses the RW client id', async () => {
    const seen: URLSearchParams[] = [];
    const { store } = memStore();
    const cfg = { c: empty() };
    const p = createGithubProvider({ fetch: scripted([{ error: 'access_denied' }], seen), sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store));
    expect(seen[0].get('client_id')).toBe('rw-id');
    await until(() => cfg.c.accounts.length === 0);
    expect(cfg.c.accounts).toEqual([]);
  });

  it('a polling failure on a new account removes it and stores nothing', async () => {
    const { store, m } = memStore();
    const cfg = { c: empty() };
    const p = createGithubProvider({ fetch: scripted([{ error: 'access_denied' }]), sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store));
    expect(cfg.c.accounts.length).toBe(1);
    await until(() => cfg.c.accounts.length === 0);
    expect(cfg.c.accounts).toEqual([]);
    expect(m.size).toBe(0);
  });

  it('a polling failure on reconnect sets needs_reconnect', async () => {
    const { store } = memStore();
    const cfg = { c: { ...empty(), accounts: [{ ...acct(false), alias: 'x', status: 'needs_reconnect' as const }] } };
    const p = createGithubProvider({ fetch: scripted([{ error: 'expired_token' }]), sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store, true));
    expect(cfg.c.accounts[0].status).toBe('pending');
    await until(() => cfg.c.accounts[0].status === 'needs_reconnect');
    expect(cfg.c.accounts[0].status).toBe('needs_reconnect');
  });

  it('refresh delegates to the refresh flow (PAT unchanged)', async () => {
    const p = createGithubProvider({ fetch: scripted([]) });
    const pat = { kind: 'pat' as const, accessToken: 'p' };
    expect(await p.refresh!(pat)).toBe(pat);
  });

  it('successful reconnect uses setStatus, keeps readOnly and stores the new token', async () => {
    const { store, m } = memStore();
    const cfg = { c: { ...empty(), accounts: [{ ...acct(true), alias: 'x', status: 'needs_reconnect' as const, login: 'octocat' }] } };
    const p = createGithubProvider({ fetch: scripted([{ access_token: 'NEW', expires_in: 10 }]), sleep: async () => {} });
    await p.connect('x', true, ctxFor(cfg, store, true));
    await until(() => (cfg.c.accounts[0].status as string) === 'ok');
    expect(cfg.c.accounts).toHaveLength(1);
    expect(cfg.c.accounts[0]).toMatchObject({ readOnly: true, status: 'ok', login: 'octocat' });
    expect(m.get(secretKey('github', 'x'))?.accessToken).toBe('NEW');
  });

  it('reconnect as a different GitHub user stores nothing and sets needs_reconnect', async () => {
    const { store, m } = memStore();
    const cfg = { c: { ...empty(), accounts: [{ ...acct(false), alias: 'x', status: 'needs_reconnect' as const, login: 'someone-else' }] } };
    const p = createGithubProvider({ fetch: scripted([{ access_token: 'NEW', expires_in: 10 }]), sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store, true));
    await until(() => cfg.c.accounts[0].status === 'needs_reconnect');
    await new Promise((r) => setTimeout(r, 20));
    expect(cfg.c.accounts[0]).toMatchObject({ status: 'needs_reconnect', login: 'someone-else' });
    expect(m.size).toBe(0);
  });

  it('retry while pending: the first poller expiring does not touch the account', async () => {
    const { store, m } = memStore();
    const cfg = { c: empty() };
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    const f = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/login/device/code')) return json({ device_code: `dc${++n}`, user_code: 'AAAA-1111', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
      if (url.endsWith('/login/oauth/access_token')) {
        const dc = new URLSearchParams(init!.body as string).get('device_code');
        if (dc === 'dc1') { await gate; return json({ error: 'expired_token' }); }
        return json({ access_token: 'AT2', expires_in: 10 });
      }
      return json({ login: 'octocat' });
    }) as unknown as typeof fetch;
    const p = createGithubProvider({ fetch: f, sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store));
    await p.connect('x', false, ctxFor(cfg, store, true));
    await until(() => cfg.c.accounts[0]?.status === 'ok');
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(cfg.c.accounts).toHaveLength(1);
    expect(cfg.c.accounts[0].status).toBe('ok');
    expect(m.get(secretKey('github', 'x'))?.accessToken).toBe('AT2');
  });

  it('remove while pending: a late authorization stores no secret and re-creates nothing', async () => {
    const { store, m } = memStore();
    const cfg = { c: empty() };
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const f = (async (url: string) => {
      if (url.endsWith('/login/device/code')) return json({ device_code: 'dc', user_code: 'A', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
      if (url.endsWith('/login/oauth/access_token')) { await gate; return json({ access_token: 'AT', expires_in: 10 }); }
      return json({ login: 'octocat' });
    }) as unknown as typeof fetch;
    const p = createGithubProvider({ fetch: f, sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store));
    cfg.c = removeAccount(cfg.c, 'github', 'x');
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(cfg.c.accounts).toEqual([]);
    expect(m.size).toBe(0);
  });

  it('an abandoned device flow does not delete a PAT the CLI added meanwhile (I3)', async () => {
    const { store, m } = memStore();
    const cfg = { c: empty() };
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const f = (async (url: string) => {
      if (url.endsWith('/login/device/code')) return json({ device_code: 'dc', user_code: 'A', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
      if (url.endsWith('/login/oauth/access_token')) { await gate; return json({ error: 'expired_token' }); }
      return json({ login: 'octocat' });
    }) as unknown as typeof fetch;
    const p = createGithubProvider({ fetch: f, sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store));
    expect(cfg.c.accounts[0]).toMatchObject({ status: 'pending' });
    // `npx -y allmymcp add github x --pat` while the code is still waiting
    m.set(secretKey('github', 'x'), { kind: 'pat', accessToken: 'PAT' });
    cfg.c = setLogin(setStatus(cfg.c, 'github', 'x', 'ok'), 'github', 'x', 'octocat');
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(cfg.c.accounts).toHaveLength(1);
    expect(cfg.c.accounts[0]).toMatchObject({ status: 'ok', login: 'octocat' });
    expect(m.get(secretKey('github', 'x'))).toEqual({ kind: 'pat', accessToken: 'PAT' });
  });

  it('reports background failures through ctx.reportFailure (I6)', async () => {
    const { store } = memStore();
    const cfg = { c: empty() };
    const failures: string[] = [];
    const p = createGithubProvider({ fetch: scripted([{ error: 'access_denied' }]), sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store, false, failures));
    await until(() => failures.length > 0);
    expect(failures).toEqual(['A autorização foi negada no GitHub.']);
  });

  it('reports a login mismatch on reconnect (R15) through ctx.reportFailure', async () => {
    const { store } = memStore();
    const cfg = { c: { ...empty(), accounts: [{ ...acct(false), alias: 'x', status: 'needs_reconnect' as const, login: 'someone-else' }] } };
    const failures: string[] = [];
    const p = createGithubProvider({ fetch: scripted([{ access_token: 'NEW', expires_in: 10 }]), sleep: async () => {} });
    await p.connect('x', false, ctxFor(cfg, store, true, failures));
    await until(() => failures.length > 0);
    expect(failures).toEqual(['a conta "x" é de @someone-else, mas o login autorizado foi @octocat; nada foi alterado.']);
  });

  it('cacheKey combines the binary version and the toolsets', () => {
    const p = createGithubProvider();
    expect(p.cacheKey!(empty())).toBe(`${GITHUB_MCP_VERSION}|repos,issues,pull_requests,users`);
    expect(p.cacheKey!({ ...empty(), services: { github: { toolsets: ['repos'] } } })).toBe(`${GITHUB_MCP_VERSION}|repos`);
  });

  it('exposes verify (GET /user)', async () => {
    const p = createGithubProvider({ fetch: scripted([]) });
    expect(await p.verify!({ kind: 'pat', accessToken: 't' })).toBe(true);
  });
});
