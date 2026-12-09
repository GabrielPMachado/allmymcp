import { describe, it, expect, afterEach } from 'vitest';
import { ChildPool } from '../src/core/pool.js';
import { fakeSpec } from './fixtures/fake.js';

const tools = [{ name: 'get_me', readOnly: true }];
const pools: ChildPool[] = [];
function makePool(opts?: { idleMs?: number }, fail?: () => boolean) {
  const calls: string[] = [];
  const pool = new ChildPool(async (service, alias) => {
    calls.push(`${service}/${alias}`);
    if (fail?.()) throw new Error('resolver boom');
    return fakeSpec({ tools, token: `tok-${alias}-${calls.length}` });
  }, opts);
  pools.push(pool);
  return { pool, calls };
}
async function tokenOf(h: { call: (n: string, a: Record<string, unknown>) => Promise<{ content: unknown }> }) {
  const r = await h.call('get_me', {});
  return (r.content as { text: string }[])[0]!.text;
}
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.closeAll())); });

describe('ChildPool', () => {
  it('shares one start between concurrent gets', async () => {
    const { pool, calls } = makePool();
    const [a, b] = await Promise.all([pool.get('github', 'pessoal'), pool.get('github', 'pessoal')]);
    expect(a).toBe(b);
    expect(calls).toEqual(['github/pessoal']);
  });

  it('gives different handles per alias', async () => {
    const { pool } = makePool();
    const a = await pool.get('github', 'pessoal');
    const b = await pool.get('github', 'trabalho');
    expect(a).not.toBe(b);
    expect(await tokenOf(a)).toContain('tok-pessoal');
    expect(await tokenOf(b)).toContain('tok-trabalho');
  });

  it('closes idle handles and starts a new one afterwards', async () => {
    const { pool, calls } = makePool({ idleMs: 50 });
    const a = await pool.get('github', 'pessoal');
    await new Promise((r) => setTimeout(r, 120));
    expect(a.alive).toBe(false);
    const b = await pool.get('github', 'pessoal');
    expect(b).not.toBe(a);
    expect(b.alive).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('resets the idle timer on every get', async () => {
    const { pool } = makePool({ idleMs: 100 });
    const a = await pool.get('github', 'pessoal');
    await new Promise((r) => setTimeout(r, 60));
    await pool.get('github', 'pessoal');
    await new Promise((r) => setTimeout(r, 60));
    expect(a.alive).toBe(true);
  });

  it('restart closes the handle and the next get resolves again', async () => {
    const { pool, calls } = makePool();
    const a = await pool.get('github', 'pessoal');
    await pool.restart('github', 'pessoal');
    expect(a.alive).toBe(false);
    const b = await pool.get('github', 'pessoal');
    expect(b).not.toBe(a);
    expect(calls).toHaveLength(2);
  });

  it('does not cache resolver errors', async () => {
    let failing = true;
    const { pool, calls } = makePool(undefined, () => failing);
    await expect(pool.get('github', 'pessoal')).rejects.toThrow('resolver boom');
    failing = false;
    const h = await pool.get('github', 'pessoal');
    expect(h.alive).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('discards a crashed (not alive) handle and starts a new one', async () => {
    const { pool, calls } = makePool();
    const a = await pool.get('github', 'pessoal');
    await a.close();
    expect(a.alive).toBe(false);
    const b = await pool.get('github', 'pessoal');
    expect(b).not.toBe(a);
    expect(b.alive).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('closeAll closes every handle', async () => {
    const { pool } = makePool();
    const a = await pool.get('github', 'pessoal');
    const b = await pool.get('github', 'trabalho');
    await pool.closeAll();
    expect(a.alive).toBe(false);
    expect(b.alive).toBe(false);
  });

  it('concurrent gets share a failed start and its rejection', async () => {
    const { pool, calls } = makePool(undefined, () => true);
    const r = await Promise.allSettled([pool.get('github', 'pessoal'), pool.get('github', 'pessoal')]);
    expect(r.map((x) => x.status)).toEqual(['rejected', 'rejected']);
    expect((r[0] as PromiseRejectedResult).reason).toBe((r[1] as PromiseRejectedResult).reason);
    expect(calls).toHaveLength(1);
  });

  it('restart during an in-flight start still yields an alive handle', async () => {
    const { pool, calls } = makePool();
    const p = pool.get('github', 'pessoal');
    const r = pool.restart('github', 'pessoal');
    const [h] = await Promise.all([p, r]);
    expect(h.alive).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('closeAll during an in-flight start never returns a closed handle', async () => {
    const { pool } = makePool();
    const p = pool.get('github', 'pessoal');
    const c = pool.closeAll();
    const [h] = await Promise.all([p, c]);
    expect(h.alive).toBe(true); // documented: get restarts fresh; afterEach closeAll cleans up
  });
});
