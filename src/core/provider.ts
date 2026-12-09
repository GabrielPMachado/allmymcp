import type { Account, Config } from './config.js';
import type { ChildSpec } from './child.js';
import type { SecretStore, StoredSecret } from './secrets.js';

export interface ConnectStart {
  /** Texto para o Claude mostrar ao usuário. */
  message: string;
}

/** O serviço recusou as credenciais (ex.: refresh token inválido): a conta precisa ser reconectada. */
export class CredentialsRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialsRejectedError';
  }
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
      /** Registra uma falha do fluxo em segundo plano (texto curto em pt-BR, sem segredos). */
      reportFailure?: (message: string) => void;
    },
  ): Promise<ConnectStart>;
  /** Renova o segredo. Lança CredentialsRejectedError quando o serviço recusa as credenciais. */
  refresh?(secret: StoredSecret): Promise<StoredSecret>;
  /** Confirma se o segredo ainda vale (false só quando o serviço o recusa; erro de rede lança). */
  verify?(secret: StoredSecret): Promise<boolean>;
  /** Chave do cache de ferramentas (versão do binário, toolsets...); mudou, o cache é refeito. */
  cacheKey?(cfg: Config): string;
}
