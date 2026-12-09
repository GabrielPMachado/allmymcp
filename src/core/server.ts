import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { buildCatalog, type ExposedTool } from './catalog.js';
import { getAccounts, loadConfig, saveConfig, setStatus, type Config } from './config.js';
import { ChildPool } from './pool.js';
import { CredentialsRejectedError, type Provider } from './provider.js';
import { Router } from './router.js';
import { secretKey, type SecretStore, type StoredSecret } from './secrets.js';
import { cacheDir, configDir } from './paths.js';
import { MANAGEMENT_TOOLS, callManagementTool, isManagementTool } from '../management/tools.js';
import { VERSION } from '../version.js';

const REFRESH_MARGIN_MS = 5 * 60_000;

const fingerprint = (s: StoredSecret) => createHash('sha256').update(s.accessToken).digest('hex');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface AllMyMcpServer {
  server: Server;
  close(): Promise<void>;
}

export function createServer(opts: { providers: Provider[]; store: SecretStore; idleMs?: number }): AllMyMcpServer {
  const { providers, store } = opts;
  const provider = (id: string) => providers.find((p) => p.id === id);

  let cfg!: Config;
  let catalog: ExposedTool[] = [];
  let signature = '';
  // Impressão digital do segredo com que cada filho do pool subiu: outro processo pode renovar o token.
  const spawnedWith = new Map<string, string>();

  const pool = new ChildPool(
    async (service, alias) => {
      const account = getAccounts(cfg, service).find((a) => a.alias === alias);
      const p = provider(service);
      if (!account || !p) throw new Error(`Conta "${alias}" não encontrada em ${service}.`);
      const secret = await store.get(secretKey(service, alias));
      if (!secret) throw new Error(`Credenciais da conta "${alias}" não encontradas. Reconecte com allmymcp_connect.`);
      spawnedWith.set(secretKey(service, alias), fingerprint(secret));
      return p.childSpec(account, secret, cfg);
    },
    { idleMs: opts.idleMs },
  );

  const cachePath = (service: string) => join(cacheDir(), `${service}-tools.json`);

  // version = Provider.cacheKey (versão do binário, toolsets...): mudou, o cache é refeito.
  interface ToolsCache { version: string; builtFromReadOnly: boolean; tools: Tool[] }

  async function serviceTools(p: Provider): Promise<Tool[]> {
    const service = p.id;
    const version = p.cacheKey?.(cfg) ?? '';
    const active = getAccounts(cfg, service).filter((a) => a.status !== 'pending');
    const writable = active.filter((a) => !a.readOnly);
    try {
      const cached = JSON.parse(await readFile(cachePath(service), 'utf8')) as Partial<ToolsCache>;
      if (cached.version === version && Array.isArray(cached.tools) && !(cached.builtFromReadOnly && writable.length > 0)) {
        return cached.tools;
      }
    } catch { /* sem cache ou cache inválido */ }
    const def = cfg.defaults[service];
    const pick = (list: typeof active) => list.find((a) => a.alias === def) ?? [...list].sort((a, b) => a.alias.localeCompare(b.alias))[0];
    const account = (writable.length ? pick(writable) : pick(active))!;
    const tools = (await pool.get(service, account.alias)).tools();
    await mkdir(cacheDir(), { recursive: true, mode: 0o700 });
    const entry: ToolsCache = { version, builtFromReadOnly: account.readOnly, tools };
    await writeFile(cachePath(service), JSON.stringify(entry), 'utf8');
    return tools;
  }

  async function computeCatalog(): Promise<ExposedTool[]> {
    const out: ExposedTool[] = [];
    for (const p of providers) {
      if (getAccounts(cfg, p.id).length === 0) await rm(cachePath(p.id), { force: true });
      const active = getAccounts(cfg, p.id).filter((a) => a.status !== 'pending');
      if (active.length === 0) continue;
      try {
        const tools = await serviceTools(p);
        const byAccount = new Map(active.map((a) => [a.alias, tools]));
        out.push(...buildCatalog(p.id, byAccount, cfg.accounts, cfg.defaults[p.id]));
      } catch (e) {
        process.stderr.write(`allmymcp: falha ao listar ferramentas de ${p.id}: ${e instanceof Error ? e.message : String(e)}\n`);
      }
    }
    return out;
  }

  const sign = (c: ExposedTool[]) => JSON.stringify(c.map((t) => t.tool));

  const server = new Server(
    { name: 'allmymcp', version: VERSION },
    { capabilities: { tools: { listChanged: true } } },
  );

  // config.json também é escrito pela CLI: assinatura (mtime + tamanho) do arquivo na última leitura.
  let loadedStamp = '';
  async function configStamp(): Promise<string> {
    try {
      const st = await stat(join(configDir(), 'config.json'));
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return 'none';
    }
  }

  async function adopt(next: Config): Promise<void> {
    const prev = cfg;
    cfg = next;
    // Restart pooled children of accounts that were removed or changed status, so the next call uses fresh secrets.
    for (const a of prev?.accounts ?? []) {
      const now = next.accounts.find((x) => x.service === a.service && x.alias === a.alias);
      if (!now || now.status !== a.status) await pool.restart(a.service, a.alias);
    }
    catalog = await computeCatalog();
    const s = sign(catalog);
    if (s !== signature) {
      signature = s;
      await server.sendToolListChanged().catch(() => {}); // sem transporte conectado ainda
    }
  }

  let chain: Promise<unknown> = Promise.resolve();
  function update(f: (c: Config) => Config): Promise<void> {
    const run = chain.then(async () => {
      const stamp = await configStamp();
      const base = stamp === loadedStamp ? cfg : await loadConfig();
      const next = f(base);
      await saveConfig(next);
      loadedStamp = await configStamp();
      await adopt(next);
    });
    chain = run.catch(() => {});
    return run;
  }

  // Recarrega config.json quando outro processo (a CLI) o alterou desde a última leitura.
  function syncFromDisk(): Promise<void> {
    const run = chain.then(async () => {
      const stamp = await configStamp();
      if (stamp === loadedStamp) return;
      try {
        const next = await loadConfig();
        loadedStamp = stamp;
        await adopt(next);
      } catch (e) {
        process.stderr.write(`allmymcp: não foi possível recarregar a configuração: ${e instanceof Error ? e.message : String(e)}\n`);
      }
    });
    chain = run.catch(() => {});
    return run;
  }

  // Observa config.json (a CLI o reescreve por rename): list_changed sai sem o usuário fazer nada.
  let watcher: FSWatcher | undefined;
  let debounce: NodeJS.Timeout | undefined;
  let closed = false;
  function watchConfig(): void {
    try {
      watcher = watch(configDir(), { persistent: false }, (_event, file) => {
        if (file && file !== 'config.json') return;
        clearTimeout(debounce);
        debounce = setTimeout(() => { if (!closed) void syncFromDisk(); }, 100);
        debounce.unref();
      });
      watcher.on('error', () => {});
    } catch (e) {
      process.stderr.write(`allmymcp: não foi possível observar a configuração: ${errText(e)}\n`);
    }
  }

  const ready = (async () => {
    loadedStamp = await configStamp();
    cfg = await loadConfig();
    catalog = await computeCatalog();
    signature = sign(catalog);
    await mkdir(configDir(), { recursive: true, mode: 0o700 });
    if (!closed) watchConfig();
  })();
  ready.catch(() => {}); // o erro aparece nos handlers

  const refreshing = new Map<string, Promise<void>>();
  const connectFailures = new Map<string, string>();

  function refreshIfNeeded(service: string, alias: string): Promise<void> {
    const key = secretKey(service, alias);
    const running = refreshing.get(key);
    if (running) return running;
    const p = provider(service);
    const run = (async () => {
      const secret = await store.get(key);
      const spawned = spawnedWith.get(key);
      if (secret && spawned !== undefined && spawned !== fingerprint(secret)) {
        // o segredo mudou desde que o filho subiu (outro processo renovou ou a CLI reconectou)
        spawnedWith.delete(key);
        await pool.restart(service, alias);
      }
      if (!p?.refresh || !secret?.expiresAt || secret.expiresAt - Date.now() >= REFRESH_MARGIN_MS) return;
      let next: StoredSecret;
      try {
        next = await p.refresh(secret);
      } catch (e) {
        // rede/timeout: só a chamada falha; a conta continua ok
        if (!(e instanceof CredentialsRejectedError)) throw e;
        const now = await store.get(key);
        if (now && fingerprint(now) !== fingerprint(secret)) {
          // outro processo já renovou (o GitHub rotaciona o refresh token): usa o segredo novo
          await pool.restart(service, alias);
          return;
        }
        await pool.restart(service, alias).catch(() => {});
        await update((c) => setStatus(c, service, alias, 'needs_reconnect')).catch(() => {});
        throw e;
      }
      await store.set(key, next);
      await pool.restart(service, alias);
    })().finally(() => { refreshing.delete(key); });
    refreshing.set(key, run);
    return run;
  }

  async function checkAuth(service: string, alias: string): Promise<'retry' | 'valid' | 'invalid' | { error: string }> {
    const key = secretKey(service, alias);
    const secret = await store.get(key);
    if (!secret) return 'invalid';
    if (spawnedWith.get(key) !== fingerprint(secret)) return 'retry';
    const p = provider(service);
    if (!p?.verify) return 'invalid';
    try {
      return (await p.verify(secret)) ? 'valid' : 'invalid';
    } catch (e) {
      return { error: `Não foi possível confirmar as credenciais da conta "${alias}": ${errText(e)}` };
    }
  }

  const router = new Router({
    pool,
    getConfig: () => cfg,
    update,
    catalog: () => catalog,
    displayName: (service) => provider(service)?.displayName ?? service,
    services: () => providers.map((p) => p.id),
    refreshIfNeeded,
    checkAuth,
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await ready;
    await syncFromDisk();
    return { tools: [...MANAGEMENT_TOOLS, ...catalog.map((t) => t.tool)] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    await ready;
    const { name, arguments: args = {} } = req.params;
    await syncFromDisk(); // a CLI pode ter mudado contas ou a padrão desde a última leitura
    if (isManagementTool(name)) {
      return callManagementTool(name, args, { providers, store, pool, getConfig: () => cfg, update, connectFailures });
    }
    return router.call(name, args);
  });

  return {
    server,
    async close() {
      closed = true;
      await ready.catch(() => {});
      watcher?.close();
      watcher = undefined;
      clearTimeout(debounce);
      await chain;
      await pool.closeAll();
    },
  };
}
