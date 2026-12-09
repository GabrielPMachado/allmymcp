import { addAccount, setStatus } from '../../src/core/config.js';
import type { Provider } from '../../src/core/provider.js';
import type { StoredSecret } from '../../src/core/secrets.js';
import { secretKey } from '../../src/core/secrets.js';
import { fakeSpec } from './fake.js';

export const fakeProviderTools = [{ name: 'get_me', readOnly: true }, { name: 'create_issue' }];

export function fakeProvider(opts: {
  refresh?: (s: StoredSecret) => Promise<StoredSecret>;
  verify?: (s: StoredSecret) => Promise<boolean>;
  /** Tokens que começam com este prefixo fazem o filho responder "401 Bad credentials". */
  failAuthPrefix?: string;
  cacheKey?: () => string;
} = {}): Provider {
  return {
    id: 'fake',
    ...(opts.cacheKey ? { cacheKey: opts.cacheKey } : {}),
    ...(opts.refresh ? { refresh: opts.refresh } : {}),
    ...(opts.verify ? { verify: opts.verify } : {}),
    displayName: 'Fake',
    async childSpec(account, secret) {
      const failAuth = opts.failAuthPrefix !== undefined && secret.accessToken.startsWith(opts.failAuthPrefix);
      return fakeSpec({ tools: fakeProviderTools, token: secret.accessToken, readOnlyFlag: account.readOnly, failAuth });
    },
    async connect(alias, readOnly, ctx) {
      await ctx.store.set(secretKey('fake', alias), { kind: 'pat', accessToken: ctx.reconnect ? `tok2-${alias}` : `tok-${alias}` });
      await ctx.update((c) =>
        ctx.reconnect ? setStatus(c, 'fake', alias, 'ok') : addAccount(c, { service: 'fake', alias, readOnly, login: alias }),
      );
      return { message: `Conta "${alias}" conectada.` };
    },
  };
}
