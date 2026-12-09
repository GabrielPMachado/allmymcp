import { addAccount, setStatus } from '../../src/core/config.js';
import type { Provider } from '../../src/core/provider.js';
import type { StoredSecret } from '../../src/core/secrets.js';
import { secretKey } from '../../src/core/secrets.js';
import { fakeSpec } from './fake.js';

export const fakeProviderTools = [{ name: 'get_me', readOnly: true }, { name: 'create_issue' }];

export function fakeProvider(opts: { refresh?: (s: StoredSecret) => Promise<StoredSecret> } = {}): Provider {
  return {
    id: 'fake',
    ...(opts.refresh ? { refresh: opts.refresh } : {}),
    displayName: 'Fake',
    async childSpec(account, secret) {
      return fakeSpec({ tools: fakeProviderTools, token: secret.accessToken, readOnlyFlag: account.readOnly });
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
