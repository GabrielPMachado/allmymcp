import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir } from './paths.js';

export interface StoredSecret {
  kind: 'app' | 'pat';
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number; // epoch ms
  refreshExpiresAt?: number;
  clientId?: string;
}

export interface SecretStore {
  get(key: string): Promise<StoredSecret | null>;
  set(key: string, v: StoredSecret): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface KeychainLike {
  available(): Promise<boolean>;
  get(k: string): Promise<string | null>;
  set(k: string, v: string): Promise<void>;
  delete(k: string): Promise<void>;
}

export class NoSecretStoreError extends Error {
  constructor() {
    super(
      'Nenhum cofre de segredos do sistema está disponível. Para guardar os tokens em um arquivo com permissão 0600, execute: npx -y allmymcp doctor --allow-file-secrets',
    );
    this.name = 'NoSecretStoreError';
  }
}

const SERVICE = 'allmymcp';

export function secretKey(service: string, alias: string): string {
  return `${service}/${alias}`;
}

const memoryData = new Map<string, string>();

function memoryKeychain(): KeychainLike {
  return {
    available: async () => true,
    get: async (k) => memoryData.get(k) ?? null,
    set: async (k, v) => { memoryData.set(k, v); },
    delete: async (k) => { memoryData.delete(k); },
  };
}

type KeyringModule = typeof import('@napi-rs/keyring');

// The native module is loaded lazily so a missing/incompatible binding makes the
// keychain "unavailable" instead of crashing at import time.
export function osKeychain(
  load: () => Promise<KeyringModule> = () => import('@napi-rs/keyring'),
): KeychainLike {
  const entry = async (k: string) => new (await load()).Entry(SERVICE, k);
  return {
    async available() {
      try {
        const probe = await entry(`__probe__/${process.pid}`);
        probe.setPassword('probe');
        const ok = probe.getPassword() === 'probe';
        probe.deletePassword();
        return ok;
      } catch {
        return false;
      }
    },
    async get(k) {
      return (await entry(k)).getPassword();
    },
    async set(k, v) {
      (await entry(k)).setPassword(v);
    },
    async delete(k) {
      try {
        (await entry(k)).deletePassword();
      } catch {
        // already absent or keychain unavailable
      }
    },
  };
}

export function defaultKeychain(): KeychainLike {
  return process.env.ALLMYMCP_TEST_KEYCHAIN === 'memory' ? memoryKeychain() : osKeychain();
}

function keychainStore(kc: KeychainLike): SecretStore {
  return {
    async get(key) {
      const raw = await kc.get(key);
      return raw === null ? null : (JSON.parse(raw) as StoredSecret);
    },
    async set(key, v) {
      await kc.set(key, JSON.stringify(v));
    },
    async delete(key) {
      await kc.delete(key);
    },
  };
}

function fileStore(): SecretStore {
  const path = () => join(configDir(), 'secrets.json');
  const read = async (): Promise<Record<string, StoredSecret>> => {
    try {
      return JSON.parse(await readFile(path(), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
  };
  const write = async (data: Record<string, StoredSecret>): Promise<void> => {
    await mkdir(configDir(), { recursive: true, mode: 0o700 });
    const tmp = `${path()}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, path());
  };
  return {
    async get(key) {
      return (await read())[key] ?? null;
    },
    async set(key, v) {
      const data = await read();
      data[key] = v;
      await write(data);
    },
    async delete(key) {
      const data = await read();
      if (!(key in data)) return;
      delete data[key];
      await write(data);
    },
  };
}

// Sem cofre e sem permissão para arquivo: não grava, mas lê um secrets.json que já exista.
const refusingStore: SecretStore = {
  get: (key) => fileStore().get(key),
  set: async () => { throw new NoSecretStoreError(); },
  delete: async () => {},
};

export async function createSecretStore(opts: {
  allowFileSecrets: boolean;
  keychain?: KeychainLike;
}): Promise<SecretStore> {
  const kc = opts.keychain ?? defaultKeychain();
  if (await kc.available()) return keychainStore(kc);
  return opts.allowFileSecrets ? fileStore() : refusingStore;
}

/**
 * Cofre que decide a cada operação (para o `serve`, que vive mais que um `doctor --allow-file-secrets`):
 * relê allowFileSecrets e testa o cofre do sistema enquanto ele não tiver respondido que está disponível.
 */
export function dynamicSecretStore(opts: {
  allowFileSecrets: () => Promise<boolean>;
  keychain?: KeychainLike;
}): SecretStore {
  const kc = opts.keychain ?? defaultKeychain();
  let keychainOk = false;
  const current = async (): Promise<SecretStore> => {
    if (keychainOk || (keychainOk = await kc.available())) return keychainStore(kc);
    return (await opts.allowFileSecrets()) ? fileStore() : refusingStore;
  };
  return {
    get: async (key) => (await current()).get(key),
    set: async (key, v) => (await current()).set(key, v),
    delete: async (key) => (await current()).delete(key),
  };
}
