import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ChildPool } from './pool.js';
import type { ExposedTool } from './catalog.js';
import { ChildAuthError } from './child.js';
import { getAccounts, setStatus, type Config } from './config.js';

export interface RouterDeps {
  pool: ChildPool;
  getConfig: () => Config;
  update: (f: (c: Config) => Config) => Promise<void>;
  catalog: () => ExposedTool[];
  displayName: (service: string) => string;
  /** Ids dos serviços registrados (Task 7). */
  services: () => string[];
  /** Ligado na Task 7: renova o segredo perto de expirar e reinicia o filho. */
  refreshIfNeeded?: (service: string, alias: string) => Promise<void>;
  /**
   * Chamado quando o filho relata falha de autenticação. 'retry': o segredo mudou desde que o filho subiu
   * (reinicie e tente de novo uma vez); 'valid': o token ainda vale (devolve o erro original);
   * 'invalid': marca needs_reconnect; { error }: não deu para verificar (não marca nada).
   * Sem este hook, toda falha de autenticação marca needs_reconnect.
   */
  checkAuth?: (service: string, alias: string) => Promise<'retry' | 'valid' | 'invalid' | { error: string }>;
}

const fail = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });
const reconnectMessage = (alias: string) => `A conta "${alias}" precisa ser reconectada: use allmymcp_connect.`;

export class Router {
  constructor(private readonly deps: RouterDeps) {}

  async call(exposedName: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const exposed = this.deps.catalog().find((t) => t.exposedName === exposedName);
    if (!exposed) {
      const svc = this.deps.services().find((s) => exposedName.startsWith(`${s}_`));
      if (svc && !this.activeAccounts(svc).length) return fail(this.noAccounts(svc));
      return fail(`Ferramenta desconhecida: ${exposedName}.`);
    }
    const { service, accountParam, originalName } = exposed;

    const cfg = this.deps.getConfig();
    const active = this.activeAccounts(service);
    if (active.length === 0) return fail(this.noAccounts(service));

    const given = args[accountParam];
    if (given !== undefined && typeof given !== 'string') {
      return fail(`Conta inválida: use um dos apelidos: ${active.map((a) => a.alias).join(', ')}.`);
    }
    const explicit = typeof given === 'string' && given !== '';
    const alias = explicit ? given : cfg.defaults[service] ?? active[0]!.alias;
    const account = active.find((a) => a.alias === alias);
    if (!account) {
      return fail(`Conta "${alias}" não existe em ${service}. Contas: ${active.map((a) => a.alias).join(', ')}.`);
    }
    if (account.status === 'needs_reconnect') return fail(reconnectMessage(alias));
    if (account.readOnly && exposed.tool.annotations?.readOnlyHint !== true) {
      return fail(`A conta "${alias}" é só leitura e "${exposedName}" pode alterar dados.`);
    }

    const { [accountParam]: _omit, ...forwarded } = args;
    let result: CallToolResult | undefined;
    for (let attempt = 0; !result; attempt++) {
      try {
        await this.deps.refreshIfNeeded?.(service, alias);
        const handle = await this.deps.pool.get(service, alias);
        if (!handle.tools().some((t) => t.name === originalName)) {
          return fail(`"${exposedName}" não está disponível na conta "${alias}".`);
        }
        result = await handle.call(originalName, forwarded);
      } catch (e) {
        if (!(e instanceof ChildAuthError)) return fail(e instanceof Error ? e.message : String(e));
        const verdict = this.deps.checkAuth
          ? await this.deps.checkAuth(service, alias).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }))
          : 'invalid';
        if (verdict === 'retry' && attempt === 0) {
          await this.deps.pool.restart(service, alias).catch(() => {});
          continue;
        }
        if (verdict === 'valid' && e.result) {
          result = e.result;
          break;
        }
        if (typeof verdict === 'object') return fail(verdict.error);
        if (verdict !== 'invalid') return fail(e.message);
        try {
          await this.deps.update((c) => setStatus(c, service, alias, 'needs_reconnect'));
        } catch { /* conta removida ou falha ao gravar: ainda devolvemos a mensagem de reconexão */ }
        await this.deps.pool.restart(service, alias).catch(() => {});
        return fail(reconnectMessage(alias));
      }
    }
    if (explicit) return result;
    return { ...result, content: [...(result.content ?? []), { type: 'text', text: `(conta usada: ${alias})` }] };
  }

  private activeAccounts(service: string) {
    return getAccounts(this.deps.getConfig(), service).filter((a) => a.status !== 'pending');
  }

  private noAccounts(service: string): string {
    return `Nenhuma conta ${this.deps.displayName(service)} conectada. Use allmymcp_connect.`;
  }
}
