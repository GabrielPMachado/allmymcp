import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createServer, type AllMyMcpServer } from '../src/core/server.js';
import { createSecretStore, defaultKeychain, dynamicSecretStore, secretKey, type KeychainLike, type SecretStore } from '../src/core/secrets.js';
import { CredentialsRejectedError, type Provider } from '../src/core/provider.js';
import { cacheDir } from '../src/core/paths.js';
import { existsSync } from 'node:fs';
import { addAccount, loadConfig, removeAccount, saveConfig, setDefault } from '../src/core/config.js';
import { fakeProvider } from './fixtures/fake-provider.js';

const MGMT = ['allmymcp_connect', 'allmymcp_list_accounts', 'allmymcp_remove', 'allmymcp_set_default'];

let home: string;
let store: SecretStore;
let srv: AllMyMcpServer;
let client: Client;
let changed = 0;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'allmymcp-srv-'));
  process.env.ALLMYMCP_HOME = home;
  process.env.ALLMYMCP_TEST_KEYCHAIN = 'memory';
  store = await createSecretStore({ allowFileSecrets: false, keychain: defaultKeychain() });
  await boot(fakeProvider());
});

async function boot(provider: Provider) {
  srv = createServer({ providers: [provider], store });
  client = new Client({ name: 'test', version: '0.0.0' });
  changed = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { changed++; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await srv.server.connect(a);
  await client.connect(b);
}

async function shutdown() {
  await client.close();
  await srv.close();
}

afterEach(async () => {
  await shutdown();
  await rm(home, { recursive: true, force: true });
  delete process.env.ALLMYMCP_HOME;
});

const names = async () => (await client.listTools()).tools.map((t) => t.name).sort();
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const content = r.content as { type: string; text: string }[];
  return { isError: r.isError === true, text: content.map((c) => c.text).join('\n') };
};
const connect = (alias: string, extra: Record<string, unknown> = {}) =>
  call('allmymcp_connect', { service: 'fake', alias, ...extra });
const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('createServer', () => {
  it('reports the package.json version (M8)', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(client.getServerVersion()).toEqual({ name: 'allmymcp', version: pkg.version });
  });

  it('without accounts lists exactly the 4 management tools', async () => {
    expect(await names()).toEqual(MGMT);
    expect((await call('allmymcp_list_accounts')).text).toBe('Nenhuma conta conectada.');
  });

  it('connect exposes fake_get_me and emits list_changed', async () => {
    const r = await connect('pessoal');
    expect(r).toEqual({ isError: false, text: 'Conta "pessoal" conectada.' });
    await waitFor(() => changed > 0);
    expect(changed).toBeGreaterThan(0);
    expect(await names()).toEqual([...MGMT, 'fake_create_issue', 'fake_get_me']);
    const me = await call('fake_get_me');
    expect(me.text).toContain('get_me by tok-pessoal');
    expect(me.text).toContain('(conta usada: pessoal)');
  });

  it('set_default changes the (conta usada) footer', async () => {
    await connect('pessoal');
    await connect('trabalho');
    expect((await call('fake_get_me')).text).toContain('(conta usada: pessoal)');
    const r = await call('allmymcp_set_default', { service: 'fake', alias: 'trabalho' });
    expect(r.isError).toBe(false);
    const me = await call('fake_get_me');
    expect(me.text).toContain('by tok-trabalho');
    expect(me.text).toContain('(conta usada: trabalho)');
  });

  it('set_default with unknown alias returns the ConfigError message', async () => {
    const r = await call('allmymcp_set_default', { service: 'fake', alias: 'nada' });
    expect(r).toEqual({ isError: true, text: 'Conta "nada" não encontrada em fake.' });
  });

  it('remove of the last account returns to the 4 tools and deletes the secret', async () => {
    await connect('pessoal');
    expect(await store.get(secretKey('fake', 'pessoal'))).not.toBeNull();
    const r = await call('allmymcp_remove', { service: 'fake', alias: 'pessoal' });
    expect(r.isError).toBe(false);
    expect(await store.get(secretKey('fake', 'pessoal'))).toBeNull();
    expect(await names()).toEqual(MGMT);
  });

  it('list_accounts formats one line per account', async () => {
    await connect('pessoal');
    await connect('leitura', { read_only: true });
    expect((await call('allmymcp_list_accounts')).text).toBe(
      'fake · pessoal (padrão) · escrita · ok · @pessoal\nfake · leitura · só leitura · ok · @leitura',
    );
  });

  it('connect with an unknown service is an error', async () => {
    const r = await call('allmymcp_connect', { service: 'nope', alias: 'x' });
    expect(r).toEqual({ isError: true, text: 'Serviço desconhecido: nope. Disponíveis: fake.' });
  });

  it('rejects an invalid alias before starting the provider flow', async () => {
    const r = await connect('Inválido!');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Apelido inválido');
    expect(await store.get(secretKey('fake', 'Inválido!'))).toBeNull();
  });

  it('rejects a duplicate alias and leaves the existing secret untouched', async () => {
    await connect('pessoal');
    const r = await connect('pessoal');
    expect(r).toEqual({ isError: true, text: 'Já existe uma conta "pessoal" em fake.' });
    expect((await store.get(secretKey('fake', 'pessoal')))?.accessToken).toBe('tok-pessoal');
  });

  it('reconnects a needs_reconnect account and the next call uses the new token', async () => {
    await shutdown();
    await boot(fakeProvider({ refresh: async () => { throw new CredentialsRejectedError('refresh falhou'); } }));
    await connect('pessoal');
    expect((await call('fake_get_me')).text).toContain('by tok-pessoal');
    await store.set(secretKey('fake', 'pessoal'), { kind: 'app', accessToken: 'tok-pessoal', expiresAt: Date.now() + 1000 });
    const failed = await call('fake_get_me');
    expect(failed).toEqual({ isError: true, text: 'refresh falhou' });
    expect((await call('allmymcp_list_accounts')).text).toContain('needs_reconnect');
    const r = await connect('pessoal', { read_only: true });
    expect(r.isError).toBe(false);
    expect((await call('allmymcp_list_accounts')).text).toBe('fake · pessoal (padrão) · escrita · ok · @pessoal');
    expect((await call('fake_get_me')).text).toContain('by tok2-pessoal');
  });

  it('treats an existing pending alias as a reconnect and keeps its stored readOnly', async () => {
    await shutdown();
    const seen: { readOnly: boolean; reconnect: boolean }[] = [];
    const base = fakeProvider();
    await boot({
      ...base,
      async connect(alias, readOnly, ctx) {
        seen.push({ readOnly, reconnect: ctx.reconnect });
        if (!ctx.reconnect) {
          await ctx.update((c) => addAccount(c, { service: 'fake', alias, readOnly, status: 'pending' }));
          return { message: 'pendente' };
        }
        return base.connect(alias, readOnly, ctx);
      },
    });
    expect((await connect('lenta', { read_only: true })).isError).toBe(false);
    const r = await connect('lenta', { read_only: false });
    expect(r.isError).toBe(false);
    expect(seen).toEqual([{ readOnly: true, reconnect: false }, { readOnly: true, reconnect: true }]);
  });

  it('deduplicates concurrent refreshes of the same account', async () => {
    let calls = 0;
    await shutdown();
    await boot(fakeProvider({
      refresh: async (s) => {
        calls++;
        await new Promise((r) => setTimeout(r, 100));
        return { ...s, accessToken: 'tok-new', expiresAt: Date.now() + 3_600_000 };
      },
    }));
    await connect('pessoal');
    await store.set(secretKey('fake', 'pessoal'), { kind: 'app', accessToken: 'tok-old', expiresAt: Date.now() + 1000 });
    const [a, b] = await Promise.all([call('fake_get_me'), call('fake_get_me')]);
    expect(calls).toBe(1);
    expect(a.text).toContain('by tok-new');
    expect(b.text).toContain('by tok-new');
    expect((await call('allmymcp_list_accounts')).text).toContain('· ok ·');
  });

  it('exposes write tools when the default is read-only but another account is writable', async () => {
    await connect('leitura', { read_only: true });
    expect(await names()).toEqual([...MGMT, 'fake_get_me']);
    await connect('escrita');
    expect(await names()).toEqual([...MGMT, 'fake_create_issue', 'fake_get_me']);
  });

  it('deletes the tools cache when the last account is removed', async () => {
    await connect('pessoal');
    const file = join(cacheDir(), 'fake-tools.json');
    expect(existsSync(file)).toBe(true);
    await call('allmymcp_remove', { service: 'fake', alias: 'pessoal' });
    expect(existsSync(file)).toBe(false);
  });
});

describe('tools cache key (M1)', () => {
  const seedCache = async (version: string) => {
    await names(); // the initial load deletes the cache while there are no accounts
    await mkdir(cacheDir(), { recursive: true });
    const stale = { name: 'stale_tool', inputSchema: { type: 'object', properties: {} } };
    await writeFile(join(cacheDir(), 'fake-tools.json'), JSON.stringify({ version, builtFromReadOnly: false, tools: [stale] }));
  };
  const addOnDisk = async () => {
    await store.set(secretKey('fake', 'ext'), { kind: 'pat', accessToken: 'tok-ext' });
    await saveConfig(addAccount(await loadConfig(), { service: 'fake', alias: 'ext', readOnly: false, login: 'ext' }));
  };

  it('a cache built for another provider cacheKey is rebuilt', async () => {
    await shutdown();
    await boot(fakeProvider({ cacheKey: () => '2.3.0|repos' }));
    await seedCache('2.2.0|repos');
    await addOnDisk();
    expect(await names()).toEqual([...MGMT, 'fake_create_issue', 'fake_get_me']);
  });

  it('a cache with the same cacheKey is reused', async () => {
    await shutdown();
    await boot(fakeProvider({ cacheKey: () => '2.3.0|repos' }));
    await seedCache('2.3.0|repos');
    await addOnDisk();
    expect(await names()).toEqual([...MGMT, 'fake_stale_tool']);
  });
});

describe('secret store resolved per operation (I5)', () => {
  it('a server started without keychain or file secrets reads secrets.json after doctor --allow-file-secrets', async () => {
    await shutdown();
    const noKeychain: KeychainLike = { available: async () => false, get: async () => null, set: async () => {}, delete: async () => {} };
    store = dynamicSecretStore({ allowFileSecrets: async () => (await loadConfig()).allowFileSecrets, keychain: noKeychain });
    await boot(fakeProvider());
    expect(await names()).toEqual(MGMT);
    // doctor --allow-file-secrets + add --pat, in another process
    const cfg = { ...(await loadConfig()), allowFileSecrets: true };
    await (await createSecretStore({ allowFileSecrets: true, keychain: noKeychain })).set(secretKey('fake', 'ext'), { kind: 'pat', accessToken: 'tok-file' });
    await saveConfig(addAccount(cfg, { service: 'fake', alias: 'ext', readOnly: false, login: 'ext' }));
    expect((await call('fake_get_me')).text).toContain('by tok-file');
    // and it can now write (e.g. a refreshed token)
    await store.set(secretKey('fake', 'ext'), { kind: 'pat', accessToken: 'tok-file2' });
    expect((await call('fake_get_me')).text).toContain('by tok-file2');
  });
});

describe('connect failures (I6)', () => {
  it('list_accounts shows a background connect failure until the next connect', async () => {
    await shutdown();
    const base = fakeProvider();
    let fail = true;
    await boot({
      ...base,
      async connect(alias, readOnly, ctx) {
        if (!fail) return base.connect(alias, readOnly, ctx);
        await ctx.update((c) => addAccount(c, { service: 'fake', alias, readOnly, status: 'pending' }));
        setTimeout(() => {
          ctx.reportFailure?.('O código expirou. Peça uma nova conexão com allmymcp_connect.');
          void ctx.update((c) => removeAccount(c, 'fake', alias));
        }, 10);
        return { message: 'abra a URL' };
      },
    });
    await connect('pessoal');
    await waitFor(() => changed > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect((await call('allmymcp_list_accounts')).text).toBe(
      'Nenhuma conta conectada.\nfake · pessoal · falhou: O código expirou. Peça uma nova conexão com allmymcp_connect.',
    );
    fail = false;
    await connect('pessoal');
    expect((await call('allmymcp_list_accounts')).text).toBe('fake · pessoal (padrão) · escrita · ok · @pessoal');
  });
});

describe('auth failures and token rotation', () => {
  const statusLine = async () => (await call('allmymcp_list_accounts')).text;

  it('a 401 with a token the provider still accepts does not flag the account', async () => {
    await shutdown();
    let verified = 0;
    await boot(fakeProvider({ failAuthPrefix: 'tok-', verify: async () => { verified++; return true; } }));
    await connect('pessoal');
    const r = await call('fake_get_me');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('401 Bad credentials');
    expect(verified).toBe(1);
    expect(await statusLine()).toContain('· ok ·');
  });

  it('a 401 confirmed by verify flags needs_reconnect', async () => {
    await shutdown();
    await boot(fakeProvider({ failAuthPrefix: 'tok-', verify: async () => false }));
    await connect('pessoal');
    expect((await call('fake_get_me')).text).toBe('A conta "pessoal" precisa ser reconectada: use allmymcp_connect.');
    expect(await statusLine()).toContain('needs_reconnect');
  });

  it('a 401 when verify cannot reach the service returns an error and does not flag', async () => {
    await shutdown();
    await boot(fakeProvider({ failAuthPrefix: 'tok-', verify: async () => { throw new Error('sem rede'); } }));
    await connect('pessoal');
    const r = await call('fake_get_me');
    expect(r).toEqual({ isError: true, text: 'Não foi possível confirmar as credenciais da conta "pessoal": sem rede' });
    expect(await statusLine()).toContain('· ok ·');
  });

  it('a 401 after the secret changed restarts the child and retries once with the new secret', async () => {
    await shutdown();
    const key = secretKey('fake', 'pessoal');
    let verified = 0;
    let rotateOnGet = -1;
    let gets = 0;
    const realGet = store.get.bind(store);
    // reads of the key: 1 refreshIfNeeded, 2 child spawn, 3 checkAuth -> another process stores a good token just before it
    const patched: SecretStore = { ...store, get: async (k) => {
      if (k === key && ++gets === rotateOnGet) await store.set(key, { kind: 'pat', accessToken: 'tok-good' });
      return realGet(k);
    } };
    srv = createServer({ providers: [fakeProvider({ failAuthPrefix: 'bad-', verify: async () => { verified++; return false; } })], store: patched });
    client = new Client({ name: 'test', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await srv.server.connect(a);
    await client.connect(b);
    await store.set(key, { kind: 'pat', accessToken: 'bad-1' });
    await saveConfig(addAccount(await loadConfig(), { service: 'fake', alias: 'pessoal', readOnly: false, login: 'pessoal' }));
    await names(); // builds the catalog (spawns and caches); restart so the call below spawns again
    await srv.close();
    gets = 0;
    rotateOnGet = 3;
    const r = await call('fake_get_me');
    expect(r.text).toContain('get_me by tok-good');
    expect(verified).toBe(0);
    expect(gets).toBeGreaterThanOrEqual(4);
    expect(await statusLine()).toContain('· ok ·');
  });

  it('a secret rotated by another process restarts the child on the next call', async () => {
    await connect('pessoal');
    expect((await call('fake_get_me')).text).toContain('by tok-pessoal');
    await store.set(secretKey('fake', 'pessoal'), { kind: 'pat', accessToken: 'tok-rotated' });
    expect((await call('fake_get_me')).text).toContain('by tok-rotated');
  });

  it('a network error during refresh returns an error and does not flag', async () => {
    await shutdown();
    await boot(fakeProvider({ refresh: async () => { throw new Error('ETIMEDOUT'); } }));
    await connect('pessoal');
    await store.set(secretKey('fake', 'pessoal'), { kind: 'app', accessToken: 'tok-pessoal', expiresAt: Date.now() + 1000 });
    expect(await call('fake_get_me')).toEqual({ isError: true, text: 'ETIMEDOUT' });
    expect(await statusLine()).toContain('· ok ·');
  });

  it('bad_refresh_token after another process already rotated uses the new secret', async () => {
    await shutdown();
    const key = secretKey('fake', 'pessoal');
    await boot(fakeProvider({
      refresh: async () => {
        // a outra instância renovou primeiro: o refresh token que temos já foi rotacionado
        await store.set(key, { kind: 'app', accessToken: 'tok-other', expiresAt: Date.now() + 3_600_000 });
        throw new CredentialsRejectedError('bad_refresh_token');
      },
    }));
    await connect('pessoal');
    await store.set(key, { kind: 'app', accessToken: 'tok-pessoal', expiresAt: Date.now() + 1000 });
    expect((await call('fake_get_me')).text).toContain('by tok-other');
    expect(await statusLine()).toContain('· ok ·');
  });
});

describe('external config changes (CLI)', () => {
  it('picks up config.json edits written to disk and does not overwrite them on update', async () => {
    await connect('pessoal');
    await connect('trabalho');
    // simulates the CLI writing straight to config.json
    const disk = await loadConfig();
    await saveConfig(addAccount(disk, { service: 'fake', alias: 'extra', readOnly: false, login: 'extra' }));
    const listed = (await call('allmymcp_list_accounts')).text;
    expect(listed).toContain('extra');
    // another external write, not yet seen by the server, followed by a server-side update
    await saveConfig(addAccount(await loadConfig(), { service: 'fake', alias: 'outra', readOnly: true, login: 'outra' }));
    expect((await call('allmymcp_set_default', { service: 'fake', alias: 'trabalho' })).isError).toBe(false);
    const after = await loadConfig();
    expect(after.accounts.map((a) => a.alias).sort()).toEqual(['extra', 'outra', 'pessoal', 'trabalho']);
    expect(after.defaults.fake).toBe('trabalho');
  });

  it('a default changed on disk is used by the next call without account', async () => {
    await connect('pessoal');
    await connect('trabalho');
    expect((await call('fake_get_me')).text).toContain('(conta usada: pessoal)');
    await saveConfig(setDefault(await loadConfig(), 'fake', 'trabalho'));
    const me = await call('fake_get_me');
    expect(me.text).toContain('by tok-trabalho');
    expect(me.text).toContain('(conta usada: trabalho)');
  });

  it('an account removed on disk is refused on the next call', async () => {
    await connect('pessoal');
    await connect('trabalho');
    await saveConfig(removeAccount(await loadConfig(), 'fake', 'trabalho'));
    const r = await call('fake_get_me', { account: 'trabalho' });
    expect(r).toEqual({ isError: true, text: 'Conta "trabalho" não existe em fake. Contas: pessoal.' });
  });

  it('the first account added on disk emits list_changed without any request', async () => {
    expect(await names()).toEqual(MGMT);
    changed = 0;
    await store.set(secretKey('fake', 'ext'), { kind: 'pat', accessToken: 'tok-ext' });
    await saveConfig(addAccount(await loadConfig(), { service: 'fake', alias: 'ext', readOnly: false, login: 'ext' }));
    await waitFor(() => changed > 0);
    expect(changed).toBeGreaterThan(0);
  });

  it('tools/list reflects an account added externally', async () => {
    expect(await names()).toEqual(MGMT);
    await store.set(secretKey('fake', 'ext'), { kind: 'pat', accessToken: 'tok-ext' });
    await saveConfig(addAccount(await loadConfig(), { service: 'fake', alias: 'ext', readOnly: false, login: 'ext' }));
    expect(await names()).toEqual([...MGMT, 'fake_create_issue', 'fake_get_me']);
    await waitFor(() => changed > 0);
    expect(changed).toBeGreaterThan(0);
  });
});
