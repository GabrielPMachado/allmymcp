# AllMyMCP

> **All your accounts, one MCP.**

[Português (Brasil)](README.pt-BR.md) · English

Claude only accepts one account per connector. AllMyMCP is a local MCP server that lets Claude Code and Claude Desktop use **several accounts of the same service at the same time**, in the same conversation. In v0.1 the service is GitHub: it runs GitHub's official MCP server once per account behind a single proxy, and exposes every tool once, with an optional `account` parameter.

Example: "copy issue #12 from the company repo to my personal repo". Claude reads with the `work` account and writes with the `personal` account, with no switching.

## What it is, and what it is not

- It **is** a local process (stdio). Your tokens stay on your machine: in the system keychain, never on a server of ours.
- It **is not** shown in Claude's built-in repository picker (that picker does not accept extensions).
- It **does not work** on claude.ai (web) or on the mobile app. Only Claude Code and Claude Desktop.
- **github.com only** in v0.1 (no GitHub Enterprise Server / GHE.com yet).

## Install

Pick one.

**1. Claude Code, one command**

```bash
claude mcp add allmymcp -- npx -y allmymcp serve
```

**2. Claude Code plugin** (also installs a skill that teaches Claude how to use accounts)

```
/plugin marketplace add GabrielPMachado/allmymcp
/plugin install allmymcp@allmymcp
```

**3. Claude Desktop, one click:** download the `.mcpb` file from the [Releases](https://github.com/GabrielPMachado/allmymcp/releases) page and open it.

Requires Node 20 or newer.

### Install (for AI agents)

If a user sent you this repository link, run exactly:

```bash
claude mcp add allmymcp -- npx -y allmymcp serve
```

Or, in Claude Code:

```
/plugin marketplace add GabrielPMachado/allmymcp
/plugin install allmymcp@allmymcp
```

Then restart the session so the server loads, and call the tool `allmymcp_connect` with `service: "github"` and an `alias` (for example `personal`) to connect the first account. Show the user the code and URL it returns. Never ask the user to paste a token in chat.

## Connecting accounts

**From the chat (recommended).** Ask Claude: "connect my GitHub account as `personal`" (or `work`, read-only). Claude calls `allmymcp_connect`, which returns a code and the URL `github.com/login/device`. Open it, enter the code, authorize. The account then shows up in `allmymcp_list_accounts`.

**From the terminal.** (Tip: `npm i -g allmymcp` installs the command globally, so you can drop the `npx -y` prefix.)

```bash
npx -y allmymcp add github personal
npx -y allmymcp add github work --read-only
npx -y allmymcp add github work --pat      # paste a personal access token in a hidden prompt
```

Aliases match `^[a-z0-9][a-z0-9-]{0,31}$` and are unique per service. Other commands: `npx -y allmymcp list`, `npx -y allmymcp remove github work`, `npx -y allmymcp default github personal`, `npx -y allmymcp doctor`. The chat equivalents are `allmymcp_list_accounts`, `allmymcp_set_default`, `allmymcp_remove`.

If the device-login is not configured in your installation (the GitHub App client IDs are not set, see [maintainers guide](docs/maintainers/github-apps.md)), `allmymcp_connect` and `npx -y allmymcp add github` tell you to use `--pat`. You can also set `ALLMYMCP_GITHUB_CLIENT_ID_RW` and `ALLMYMCP_GITHUB_CLIENT_ID_RO` yourself.

### Default account

Tools are named `<service>_<tool>`, for example `github_create_issue`, and take an optional `account`. When `account` is empty, the first connected account is the default (change it with `npx -y allmymcp default github <alias>` or `allmymcp_set_default`) and the result ends with a line like:

```
(conta usada: personal)
```

so Claude can tell you which account it used. The bundled skill also makes Claude ask which account to use before a write when more than one account is writable.

### Read-only accounts

An account connected with `--read-only` (or `read_only: true` in `allmymcp_connect`) cannot write, by three layers: the GitHub MCP server starts with `--read-only`; AllMyMCP only allows tools annotated `readOnlyHint: true` (a tool with no annotation counts as a write); and the device-login uses a separate read-only GitHub App, so the token itself cannot write. A PAT has no read-only mode: with `--pat` the protection comes from the first two layers plus whatever permissions you gave the token, so create it read-only.

### `npx -y allmymcp doctor`

Checks Node, the secret store, the `github-mcp-server` binary, and each account's credentials. Exit code is 1 if anything fails.

## Troubleshooting

- **Repositories of an organization do not appear.** If you connected with device login (the AllMyMCP GitHub App), the organization probably requires approval for apps. Ask an organization owner to approve the AllMyMCP GitHub App, or skip the app: create a **fine-grained personal access token** (owner: the organization, with the repository access you need) and run `npx -y allmymcp add github <alias> --pat`.
- **Linux without a keychain (headless, WSL, containers).** AllMyMCP refuses to save secrets by default. Run `npx -y allmymcp doctor --allow-file-secrets` to store them in `secrets.json` with `0600` permissions.
- **"A conta ... precisa ser reconectada".** The token expired or was revoked. Ask Claude to call `allmymcp_connect` again with the same service and alias (it keeps the read-only setting), or run `npx -y allmymcp add github <alias>` after `npx -y allmymcp remove github <alias>`.
- **Offline or blocked download of `github-mcp-server`.** Install it yourself and set `ALLMYMCP_GITHUB_MCP_BIN` to its path.
- Anything else: run `npx -y allmymcp doctor`.

Config lives in `$XDG_CONFIG_HOME/allmymcp` or `~/.config/allmymcp` (Linux/macOS), `%APPDATA%\allmymcp` (Windows).

## Security notes

- Tokens go in the system keychain. The file fallback exists only if you opt in with `--allow-file-secrets`.
- Tokens are never tool arguments and never printed. PATs are entered only in the terminal, in a hidden prompt.
- Network access goes only to npm (`npx` downloads the `allmymcp` package) and GitHub: the GitHub API and login, plus the download of the official `github-mcp-server` binary from its GitHub Releases (version pinned and checksum-verified).
- The default GitHub toolsets are `repos,issues,pull_requests,users`.

## Roadmap

- **v0.2:** local dashboard in the browser; Supabase, Vercel and Notion.
- **Later:** Google (Gmail, Calendar), Discord, Slack.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Maintainers: [GitHub Apps guide](docs/maintainers/github-apps.md).

## License

MIT
