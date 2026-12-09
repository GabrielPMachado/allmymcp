// Fake MCP server used as a test fixture. Env contract:
//   FAKE_TOOLS     JSON [{name, readOnly?}]  (readOnly undefined => no annotation)
//   FAKE_TOKEN     echoed in every call result
//   FAKE_FAIL_AUTH "1" => every call returns isError "401 Bad credentials"
//   FAKE_ERROR     every call returns isError with this text
//   tool "echo_env" (not listed) => returns JSON of process.env for args.keys
//   argv --read-only => omit tools whose readOnly !== true
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

type FakeTool = { name: string; readOnly?: boolean };
const all: FakeTool[] = JSON.parse(process.env.FAKE_TOOLS ?? '[]');
const token = process.env.FAKE_TOKEN ?? '';
const failAuth = process.env.FAKE_FAIL_AUTH === '1';
const errorText = process.env.FAKE_ERROR;
const tools = process.argv.includes('--read-only') ? all.filter((t) => t.readOnly === true) : all;

const server = new Server({ name: 'fake', version: '0.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map((t) => ({
    name: t.name,
    description: `fake ${t.name}`,
    inputSchema: { type: 'object' as const, properties: {}, additionalProperties: true },
    ...(t.readOnly === undefined ? {} : { annotations: { readOnlyHint: t.readOnly } }),
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  if (name === 'echo_env') {
    const keys = ((args ?? {}) as { keys?: string[] }).keys ?? [];
    return { content: [{ type: 'text' as const, text: JSON.stringify(Object.fromEntries(keys.map((k) => [k, process.env[k] ?? null]))) }] };
  }
  if (errorText !== undefined) return { isError: true, content: [{ type: 'text' as const, text: errorText }] };
  if (failAuth) return { isError: true, content: [{ type: 'text' as const, text: '401 Bad credentials' }] };
  return { content: [{ type: 'text' as const, text: `${name} by ${token} args=${JSON.stringify(args ?? {})}` }] };
});

await server.connect(new StdioServerTransport());
