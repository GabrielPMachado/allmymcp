import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { ConfigError, getAccounts, removeAccount, setDefault, validateAlias, type Config } from '../core/config.js';
import type { Provider } from '../core/provider.js';
import { secretKey, type SecretStore } from '../core/secrets.js';
import type { ChildPool } from '../core/pool.js';

export interface ManagementDeps {
  providers: Provider[];
  store: SecretStore;
  pool: ChildPool;
  getConfig: () => Config;
  update: (f: (c: Config) => Config) => Promise<void>;
  /**
   * Falhas do último allmymcp_connect por "<serviço>/<apelido>" (só em memória, sem segredos). Aparecem em
   * allmymcp_list_accounts até o próximo connect desse apelido, ou até a conta ficar ok.
   */
  connectFailures?: Map<string, string>;
}

const text = (t: string, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: t }],
  ...(isError ? { isError: true } : {}),
});

const serviceAlias = {
  service: { type: 'string', description: 'Serviço, por exemplo "github".' },
  alias: { type: 'string', description: 'Apelido da conta, por exemplo "pessoal".' },
};

export const MANAGEMENT_TOOLS: Tool[] = [
  {
    name: 'allmymcp_list_accounts',
    description: 'Lista as contas conectadas, o serviço, a conta padrão, o modo e o status.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'allmymcp_connect',
    description: 'Conecta uma nova conta de um serviço (por exemplo GitHub).',
    inputSchema: {
      type: 'object',
      properties: {
        ...serviceAlias,
        read_only: { type: 'boolean', description: 'Se verdadeiro, a conta só poderá ler dados.' },
      },
      required: ['service', 'alias'],
    },
  },
  {
    name: 'allmymcp_set_default',
    description: 'Define a conta padrão de um serviço.',
    inputSchema: { type: 'object', properties: serviceAlias, required: ['service', 'alias'] },
  },
  {
    name: 'allmymcp_remove',
    description: 'Remove uma conta e apaga o segredo guardado.',
    inputSchema: { type: 'object', properties: serviceAlias, required: ['service', 'alias'] },
  },
];

export function isManagementTool(name: string): boolean {
  return MANAGEMENT_TOOLS.some((t) => t.name === name);
}

export function formatAccounts(cfg: Config): string {
  if (cfg.accounts.length === 0) return 'Nenhuma conta conectada.';
  return cfg.accounts
    .map((a) =>
      [
        a.service,
        `${a.alias}${cfg.defaults[a.service] === a.alias ? ' (padrão)' : ''}`,
        a.readOnly ? 'só leitura' : 'escrita',
        a.status,
        ...(a.login ? [`@${a.login}`] : []),
      ].join(' · '),
    )
    .join('\n');
}

export async function callManagementTool(
  name: string,
  args: Record<string, unknown>,
  deps: ManagementDeps,
): Promise<CallToolResult> {
  if (name === 'allmymcp_list_accounts') {
    const cfg = deps.getConfig();
    const lines = [formatAccounts(cfg)];
    for (const [key, message] of deps.connectFailures ?? []) {
      const [service, alias] = key.split('/') as [string, string];
      if (getAccounts(cfg, service).find((a) => a.alias === alias)?.status === 'ok') continue;
      lines.push(`${service} · ${alias} · falhou: ${message}`);
    }
    return text(lines.join('\n'));
  }

  const { service, alias } = args;
  if (typeof service !== 'string' || typeof alias !== 'string') {
    return text('Informe "service" e "alias" como texto.', true);
  }

  try {
    if (name === 'allmymcp_connect') {
      const provider = deps.providers.find((p) => p.id === service);
      if (!provider) {
        return text(`Serviço desconhecido: ${service}. Disponíveis: ${deps.providers.map((p) => p.id).join(', ')}.`, true);
      }
      validateAlias(alias);
      const existing = getAccounts(deps.getConfig(), service).find((a) => a.alias === alias);
      if (existing && existing.status !== 'needs_reconnect' && existing.status !== 'pending') {
        return text(`Já existe uma conta "${alias}" em ${service}.`, true);
      }
      const key = secretKey(service, alias);
      deps.connectFailures?.delete(key);
      const start = await provider.connect(alias, existing ? existing.readOnly : args.read_only === true, {
        store: deps.store,
        update: deps.update,
        reconnect: existing !== undefined,
        reportFailure: (message) => { deps.connectFailures?.set(key, message); },
      });
      return text(start.message);
    }
    if (name === 'allmymcp_set_default') {
      await deps.update((c) => setDefault(c, service, alias));
      return text(`Conta "${alias}" agora é a padrão em ${service}.`);
    }
    if (name === 'allmymcp_remove') {
      await deps.update((c) => removeAccount(c, service, alias));
      await deps.store.delete(secretKey(service, alias));
      await deps.pool.restart(service, alias);
      return text(`Conta "${alias}" removida de ${service}.`);
    }
    return text(`Ferramenta desconhecida: ${name}.`, true);
  } catch (e) {
    return text(e instanceof Error ? e.message : String(e), true);
  }
}
