import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSecretStore, dynamicSecretStore, secretKey, defaultKeychain, osKeychain, NoSecretStoreError,
  type KeychainLike, type StoredSecret,
} from '../src/core/secrets.js';

function fakeKeychain(available: boolean): KeychainLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    available: async () => available,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => { data.set(k, v); },
    delete: async (k) => { data.delete(k); },
  };
}

const secret: StoredSecret = { kind: 'app', accessToken: 'tok', refreshToken: 'ref', expiresAt: 123, clientId: 'cid' };

describe('secrets', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'allmymcp-')); process.env.ALLMYMCP_HOME = dir; });
  afterEach(async () => {
    delete process.env.ALLMYMCP_HOME;
    delete process.env.ALLMYMCP_TEST_KEYCHAIN;
    await rm(dir, { recursive: true, force: true });
  });

  it('secretKey joins service and alias', () => {
    expect(secretKey('github', 'pessoal')).toBe('github/pessoal');
  });

  it('keychain: set/get roundtrip and delete', async () => {
    const store = await createSecretStore({ allowFileSecrets: false, keychain: fakeKeychain(true) });
    await store.set('github/a', secret);
    expect(await store.get('github/a')).toEqual(secret);
    await store.delete('github/a');
    expect(await store.get('github/a')).toBeNull();
  });

  it('rejects set with NoSecretStoreError when no keychain and file secrets disallowed', async () => {
    const store = await createSecretStore({ allowFileSecrets: false, keychain: fakeKeychain(false) });
    await expect(store.set('github/a', secret)).rejects.toThrow(NoSecretStoreError);
    await expect(store.set('github/a', secret)).rejects.toThrow(/allmymcp doctor --allow-file-secrets/);
  });

  it('file fallback writes secrets.json with mode 0600', async () => {
    const store = await createSecretStore({ allowFileSecrets: true, keychain: fakeKeychain(false) });
    await store.set('github/a', secret);
    expect(await store.get('github/a')).toEqual(secret);
    const file = join(dir, 'secrets.json');
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ 'github/a': secret });
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    await store.delete('github/a');
    expect(await store.get('github/a')).toBeNull();
  });

  it('defaultKeychain returns an in-memory keychain when ALLMYMCP_TEST_KEYCHAIN=memory', async () => {
    process.env.ALLMYMCP_TEST_KEYCHAIN = 'memory';
    const kc = defaultKeychain();
    expect(await kc.available()).toBe(true);
    expect(await kc.get('x')).toBeNull();
    await kc.set('x', 'v');
    expect(await kc.get('x')).toBe('v');
    await kc.delete('x');
    expect(await kc.get('x')).toBeNull();
  });

  it('two defaultKeychain() instances share data under memory mode', async () => {
    process.env.ALLMYMCP_TEST_KEYCHAIN = 'memory';
    await defaultKeychain().set('shared', 'v');
    expect(await defaultKeychain().get('shared')).toBe('v');
    const s1 = await createSecretStore({ allowFileSecrets: false });
    const s2 = await createSecretStore({ allowFileSecrets: false });
    await s1.set('github/x', secret);
    expect(await s2.get('github/x')).toEqual(secret);
    await defaultKeychain().delete('shared');
    await s1.delete('github/x');
  });

  it('falls back to file when the native keyring binding fails to load', async () => {
    const broken = osKeychain(async () => { throw new Error('binding missing'); });
    expect(await broken.available()).toBe(false);
    const store = await createSecretStore({ allowFileSecrets: true, keychain: broken });
    await store.set('github/a', secret);
    expect(await store.get('github/a')).toEqual(secret);
    expect(JSON.parse(await readFile(join(dir, 'secrets.json'), 'utf8'))).toEqual({ 'github/a': secret });
    const refusing = await createSecretStore({ allowFileSecrets: false, keychain: broken });
    await expect(refusing.set('github/a', secret)).rejects.toThrow(NoSecretStoreError);
  });

  it.skipIf(process.platform === 'win32')('the file store creates the config dir with mode 0700', async () => {
    process.env.ALLMYMCP_HOME = join(dir, 'nested', 'allmymcp');
    await (await createSecretStore({ allowFileSecrets: true, keychain: fakeKeychain(false) })).set('github/a', secret);
    expect((await stat(process.env.ALLMYMCP_HOME)).mode & 0o777).toBe(0o700);
  });

  it('the refusing store still reads an existing secrets.json', async () => {
    await (await createSecretStore({ allowFileSecrets: true, keychain: fakeKeychain(false) })).set('github/a', secret);
    const refusing = await createSecretStore({ allowFileSecrets: false, keychain: fakeKeychain(false) });
    expect(await refusing.get('github/a')).toEqual(secret);
    expect(await refusing.get('github/b')).toBeNull();
    await expect(refusing.set('github/b', secret)).rejects.toThrow(NoSecretStoreError);
  });

  it('dynamicSecretStore re-reads allowFileSecrets on every operation', async () => {
    let allow = false;
    const store = dynamicSecretStore({ allowFileSecrets: async () => allow, keychain: fakeKeychain(false) });
    await expect(store.set('github/a', secret)).rejects.toThrow(NoSecretStoreError);
    allow = true;
    await store.set('github/a', secret);
    expect(await store.get('github/a')).toEqual(secret);
  });

  it('dynamicSecretStore uses the keychain once it becomes available', async () => {
    const kc = fakeKeychain(false);
    let up = false;
    kc.available = async () => up;
    const store = dynamicSecretStore({ allowFileSecrets: async () => false, keychain: kc });
    await expect(store.set('github/a', secret)).rejects.toThrow(NoSecretStoreError);
    up = true;
    await store.set('github/a', secret);
    expect(kc.data.get('github/a')).toBe(JSON.stringify(secret));
  });
});
