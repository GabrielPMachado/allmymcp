import type { Account, Config } from './config.js';
import type { ChildSpec } from './child.js';
import type { SecretStore, StoredSecret } from './secrets.js';

export interface ConnectStart {
  /** Texto para o Claude mostrar ao usuário. */
  message: string;
}

export interface Provider {
  id: string;
  displayName: string;
  childSpec(account: Account, secret: StoredSecret, cfg: Config): Promise<ChildSpec>;
  /** Inicia e conclui a conexão em segundo plano. */
  connect(
    alias: string,
    readOnly: boolean,
    ctx: {
      store: SecretStore;
      update: (f: (c: Config) => Config) => Promise<void>;
      /** true: a conta já existe com status needs_reconnect; guarde o novo segredo e chame setStatus(..., 'ok') em vez de addAccount. */
      reconnect: boolean;
    },
  ): Promise<ConnectStart>;
  refresh?(secret: StoredSecret): Promise<StoredSecret>;
}
