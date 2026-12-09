import { describe, it, expect } from 'vitest';
import { fetchLogin, GithubAuthError, pollForToken, refreshToken, requestDeviceCode, verifyToken } from '../src/providers/github/auth.js';
import { CredentialsRejectedError } from '../src/core/provider.js';

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: unknown[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const form = (c: Call) => new URLSearchParams(c.init.body as string);

describe('requestDeviceCode', () => {
  it('posts the client id as a form and maps the response', async () => {
    const { f, calls } = fakeFetch([
      { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 },
    ]);
    const r = await requestDeviceCode('cid', f);
    expect(r).toEqual({ deviceCode: 'dc', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', interval: 5, expiresIn: 900 });
    expect(calls[0].url).toBe('https://github.com/login/device/code');
    expect(form(calls[0]).get('client_id')).toBe('cid');
    const h = calls[0].init.headers as Record<string, string>;
    expect(h.Accept).toBe('application/json');
    expect(h['User-Agent']).toBe('allmymcp');
  });
});

describe('pollForToken', () => {
  it('handles pending, slow_down and success, honoring intervals', async () => {
    const { f, calls } = fakeFetch([
      { error: 'authorization_pending' },
      { error: 'slow_down' },
      { access_token: 'at', refresh_token: 'rt', expires_in: 28800, refresh_token_expires_in: 15811200 },
    ]);
    const waits: number[] = [];
    const before = Date.now();
    const s = await pollForToken('cid', 'dc', 5, f, async (ms) => { waits.push(ms); });
    expect(waits).toEqual([5000, 5000, 10000]);
    expect(s).toMatchObject({ kind: 'app', accessToken: 'at', refreshToken: 'rt', clientId: 'cid' });
    expect(s.expiresAt!).toBeGreaterThanOrEqual(before + 28800_000);
    expect(s.expiresAt!).toBeLessThan(Date.now() + 28800_000 + 1);
    expect(s.refreshExpiresAt!).toBeGreaterThanOrEqual(before + 15811200_000);
    const body = form(calls[2]);
    expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code');
    expect(body.get('device_code')).toBe('dc');
    expect(body.get('client_id')).toBe('cid');
  });

  it('rejects access_denied in pt-BR', async () => {
    const { f } = fakeFetch([{ error: 'access_denied' }]);
    await expect(pollForToken('cid', 'dc', 5, f, async () => {})).rejects.toThrow('negada');
  });

  it('rejects expired_token in pt-BR', async () => {
    const { f } = fakeFetch([{ error: 'expired_token' }]);
    await expect(pollForToken('cid', 'dc', 5, f, async () => {})).rejects.toThrow('expirou');
  });

  it('stops with an expiry error once expires_in elapses', async () => {
    const { f, calls } = fakeFetch(Array.from({ length: 10 }, () => ({ error: 'authorization_pending' })));
    await expect(pollForToken('cid', 'dc', 5, f, async () => {}, 15)).rejects.toThrow('expirou');
    expect(calls.length).toBe(3);
  });
});

describe('refreshToken', () => {
  it('sends grant_type=refresh_token without client_secret', async () => {
    const { f, calls } = fakeFetch([{ access_token: 'at2', refresh_token: 'rt2', expires_in: 100, refresh_token_expires_in: 200 }]);
    const s = await refreshToken({ kind: 'app', accessToken: 'at', refreshToken: 'rt', clientId: 'cid' }, f);
    const body = form(calls[0]);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('rt');
    expect(body.get('client_id')).toBe('cid');
    expect(body.has('client_secret')).toBe(false);
    expect(s).toMatchObject({ kind: 'app', accessToken: 'at2', refreshToken: 'rt2', clientId: 'cid' });
  });

  it('returns PAT secrets and secrets without refresh token unchanged, with no network', async () => {
    const { f, calls } = fakeFetch([]);
    const pat = { kind: 'pat' as const, accessToken: 'p' };
    const noRt = { kind: 'app' as const, accessToken: 'a', clientId: 'cid' };
    expect(await refreshToken(pat, f)).toBe(pat);
    expect(await refreshToken(noRt, f)).toBe(noRt);
    expect(calls.length).toBe(0);
  });

  it('errors without leaking tokens', async () => {
    const { f } = fakeFetch([{ error: 'bad_refresh_token' }]);
    const err = (await refreshToken({ kind: 'app', accessToken: 'SECRETAT', refreshToken: 'SECRETRT', clientId: 'cid' }, f).then(
      () => new Error('no error'),
      (e: unknown) => e,
    )) as Error;
    expect(err.message).toContain('Reconecte');
    expect(err.message).not.toContain('SECRET');
  });
});

describe('refreshToken error classification', () => {
  const app = { kind: 'app' as const, accessToken: 'a', refreshToken: 'r', clientId: 'cid' };
  it('an OAuth error response (bad_refresh_token) is CredentialsRejectedError', async () => {
    const { f } = fakeFetch([{ error: 'bad_refresh_token' }]);
    await expect(refreshToken(app, f)).rejects.toBeInstanceOf(CredentialsRejectedError);
  });
  it('a network failure is not CredentialsRejectedError', async () => {
    const { f } = fakeFetch([new Error('ECONNRESET')]);
    const err = await refreshToken(app, f).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(GithubAuthError);
    expect(err).not.toBeInstanceOf(CredentialsRejectedError);
  });
});

describe('verifyToken', () => {
  const status = (code: number) => (async () => new Response('{}', { status: code })) as unknown as typeof fetch;
  it('is false only on HTTP 401', async () => {
    expect(await verifyToken('t', status(401))).toBe(false);
    expect(await verifyToken('t', status(200))).toBe(true);
    expect(await verifyToken('t', status(403))).toBe(true);
    expect(await verifyToken('t', status(500))).toBe(true);
  });
  it('throws on network errors without leaking the token', async () => {
    const { f } = fakeFetch([new Error('ENOTFOUND')]);
    const err = (await verifyToken('SECRETTOK', f).then(() => null, (e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GithubAuthError);
    expect(err.message).not.toContain('SECRETTOK');
  });
});

describe('fetchLogin', () => {
  it('uses a Bearer token and returns the login', async () => {
    const { f, calls } = fakeFetch([{ login: 'octocat' }]);
    expect(await fetchLogin('tok', f)).toBe('octocat');
    expect(calls[0].url).toBe('https://api.github.com/user');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });
});
