import { addAccount, removeAccount, setLogin, setStatus, type Config } from '../../core/config.js';
import type { Provider } from '../../core/provider.js';
import { secretKey } from '../../core/secrets.js';
import { githubClientIdRo, githubClientIdRw } from './app.js';
import { fetchLogin, pollForToken, refreshToken, requestDeviceCode, verifyToken } from './auth.js';
import { ensureGithubBinary, GITHUB_MCP_VERSION } from './binary.js';

export interface GithubDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  ensureBinary?: () => Promise<string>;
}

class Superseded extends Error {}
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const DEFAULT_TOOLSETS = ['repos', 'issues', 'pull_requests', 'users'];
const toolsetsOf = (cfg: Config) => cfg.services.github?.toolsets ?? DEFAULT_TOOLSETS;

export function createGithubProvider(deps: GithubDeps = {}): Provider {
  const f = deps.fetch ?? fetch;
  const generations = new Map<string, number>();
  const ensureBinary = deps.ensureBinary ?? (() => ensureGithubBinary());

  return {
    id: 'github',
    displayName: 'GitHub',

    cacheKey: (cfg) => `${GITHUB_MCP_VERSION}|${toolsetsOf(cfg).join(',')}`,

    async childSpec(account, secret, cfg) {
      const toolsets = toolsetsOf(cfg);
      return {
        command: await ensureBinary(),
        args: ['stdio', ...(account.readOnly ? ['--read-only'] : []), '--toolsets', toolsets.join(',')],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: secret.accessToken },
      };
    },

    async connect(alias, readOnly, ctx) {
      const clientId = readOnly ? githubClientIdRo() : githubClientIdRw();
      if (!clientId) {
        return {
          message: `O login por código do GitHub ainda não está configurado nesta instalação. Use no terminal: npx -y allmymcp add github ${alias} --pat`,
        };
      }
      const code = await requestDeviceCode(clientId, f);
      await ctx.update((c) =>
        ctx.reconnect
          ? setStatus(c, 'github', alias, 'pending')
          : addAccount(c, { service: 'github', alias, readOnly, status: 'pending' }),
      );

      const gen = (generations.get(alias) ?? 0) + 1;
      generations.set(alias, gen);
      const isCurrent = () => generations.get(alias) === gen;
      const warn = (m: string) => process.stderr.write(`allmymcp: ${m}\n`);
      const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
      const sleep = async (ms: number) => {
        await (deps.sleep ?? defaultSleep)(ms);
        if (!isCurrent()) throw new Superseded();
      };

      const finish = async () => {
        try {
          const secret = await pollForToken(clientId, code.deviceCode, code.interval, f, sleep, code.expiresIn);
          const login = await fetchLogin(secret.accessToken, f);
          if (!isCurrent()) return;
          let verdict = 'stale' as 'go' | 'stale' | 'mismatch';
          let oldLogin: string | undefined;
          await ctx.update((c) => {
            const acc = c.accounts.find((x) => x.service === 'github' && x.alias === alias);
            if (!isCurrent() || !acc || acc.status !== 'pending') return c;
            if (ctx.reconnect && acc.login && acc.login !== login) {
              verdict = 'mismatch';
              oldLogin = acc.login;
              return setStatus(c, 'github', alias, 'needs_reconnect');
            }
            verdict = 'go';
            return c;
          });
          if (verdict === 'mismatch') {
            const text = `a conta "${alias}" é de @${oldLogin}, mas o login autorizado foi @${login}; nada foi alterado.`;
            warn(text);
            ctx.reportFailure?.(text);
            return;
          }
          if (verdict !== 'go') return;
          await ctx.store.set(secretKey('github', alias), secret);
          let applied = false;
          try {
            await ctx.update((c) => {
              const acc = c.accounts.find((x) => x.service === 'github' && x.alias === alias);
              if (!isCurrent() || !acc || acc.status !== 'pending') return c;
              applied = true;
              return setLogin(setStatus(c, 'github', alias, 'ok'), 'github', alias, login);
            });
          } finally {
            if (!applied && isCurrent()) await ctx.store.delete(secretKey('github', alias)).catch(() => {});
          }
        } catch (e) {
          if (e instanceof Superseded || !isCurrent()) return;
          warn(`falha ao conectar "${alias}" no GitHub: ${msg(e)}`);
          ctx.reportFailure?.(msg(e));
          // Só apaga o segredo se esta limpeza removeu a conta pendente: a CLI pode ter adicionado a conta
          // (com outro segredo) enquanto o código esperava.
          let removed = false;
          try {
            await ctx.update((c) => {
              removed = false;
              const acc = c.accounts.find((x) => x.service === 'github' && x.alias === alias);
              if (!isCurrent() || !acc || acc.status !== 'pending') return c;
              if (ctx.reconnect) return setStatus(c, 'github', alias, 'needs_reconnect');
              removed = true;
              return removeAccount(c, 'github', alias);
            });
          } catch (e2) {
            removed = false;
            warn(`falha ao limpar a conta "${alias}": ${msg(e2)}`);
          }
          if (removed) await ctx.store.delete(secretKey('github', alias)).catch(() => {});
        }
      };
      void finish();

      return {
        message: `Abra ${code.verificationUri} e digite o código ${code.userCode}. Depois de autorizar, a conta "${alias}" aparece em allmymcp_list_accounts.`,
      };
    },

    refresh: (secret) => refreshToken(secret, f),
    verify: (secret) => verifyToken(secret.accessToken, f),
  };
}

export const githubProvider: Provider = createGithubProvider();
