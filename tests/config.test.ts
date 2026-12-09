import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadConfig, saveConfig, addAccount, removeAccount, setDefault,
  getAccounts, setStatus, setLogin, ConfigError, type Config,
} from '../src/core/config.js';

const empty = (): Config => ({ version: 1, allowFileSecrets: false, defaults: {}, accounts: [], services: {} });
const acc = (service: string, alias: string) => ({ service, alias, readOnly: false });

describe('config', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'allmymcp-')); process.env.ALLMYMCP_HOME = dir; });
  afterEach(async () => { delete process.env.ALLMYMCP_HOME; await rm(dir, { recursive: true, force: true }); });

  it.skipIf(process.platform === 'win32')('saveConfig creates the config dir with mode 0700', async () => {
    process.env.ALLMYMCP_HOME = join(dir, 'nested', 'allmymcp');
    await saveConfig(empty());
    expect((await stat(process.env.ALLMYMCP_HOME)).mode & 0o777).toBe(0o700);
  });

  it('rejects invalid aliases', () => {
    expect(() => addAccount(empty(), acc('github', 'Trabalho'))).toThrow(ConfigError);
    expect(() => addAccount(empty(), acc('github', 'a b'))).toThrow(ConfigError);
    expect(() => addAccount(empty(), acc('github', 'a'.repeat(33)))).toThrow(ConfigError);
    expect(() => addAccount(empty(), acc('github', 'a'.repeat(32)))).not.toThrow();
  });

  it('rejects duplicate alias per service only', () => {
    const c = addAccount(empty(), acc('github', 'x'));
    expect(() => addAccount(c, acc('github', 'x'))).toThrow(ConfigError);
    expect(() => addAccount(c, acc('gitlab', 'x'))).not.toThrow();
  });

  it('first account becomes default, second does not; defaults host/status', () => {
    let c = addAccount(empty(), acc('github', 'zeta'));
    c = addAccount(c, acc('github', 'alfa'));
    expect(c.defaults.github).toBe('zeta');
    expect(c.accounts[0]).toMatchObject({ host: 'github.com', status: 'ok' });
    const p = addAccount(empty(), { ...acc('github', 'p'), status: 'pending' });
    expect(p.accounts[0].status).toBe('pending');
  });

  it('is pure', () => {
    const c = empty();
    addAccount(c, acc('github', 'a'));
    expect(c.accounts).toEqual([]);
  });

  it('removing default picks first alphabetical remaining; last removal clears', () => {
    let c = addAccount(empty(), acc('github', 'main'));
    c = addAccount(c, acc('github', 'zeta'));
    c = addAccount(c, acc('github', 'alfa'));
    c = removeAccount(c, 'github', 'main');
    expect(c.defaults.github).toBe('alfa');
    c = removeAccount(removeAccount(c, 'github', 'alfa'), 'github', 'zeta');
    expect(c.defaults.github).toBeUndefined();
    expect('github' in c.defaults).toBe(false);
  });

  it('setDefault, getAccounts, setStatus', () => {
    let c = addAccount(addAccount(empty(), acc('github', 'a')), acc('github', 'b'));
    c = setDefault(c, 'github', 'b');
    expect(c.defaults.github).toBe('b');
    expect(() => setDefault(c, 'github', 'nope')).toThrow(ConfigError);
    c = setStatus(c, 'github', 'a', 'needs_reconnect');
    expect(getAccounts(c, 'github').map((a) => a.status)).toEqual(['needs_reconnect', 'ok']);
    expect(getAccounts(c, 'other')).toEqual([]);
  });

  it('loadConfig without file returns empty; save/load roundtrips', async () => {
    expect(await loadConfig()).toEqual(empty());
    const c = addAccount(empty(), { ...acc('github', 'a'), login: 'octo' });
    c.services.github = { toolsets: ['repos'] };
    await saveConfig(c);
    expect(await loadConfig()).toEqual(c);
  });
});

describe('setLogin', () => {
  it('sets the login of one account and throws for an unknown one', () => {
    let c = addAccount(empty(), { service: 'github', alias: 'a', readOnly: false });
    c = setLogin(c, 'github', 'a', 'octocat');
    expect(c.accounts[0].login).toBe('octocat');
    expect(() => setLogin(c, 'github', 'zz', 'x')).toThrow(ConfigError);
  });
});
