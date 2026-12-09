import { CredentialsRejectedError } from '../../core/provider.js';
import type { StoredSecret } from '../../core/secrets.js';

const DEVICE_URL = 'https://github.com/login/device/code';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const USER_URL = 'https://api.github.com/user';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export class GithubAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GithubAuthError';
  }
}

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresIn: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function postForm(f: typeof fetch, url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await f(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'allmymcp',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(body).toString(),
    });
  } catch (e) {
    throw new GithubAuthError(`Não foi possível falar com o GitHub (${e instanceof Error ? e.message : String(e)}).`);
  }
  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new GithubAuthError(`Resposta inesperada do GitHub (HTTP ${res.status}).`);
  }
  if (!res.ok && typeof data.error !== 'string') {
    throw new GithubAuthError(`O GitHub respondeu com HTTP ${res.status}.`);
  }
  return data;
}

export async function requestDeviceCode(clientId: string, f: typeof fetch = fetch): Promise<DeviceCode> {
  const d = await postForm(f, DEVICE_URL, { client_id: clientId });
  if (typeof d.device_code !== 'string' || typeof d.user_code !== 'string') {
    throw new GithubAuthError(
      `O GitHub não iniciou o login por código${typeof d.error === 'string' ? ` (${d.error})` : ''}.`,
    );
  }
  return {
    deviceCode: d.device_code,
    userCode: d.user_code,
    verificationUri: typeof d.verification_uri === 'string' ? d.verification_uri : 'https://github.com/login/device',
    interval: typeof d.interval === 'number' ? d.interval : 5,
    expiresIn: typeof d.expires_in === 'number' ? d.expires_in : 900,
  };
}

function toSecret(d: Record<string, unknown>, clientId: string, now: number): StoredSecret {
  const s: StoredSecret = { kind: 'app', accessToken: d.access_token as string, clientId };
  if (typeof d.refresh_token === 'string') s.refreshToken = d.refresh_token;
  if (typeof d.expires_in === 'number') s.expiresAt = now + d.expires_in * 1000;
  if (typeof d.refresh_token_expires_in === 'number') s.refreshExpiresAt = now + d.refresh_token_expires_in * 1000;
  return s;
}

export async function pollForToken(
  clientId: string,
  deviceCode: string,
  interval: number,
  f: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = defaultSleep,
  expiresIn = 900,
): Promise<StoredSecret> {
  let waitedMs = 0;
  let every = interval;
  while (waitedMs < expiresIn * 1000) {
    await sleep(every * 1000);
    waitedMs += every * 1000;
    const d = await postForm(f, TOKEN_URL, {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: DEVICE_GRANT,
    });
    if (typeof d.access_token === 'string') return toSecret(d, clientId, Date.now());
    switch (d.error) {
      case 'authorization_pending':
        break;
      case 'slow_down':
        every += 5;
        break;
      case 'expired_token':
        throw new GithubAuthError('O código expirou. Peça uma nova conexão com allmymcp_connect.');
      case 'access_denied':
        throw new GithubAuthError('A autorização foi negada no GitHub.');
      default:
        throw new GithubAuthError(
          `O GitHub recusou o login${typeof d.error === 'string' ? ` (${d.error})` : ''}.`,
        );
    }
  }
  throw new GithubAuthError('O código expirou. Peça uma nova conexão com allmymcp_connect.');
}

export async function refreshToken(s: StoredSecret, f: typeof fetch = fetch): Promise<StoredSecret> {
  if (s.kind === 'pat' || !s.refreshToken) return s;
  if (!s.clientId) throw new GithubAuthError('Segredo sem client ID: reconecte a conta com allmymcp_connect.');
  const d = await postForm(f, TOKEN_URL, {
    client_id: s.clientId,
    grant_type: 'refresh_token',
    refresh_token: s.refreshToken,
  });
  if (typeof d.access_token !== 'string') {
    const text = `Não foi possível renovar o token${typeof d.error === 'string' ? ` (${d.error})` : ''}. Reconecte a conta com allmymcp_connect.`;
    // resposta OAuth com "error" (bad_refresh_token, invalid_grant...): o GitHub recusou; sem "error" não dá para afirmar
    throw typeof d.error === 'string' ? new CredentialsRejectedError(text) : new GithubAuthError(text);
  }
  return toSecret(d, s.clientId, Date.now());
}

/** true se o token ainda vale; false só com HTTP 401. Erro de rede lança GithubAuthError. */
export async function verifyToken(token: string, f: typeof fetch = fetch): Promise<boolean> {
  let res: Response;
  try {
    res = await f(USER_URL, {
      headers: { Accept: 'application/json', 'User-Agent': 'allmymcp', Authorization: `Bearer ${token}` },
    });
  } catch (e) {
    throw new GithubAuthError(`Não foi possível falar com o GitHub (${e instanceof Error ? e.message : String(e)}).`);
  }
  return res.status !== 401;
}

export async function fetchLogin(token: string, f: typeof fetch = fetch): Promise<string> {
  let res: Response;
  try {
    res = await f(USER_URL, {
      headers: { Accept: 'application/json', 'User-Agent': 'allmymcp', Authorization: `Bearer ${token}` },
    });
  } catch (e) {
    throw new GithubAuthError(`Não foi possível falar com o GitHub (${e instanceof Error ? e.message : String(e)}).`);
  }
  if (!res.ok) throw new GithubAuthError(`O GitHub recusou o token ao buscar o usuário (HTTP ${res.status}).`);
  const d = (await res.json()) as { login?: unknown };
  if (typeof d.login !== 'string') throw new GithubAuthError('Resposta inesperada do GitHub ao buscar o usuário.');
  return d.login;
}
