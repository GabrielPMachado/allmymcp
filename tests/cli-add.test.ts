import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSecret, finishAddGithub, planAddGithub } from '../src/cli/add.js';
import { loadConfig, saveConfig, addAccount, setStatus } from '../src/core/config.js';
import { createSecretStore, defaultKeychain, secretKey, type SecretStore } from '../src/core/secrets.js';

let home: string;
let store: SecretStore;
const pat = (t: string) => ({ kind: 'pat' as const, accessToken: t });
const user = (login: string): typeof fetch =>
  (async () => new Response(JSON.stringify({ login }), { status: 200 })) as unknown as typeof fetch;
const bad: typeof fetch = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
const key = secretKey('github', 'a');

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'allmymcp-add-'));
  process.env.ALLMYMCP_HOME = home;
  process.env.ALLMYMCP_TEST_KEYCHAIN = 'memory';
  store = await createSecretStore({ allowFileSecrets: false, keychain: defaultKeychain() });
  await store.delete(key);
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  delete process.env.ALLMYMCP_HOME;
});

describe('finishAddGithub', () => {
  it('adds a new account with login and stores the secret', async () => {
    const r = await finishAddGithub({ alias: 'a', readOnly: true, secret: pat('t1'), store, fetch: user('octo') });
    expect(r).toEqual({ login: 'octo', readOnly: true });
    const cfg = await loadConfig();
    expect(cfg.accounts).toMatchObject([{ alias: 'a', readOnly: true, status: 'ok', login: 'octo' }]);
    expect(await store.get(key)).toEqual(pat('t1'));
  });

  it('failed fetchLogin leaves store empty and config unchanged', async () => {
    await expect(finishAddGithub({ alias: 'a', secret: pat('t1'), store, fetch: bad })).rejects.toThrow(/recusou o token/);
    expect(await store.get(key)).toBeNull();
    expect((await loadConfig()).accounts).toEqual([]);
  });

  it('refuses an existing ok alias without touching the store', async () => {
    await saveConfig(addAccount(await loadConfig(), { service: 'github', alias: 'a', readOnly: false, login: 'octo' }));
    await expect(finishAddGithub({ alias: 'a', secret: pat('t2'), store, fetch: user('octo') })).rejects.toThrow(/Já existe/);
    expect(await store.get(key)).toBeNull();
  });

  it('reconnect on needs_reconnect ends ok and keeps readOnly', async () => {
    let c = addAccount(await loadConfig(), { service: 'github', alias: 'a', readOnly: true, login: 'octo' });
    c = setStatus(c, 'github', 'a', 'needs_reconnect');
    await saveConfig(c);
    const r = await finishAddGithub({ alias: 'a', readOnly: false, secret: pat('t3'), store, fetch: user('octo') });
    expect(r.readOnly).toBe(true);
    const acc = (await loadConfig()).accounts[0]!;
    expect(acc).toMatchObject({ status: 'ok', readOnly: true, login: 'octo' });
    expect(await store.get(key)).toEqual(pat('t3'));
  });

  it('refuses a reconnect whose login differs, storing nothing', async () => {
    let c = addAccount(await loadConfig(), { service: 'github', alias: 'a', readOnly: false, login: 'octo' });
    c = setStatus(c, 'github', 'a', 'needs_reconnect');
    await saveConfig(c);
    await expect(finishAddGithub({ alias: 'a', secret: pat('t4'), store, fetch: user('outro') })).rejects.toThrow(/é de @octo/);
    expect(await store.get(key)).toBeNull();
    expect((await loadConfig()).accounts[0]!.status).toBe('needs_reconnect');
  });

  it('rolls the secret back when saving the config fails', async () => {
    await saveConfig(await loadConfig());
    // saveConfig writes to config.json.<pid>.tmp: a directory there makes the write fail after the secret was stored
    await mkdir(join(home, `config.json.${process.pid}.tmp`));
    await expect(finishAddGithub({ alias: 'a', secret: pat('t5'), store, fetch: user('octo') })).rejects.toThrow();
    expect(await store.get(key)).toBeNull();
  });
});

describe('planAddGithub --read-only on reconnect (M3)', () => {
  const seedAccount = async (readOnly: boolean) =>
    saveConfig(setStatus(addAccount(await loadConfig(), { service: 'github', alias: 'a', readOnly, login: 'octo' }), 'github', 'a', 'needs_reconnect'));

  it('warns when --read-only asks for a different mode than the stored one', async () => {
    await seedAccount(false);
    expect(await planAddGithub('a', true)).toMatchObject({
      readOnly: false,
      notice: 'Modo da conta mantido (escrita). Para mudar, remova e adicione de novo.',
    });
  });

  it('no notice when the mode matches or for a new account', async () => {
    await seedAccount(true);
    expect((await planAddGithub('a', true)).notice).toBeUndefined();
    expect((await planAddGithub('a', false)).notice).toBeUndefined();
    expect((await planAddGithub('novo', true)).notice).toBeUndefined();
  });
});

describe('checkSecret (doctor)', () => {
  const never = (async () => { throw new Error('fetch must not be called'); }) as unknown as typeof fetch;
  const now = 1_000_000;
  const app = { kind: 'app' as const, accessToken: 'x', refreshToken: 'r', expiresAt: now - 1, refreshExpiresAt: now + 1000 };

  it('expired access token with a valid refresh token is ok and does not call fetch', async () => {
    const r = await checkSecret(app, 'github/a', 'a', never, now);
    expect(r).toEqual({ ok: true, text: 'github/a: token expirado; será renovado automaticamente no próximo uso' });
  });
  it('expired refresh token is a failure', async () => {
    const r = await checkSecret({ ...app, refreshExpiresAt: now - 1 }, 'github/a', 'a', never, now);
    expect(r).toEqual({ ok: false, text: 'github/a: autorização expirada; reconecte com npx -y allmymcp add github a' });
  });
  it('valid token goes through fetchLogin', async () => {
    const r = await checkSecret({ ...app, expiresAt: now + 5000 }, 'github/a', 'a', user('octo'), now);
    expect(r).toEqual({ ok: true, text: 'github/a: autenticada como @octo' });
  });
});
