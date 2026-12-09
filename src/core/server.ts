import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { buildCatalog, type ExposedTool } from './catalog.js';
import { getAccounts, loadConfig, saveConfig, setStatus, type Config } from './config.js';
import { ChildPool } from './pool.js';
import type { Provider } from './provider.js';
import { Router } from './router.js';
import { secretKey, type SecretStore } from './secrets.js';
import { cacheDir } from './paths.js';
import { MANAGEMENT_TOOLS, callManagementTool, isManagementTool } from '../management/tools.js';

const REFRESH_MARGIN_MS = 5 * 60_000;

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

  const pool = new ChildPool(
    async (service, alias) => {
      const account = getAccounts(cfg, service).find((a) => a.alias === alias);
      const p = provider(service);
      if (!account || !p) throw new Error(`Conta "${alias}" não encontrada em ${service}.`);
      const secret = await store.get(secretKey(service, alias));
      if (!secret) throw new Error(`Credenciais da conta "${alias}" não encontradas. Reconecte com allmymcp_connect.`);
      return p.childSpec(account, secret, cfg);
    },
    { idleMs: opts.idleMs },
  );

  const cachePath = (service: string) => join(cacheDir(), `${service}-tools.json`);

  interface ToolsCache { builtFromReadOnly: boolean; tools: Tool[] }

  async function serviceTools(service: string): Promise<Tool[]> {
    const active = getAccounts(cfg, service).filter((a) => a.status !== 'pending');
    const writable = active.filter((a) => !a.readOnly);
    try {
      const cached = JSON.parse(await readFile(cachePath(service), 'utf8')) as Partial<ToolsCache>;
      if (Array.isArray(cached.tools) && !(cached.builtFromReadOnly && writable.length > 0)) return cached.tools;
    } catch { /* sem cache ou cache inválido */ }
    const def = cfg.defaults[service];
    const pick = (list: typeof active) => list.find((a) => a.alias === def) ?? [...list].sort((a, b) => a.alias.localeCompare(b.alias))[0];
    const account = (writable.length ? pick(writable) : pick(active))!;
    const tools = (await pool.get(service, account.alias)).tools();
    await mkdir(cacheDir(), { recursive: true });
    const entry: ToolsCache = { builtFromReadOnly: account.readOnly, tools };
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
        const tools = await serviceTools(p.id);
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
    { name: 'allmymcp', version: '0.1.0' },
    { capabilities: { tools: { listChanged: true } } },
  );

  let chain: Promise<unknown> = Promise.resolve();
  function update(f: (c: Config) => Config): Promise<void> {
    const run = chain.then(async () => {
      const next = f(cfg);
      await saveConfig(next);
      const prev = cfg;
      cfg = next;
      // Restart pooled children of accounts that were removed or changed status, so the next call uses fresh secrets.
      for (const a of prev.accounts) {
        const now = next.accounts.find((x) => x.service === a.service && x.alias === a.alias);
        if (!now || now.status !== a.status) await pool.restart(a.service, a.alias);
      }
      catalog = await computeCatalog();
      const s = sign(catalog);
      if (s !== signature) {
        signature = s;
        await server.sendToolListChanged().catch(() => {}); // sem transporte conectado ainda
      }
    });
    chain = run.catch(() => {});
    return run;
  }

  const ready = (async () => {
    cfg = await loadConfig();
    catalog = await computeCatalog();
    signature = sign(catalog);
  })();
  ready.catch(() => {}); // o erro aparece nos handlers

  const refreshing = new Map<string, Promise<void>>();

  function refreshIfNeeded(service: string, alias: string): Promise<void> {
    const key = secretKey(service, alias);
    const running = refreshing.get(key);
    if (running) return running;
    const p = provider(service);
    const run = (async () => {
      const secret = await store.get(key);
      if (!p?.refresh || !secret?.expiresAt || secret.expiresAt - Date.now() >= REFRESH_MARGIN_MS) return;
      try {
        await store.set(key, await p.refresh(secret));
        await pool.restart(service, alias);
      } catch (e) {
        await pool.restart(service, alias).catch(() => {});
        await update((c) => setStatus(c, service, alias, 'needs_reconnect')).catch(() => {});
        throw e;
      }
    })().finally(() => { refreshing.delete(key); });
    refreshing.set(key, run);
    return run;
  }

  const router = new Router({
    pool,
    getConfig: () => cfg,
    update,
    catalog: () => catalog,
    displayName: (service) => provider(service)?.displayName ?? service,
    services: () => providers.map((p) => p.id),
    refreshIfNeeded,
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await ready;
    return { tools: [...MANAGEMENT_TOOLS, ...catalog.map((t) => t.tool)] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    await ready;
    const { name, arguments: args = {} } = req.params;
    if (isManagementTool(name)) {
      return callManagementTool(name, args, { providers, store, pool, getConfig: () => cfg, update });
    }
    return router.call(name, args);
  });

  return {
    server,
    async close() {
      await ready.catch(() => {});
      await chain;
      await pool.closeAll();
    },
  };
}
