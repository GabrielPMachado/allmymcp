# Registering the GitHub Apps (maintainers)

AllMyMCP signs users in to GitHub with the **device flow** using two GitHub Apps owned by the project: one **read-write** and one **read-only**. Read-only accounts use the read-only app, so their token physically cannot write. Only the apps' public **client IDs** are needed; there is no client secret in the code.

Do this once per release channel, in the maintainer's GitHub account or organization: Settings, Developer settings, GitHub Apps, New GitHub App. Repeat for each app.

## Settings common to both apps

- **GitHub App name:** `AllMyMCP` (read-write) and `AllMyMCP (read-only)`.
- **Homepage URL:** `https://github.com/GabrielPMachado/allmymcp`.
- **Callback URL:** leave empty (the device flow does not use one).
- **Expire user authorization tokens:** ON (the default). AllMyMCP stores the refresh token and renews the access token.
- **Request user authorization (OAuth) during installation:** off.
- **Enable Device Flow:** ON.
- **Webhook:** uncheck "Active". No webhook URL or secret.
- **Where can this GitHub App be installed:** "Any account", so users and their organizations can install it.

## Repository permissions

Read-write app (`AllMyMCP`), matching the default toolsets `repos,issues,pull_requests,users`:

| Permission | Access |
|---|---|
| Metadata | Read-only (mandatory) |
| Contents | Read and write |
| Issues | Read and write |
| Pull requests | Read and write |

Read-only app (`AllMyMCP (read-only)`): the same four permissions, **all read-only** (Metadata, Contents, Issues, Pull requests: Read-only). Grant no write access anywhere. No account or organization permissions are needed; the `users` toolset only reads the authenticated user's profile. If you later enable more toolsets, add the matching permissions to both apps (read-only in the RO app).

## Getting the client IDs

After creating each app, copy its **Client ID** (starts with `Iv`) from the app's General page.

## Supplying the client IDs

`src/providers/github/app.ts` reads them like this:

```ts
export const githubClientIdRw = (): string => process.env.ALLMYMCP_GITHUB_CLIENT_ID_RW || '';
export const githubClientIdRo = (): string => process.env.ALLMYMCP_GITHUB_CLIENT_ID_RO || '';
```

- The environment variables `ALLMYMCP_GITHUB_CLIENT_ID_RW` (read-write app) and `ALLMYMCP_GITHUB_CLIENT_ID_RO` (read-only app) are read at call time and are the only source today. The defaults in the repository are **empty strings**.
- With an empty ID, `allmymcp_connect` and `npx -y allmymcp add github <alias>` do not start a device login: they tell the user it is not configured and to use `npx -y allmymcp add github <alias> --pat`.
- **Release step (code change required):** to ship working defaults to everyone, paste the two client IDs as the fallback values in `src/providers/github/app.ts` (`process.env.ALLMYMCP_GITHUB_CLIENT_ID_RW || 'Iv...'`, same for `_RO`), run `npm test && npm run typecheck && npm run build`, and publish. Client IDs are public, so committing them is fine. Environment variables keep priority, which is useful for testing with a personal app.

## Verify

1. Set the two environment variables (or paste the defaults) and run `npm run build`.
2. `claude mcp add allmymcp-dev -- node $PWD/dist/cli/index.js serve`.
3. In Claude, connect a writable account and a read-only account with `allmymcp_connect`; authorize each at `github.com/login/device`. For each, install the app on the target account or organization with access to the repositories you want.
4. Ask Claude to list repos on both accounts; ask it to create an issue with the read-only account and confirm it is blocked; create a test issue with the writable account and delete it afterwards.
5. Check `npx -y allmymcp doctor` is green.

Organizations that require app approval will not show their repositories until an owner approves the app; users can fall back to a fine-grained PAT (`npx -y allmymcp add github <alias> --pat`).
