# Contributing to AllMyMCP

Thanks for helping. This guide covers the dev commands and how to add a new service as a `proxy-stdio` provider (AllMyMCP launches the service's official local MCP server once per account).

## Dev commands

```bash
npm install
npm test                 # vitest, never touches the network
npm run typecheck        # tsc --noEmit
npm run build            # tsup -> dist/
npm run build:mcpb       # builds the Claude Desktop .mcpb package
MCPB_E2E=1 npm test      # also runs the slow .mcpb packaging test (npm install + pack)
```

Node 20 or newer, TypeScript `strict`, ESM only. User-facing messages are in pt-BR.

## Adding a `proxy-stdio` provider

A provider is an object implementing `Provider` from `src/core/provider.ts`. Put it in `src/providers/<service>/provider.ts` and register it in `src/providers/index.ts` (`allProviders()`). Use `src/providers/github/provider.ts` as the reference.

```ts
interface Provider {
  id: string;            // service id, e.g. "github"; tools become "<id>_<tool>"
  displayName: string;   // used in user messages
  childSpec(account, secret, cfg): Promise<ChildSpec>;  // command, args, env of the official server
  connect(alias, readOnly, ctx): Promise<{ message: string }>;
  refresh?(secret): Promise<StoredSecret>;              // optional token renewal
}
```

- **`childSpec`**: return the command, args and env that start the official server for one account. Pass the token through the child's env (or args) from the `secret` you are given. If the server has a read-only flag, add it when `account.readOnly` is true.
- **`connect(alias, readOnly, ctx)`**: starts the connection and returns the text Claude shows the user (for example a device code and URL); finish the work in the background. `ctx` has `store` (secrets), `update(f)` (change the config) and `reconnect`.
  - **Pending first (rule R11):** add the account with status `'pending'` through `ctx.update` *before* storing any secret. Only after the secret is stored, flip it to `'ok'` (and set the login). If the flow fails, remove the pending account (or, in reconnect mode, set it back to `'needs_reconnect'`) and delete the secret.
  - **Reconnect:** when `ctx.reconnect` is true the account already exists (status `needs_reconnect` or `pending`). Store the new secret and call `setStatus(..., 'ok')`; do not call `addAccount`. Keep the account's stored `readOnly`.
  - Supersede stale attempts if the user starts the same alias twice (see the generation counter in the GitHub provider).
- **Never put tokens in errors, tool results, logs or stdout.** stdout belongs to the MCP protocol; diagnostics go to stderr. Tokens are never tool arguments; manual tokens are entered only in the CLI's hidden prompt.
- **Read-only:** the Router only allows tools annotated `readOnlyHint: true` on read-only accounts (no annotation means write). Still enable the server's own read-only mode, and request read-only credentials when the service supports it.
- Only the service's tools are proxied; they appear as `<id>_<tool>` with an added optional `account` parameter. Management tools use the `allmymcp_` prefix and are not provider-specific.

### Testing

Tests must never use the network. Use the fixtures:

- `tests/fixtures/fake-mcp-server.ts` is a stand-in for the official server. Env: `FAKE_TOOLS` (JSON list of `{name, readOnly?}`), `FAKE_TOKEN` (echoed in results), `FAKE_FAIL_AUTH=1` (every call returns a 401 error); the `--read-only` argument hides tools that are not marked `readOnly`.
- `tests/fixtures/fake.ts` (`fakeSpec`) builds a `ChildSpec` that runs that server.
- `tests/fixtures/fake-provider.ts` is a complete `Provider` example, including reconnect.

Test your `childSpec` (command, args, env, read-only flag), your `connect` flow with injected `fetch`/`sleep` (see `createGithubProvider(deps)`), pending-first, reconnect and failure cleanup. Run `npm test && npm run typecheck && npm run build` before opening a PR.

## Docs

Keep `README.md` and `README.pt-BR.md` in the same structure. `tests/docs.test.ts` checks that both contain the install commands and that every `allmymcp <command>` in the README exists.
