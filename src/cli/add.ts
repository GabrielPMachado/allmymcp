import {
  addAccount,
  ConfigError,
  loadConfig,
  saveConfig,
  setLogin,
  setStatus,
  validateAlias,
  type Account,
} from '../core/config.js';
import { secretKey, type SecretStore, type StoredSecret } from '../core/secrets.js';
import { fetchLogin } from '../providers/github/auth.js';

export interface AddPlan {
  existing?: Account;
  readOnly: boolean;
  /** Aviso para o stderr quando --read-only difere do modo guardado numa reconexão. */
  notice?: string;
}

/** Valida o apelido e decide entre conta nova e reconexão (needs_reconnect/pending). */
export async function planAddGithub(alias: string, readOnlyOpt: boolean): Promise<AddPlan> {
  validateAlias(alias);
  const cfg = await loadConfig();
  const existing = cfg.accounts.find((a) => a.service === 'github' && a.alias === alias);
  if (existing && existing.status !== 'needs_reconnect' && existing.status !== 'pending') {
    throw new ConfigError(`Já existe uma conta "${alias}" em github.`);
  }
  if (!existing) return { readOnly: readOnlyOpt };
  // só a flag explícita conta: sem --read-only, a reconexão apenas mantém o modo
  const notice = readOnlyOpt && !existing.readOnly
    ? 'Modo da conta mantido (escrita). Para mudar, remova e adicione de novo.'
    : undefined;
  return { existing, readOnly: existing.readOnly, ...(notice ? { notice } : {}) };
}

/** Do token em diante: valida com fetchLogin, guarda o segredo e grava a conta. Retorna o login. */
export async function finishAddGithub(opts: {
  alias: string;
  readOnly?: boolean;
  secret: StoredSecret;
  store: SecretStore;
  fetch?: typeof fetch;
}): Promise<{ login: string; readOnly: boolean }> {
  const { alias, secret, store } = opts;
  const { existing, readOnly } = await planAddGithub(alias, opts.readOnly === true);
  const login = await fetchLogin(secret.accessToken, opts.fetch);
  if (existing?.login && existing.login !== login) {
    throw new ConfigError(`A conta "${alias}" é de @${existing.login}, mas o token informado é de @${login}; nada foi alterado.`);
  }
  const key = secretKey('github', alias);
  const previous = await store.get(key);
  await store.set(key, secret);
  try {
    const fresh = await loadConfig();
    await saveConfig(
      existing
        ? setLogin(setStatus(fresh, 'github', alias, 'ok'), 'github', alias, login)
        : addAccount(fresh, { service: 'github', alias, readOnly, login }),
    );
  } catch (e) {
    if (previous) await store.set(key, previous).catch(() => {});
    else await store.delete(key).catch(() => {});
    throw e;
  }
  return { login, readOnly };
}

/** Resultado do doctor para um segredo; nunca renova tokens (o GitHub rotaciona o refresh token). */
export async function checkSecret(
  secret: StoredSecret,
  label: string,
  alias: string,
  f?: typeof fetch,
  now = Date.now(),
): Promise<{ ok: boolean; text: string }> {
  if (secret.expiresAt !== undefined && secret.expiresAt <= now && secret.refreshToken) {
    if (secret.refreshExpiresAt === undefined || secret.refreshExpiresAt > now) {
      return { ok: true, text: `${label}: token expirado; será renovado automaticamente no próximo uso` };
    }
    return { ok: false, text: `${label}: autorização expirada; reconecte com npx -y allmymcp add github ${alias}` };
  }
  return { ok: true, text: `${label}: autenticada como @${await fetchLogin(secret.accessToken, f)}` };
}
