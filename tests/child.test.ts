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
  it('is not alive after close', async () => {
    const h = await start({ tools, token: 'tok-A' });
    await h.close();
    expect(h.alive).toBe(false);
  });
});
