import { describe, it, expect, afterEach } from 'vitest';
import { startChild, ChildAuthError, type ChildHandle } from '../src/core/child.js';
import { fakeSpec } from './fixtures/fake.js';

const tools = [{ name: 'get_me', readOnly: true }, { name: 'create_issue', readOnly: false }];
const open: ChildHandle[] = [];
async function start(...a: Parameters<typeof fakeSpec>) {
  const h = await startChild(fakeSpec(...a));
  open.push(h);
  return h;
}
afterEach(async () => { await Promise.all(open.splice(0).map((h) => h.close())); });

describe('ChildHandle', () => {
  it('lists the tools once', async () => {
    const h = await start({ tools, token: 'tok-A' });
    expect(h.tools().map((t) => t.name)).toEqual(['get_me', 'create_issue']);
    expect(h.tools()[0]!.annotations?.readOnlyHint).toBe(true);
    expect(h.alive).toBe(true);
  });
  it('calls a tool', async () => {
    const h = await start({ tools, token: 'tok-A' });
    const r = await h.call('get_me', { x: 1 });
    const text = (r.content as { type: string; text: string }[]).map((c) => c.text).join('');
    expect(text).toBe('get_me by tok-A args={"x":1}');
  });
  it('omits non-readonly tools with --read-only', async () => {
    const h = await start({ tools, token: 'tok-A', readOnlyFlag: true });
    expect(h.tools().map((t) => t.name)).toEqual(['get_me']);
  });
  it('rejects with ChildAuthError on 401', async () => {
    const h = await start({ tools, token: 'tok-A', failAuth: true });
    await expect(h.call('get_me', {})).rejects.toBeInstanceOf(ChildAuthError);
  });
  it('a 404 on issue #401 or a repo named 401-tools is not an auth error', async () => {
    for (const errorText of [
      'failed to get issue: GET https://api.github.com/repos/o/r/issues/401: 404 Not Found []',
      'failed to get repository acme/401-tools: 404 Not Found',
    ]) {
      const h = await start({ tools, token: 'tok-A', errorText });
      const r = await h.call('get_me', {});
      expect(r.isError).toBe(true);
    }
  });
  it('a real 401 status is an auth error and carries the original result', async () => {
    const h = await start({ tools, token: 'tok-A', errorText: 'failed to get user: GET https://api.github.com/user: 401 Unauthorized []' });
    const err = await h.call('get_me', {}).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ChildAuthError);
    expect((err as ChildAuthError).result?.isError).toBe(true);
  });
  it('forwards only the safe base env, proxy/CA vars and the spec env', async () => {
    const saved = { OTHER_TOKEN: process.env.OTHER_TOKEN, HTTPS_PROXY: process.env.HTTPS_PROXY, SSL_CERT_FILE: process.env.SSL_CERT_FILE };
    process.env.OTHER_TOKEN = 'leak';
    process.env.HTTPS_PROXY = 'http://proxy.local:3128';
    process.env.SSL_CERT_FILE = '/etc/ca.pem';
    try {
      const h = await start({ tools, token: 'tok-A' });
      const r = await h.call('echo_env', { keys: ['OTHER_TOKEN', 'HTTPS_PROXY', 'SSL_CERT_FILE', 'FAKE_TOKEN'] });
      const env = JSON.parse((r.content as { text: string }[])[0]!.text);
      expect(env).toEqual({ OTHER_TOKEN: null, HTTPS_PROXY: 'http://proxy.local:3128', SSL_CERT_FILE: '/etc/ca.pem', FAKE_TOKEN: 'tok-A' });
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  it('is not alive after close', async () => {
    const h = await start({ tools, token: 'tok-A' });
    await h.close();
    expect(h.alive).toBe(false);
  });
});
