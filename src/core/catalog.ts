import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Account } from './config.js';

export interface ExposedTool {
  exposedName: string;
  service: string;
  originalName: string;
  /** Schema já com o parâmetro de conta; mantém as annotations da variante escolhida. */
  tool: Tool;
  /** Nome da propriedade usada para a conta: "account" ou "allmymcp_account". */
  accountParam: string;
}

export function buildCatalog(
  service: string,
  toolsByAccount: Map<string, Tool[]>,
  accounts: Account[],
  defaultAlias: string | undefined,
): ExposedTool[] {
  const active = accounts.filter((a) => a.service === service && a.status !== 'pending');
  const aliases = active.map((a) => a.alias);

  const chosen = new Map<string, Tool>();
  const chosenIsWrite = new Map<string, boolean>();
  for (const account of active) {
    for (const t of toolsByAccount.get(account.alias) ?? []) {
      const write = !account.readOnly;
      if (!chosen.has(t.name) || (write && !chosenIsWrite.get(t.name))) {
        chosen.set(t.name, t);
        chosenIsWrite.set(t.name, write);
      }
    }
  }

  const accountList = active
    .map((a) => {
      const marks = [a.alias === defaultAlias ? 'padrão' : '', a.readOnly ? 'só leitura' : ''].filter(Boolean);
      return marks.length ? `${a.alias} (${marks.join(', ')})` : a.alias;
    })
    .join(', ');

  return [...chosen.values()].map((orig) => {
    const schema = structuredClone(orig.inputSchema ?? {}) as Record<string, any>;
    schema.type = 'object';
    const props: Record<string, unknown> = (schema.properties ??= {});
    const accountParam = 'account' in props ? 'allmymcp_account' : 'account';
    props[accountParam] = {
      type: 'string',
      enum: aliases,
      description: defaultAlias ? `Conta a usar. Padrão: ${defaultAlias}.` : 'Conta a usar.',
    };
    const note = accountParam === 'account'
      ? ''
      : ' O parâmetro de conta se chama "allmymcp_account", pois a ferramenta já tem uma propriedade "account".';
    const description = `${orig.description ?? ''}\n\nContas: ${accountList}.${note}`;
    return {
      exposedName: `${service}_${orig.name}`,
      service,
      originalName: orig.name,
      accountParam,
      tool: { ...structuredClone(orig), name: `${service}_${orig.name}`, description, inputSchema: schema as Tool['inputSchema'] },
    };
  });
}
