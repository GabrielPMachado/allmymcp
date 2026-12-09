import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export interface ChildSpec { command: string; args: string[]; env: Record<string, string> }

export interface ChildHandle {
  tools(): Tool[];
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
  close(): Promise<void>;
  readonly alive: boolean;
}

export class ChildAuthError extends Error {
  constructor(message = 'Child server reported an authentication failure') {
    super(message);
    this.name = 'ChildAuthError';
  }
}

const AUTH_RE = /\b401\b|bad credentials/i;
const BASE_ENV_KEYS = ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'TEMP', 'TMP'];

/** Minimal safe base env: never forward the full parent env (other accounts' tokens). */
function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of BASE_ENV_KEYS) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return { ...env, ...extra };
}

function textOf(r: CallToolResult): string {
  return (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');
}

export async function startChild(spec: ChildSpec): Promise<ChildHandle> {
  const transport = new StdioClientTransport({
    command: spec.command,
    args: spec.args,
    env: childEnv(spec.env),
    stderr: 'ignore',
  });
  const client = new Client({ name: 'allmymcp', version: '0.1.0' });
  let alive = false;
  transport.onclose = () => { alive = false; };
  try {
    await client.connect(transport);
    alive = true;
    const { tools } = await client.listTools();
    return {
      tools: () => tools,
      async call(name, args) {
        const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
        if (r.isError && AUTH_RE.test(textOf(r))) throw new ChildAuthError(textOf(r));
        return r;
      },
      async close() {
        alive = false;
        await client.close();
      },
      get alive() { return alive; },
    };
  } catch (e) {
    alive = false;
    await client.close().catch(() => {});
    throw e;
  }
}
