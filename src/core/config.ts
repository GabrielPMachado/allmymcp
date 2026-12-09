import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir } from './paths.js';

export type AccountStatus = 'ok' | 'pending' | 'needs_reconnect';

export interface Account {
  service: string;
  alias: string;
  readOnly: boolean;
  host: string;
  status: AccountStatus;
  login?: string;
}

export interface Config {
  version: 1;
  allowFileSecrets: boolean;
  defaults: Record<string, string>;
  accounts: Account[];
  services: Record<string, { toolsets?: string[] }>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

const emptyConfig = (): Config => ({
  version: 1,
  allowFileSecrets: false,
  defaults: {},
  accounts: [],
  services: {},
});

function configPath(): string {
  return join(configDir(), 'config.json');
}

export async function loadConfig(): Promise<Config> {
  let raw: string;
  try {
    raw = await readFile(configPath(), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyConfig();
    throw e;
  }
  let parsed: Partial<Config>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`Arquivo de configuração inválido: ${configPath()}`);
  }
  return { ...emptyConfig(), ...parsed, version: 1 };
}

export async function saveConfig(c: Config): Promise<void> {
  const dir = configDir();
  await mkdir(dir, { recursive: true, mode: 0o700 }); // secrets.json pode morar aqui
  const target = configPath();
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(c, null, 2) + '\n', 'utf8');
  await rename(tmp, target);
}

type AddInput = Omit<Account, 'status' | 'host'> & { host?: string; status?: AccountStatus };

export function validateAlias(alias: string): void {
  if (!ALIAS_RE.test(alias)) {
    throw new ConfigError(
      `Apelido inválido "${alias}": use de 1 a 32 caracteres (letras minúsculas, números e hífen), começando por letra ou número.`,
    );
  }
}

export function addAccount(c: Config, a: AddInput): Config {
  validateAlias(a.alias);
  if (c.accounts.some((x) => x.service === a.service && x.alias === a.alias)) {
    throw new ConfigError(`Já existe uma conta "${a.alias}" em ${a.service}.`);
  }
  const account: Account = {
    ...a,
    host: a.host ?? 'github.com',
    status: a.status ?? 'ok',
  };
  const defaults = { ...c.defaults };
  if (!(a.service in defaults)) defaults[a.service] = a.alias;
  return { ...c, defaults, accounts: [...c.accounts, account] };
}

export function removeAccount(c: Config, service: string, alias: string): Config {
  if (!c.accounts.some((x) => x.service === service && x.alias === alias)) {
    throw new ConfigError(`Conta "${alias}" não encontrada em ${service}.`);
  }
  const accounts = c.accounts.filter((x) => !(x.service === service && x.alias === alias));
  const defaults = { ...c.defaults };
  if (defaults[service] === alias) {
    const next = accounts
      .filter((x) => x.service === service)
      .map((x) => x.alias)
      .sort()[0];
    if (next) defaults[service] = next;
    else delete defaults[service];
  }
  return { ...c, defaults, accounts };
}

export function setDefault(c: Config, service: string, alias: string): Config {
  if (!c.accounts.some((x) => x.service === service && x.alias === alias)) {
    throw new ConfigError(`Conta "${alias}" não encontrada em ${service}.`);
  }
  return { ...c, defaults: { ...c.defaults, [service]: alias } };
}

export function getAccounts(c: Config, service: string): Account[] {
  return c.accounts.filter((x) => x.service === service);
}

export function setStatus(c: Config, service: string, alias: string, s: AccountStatus): Config {
  if (!c.accounts.some((x) => x.service === service && x.alias === alias)) {
    throw new ConfigError(`Conta "${alias}" não encontrada em ${service}.`);
  }
  return {
    ...c,
    accounts: c.accounts.map((x) => (x.service === service && x.alias === alias ? { ...x, status: s } : x)),
  };
}

export function setLogin(c: Config, service: string, alias: string, login: string): Config {
  if (!c.accounts.some((x) => x.service === service && x.alias === alias)) {
    throw new ConfigError(`Conta "${alias}" não encontrada em ${service}.`);
  }
  return {
    ...c,
    accounts: c.accounts.map((x) => (x.service === service && x.alias === alias ? { ...x, login } : x)),
  };
}
