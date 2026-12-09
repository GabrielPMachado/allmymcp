#!/usr/bin/env node
import { Command } from 'commander';
import password from '@inquirer/password';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  loadConfig,
  removeAccount,
  saveConfig,
  setDefault,
  type Config,
} from '../core/config.js';
import { createServer } from '../core/server.js';
import {
  createSecretStore,
  defaultKeychain,
  dynamicSecretStore,
  secretKey,
  type SecretStore,
  type StoredSecret,
} from '../core/secrets.js';
import { checkSecret, finishAddGithub, planAddGithub } from './add.js';
import { formatAccounts } from '../management/tools.js';
import { allProviders } from '../providers/index.js';
import { githubClientIdRo, githubClientIdRw } from '../providers/github/app.js';
import { pollForToken, requestDeviceCode } from '../providers/github/auth.js';
import { ensureGithubBinary } from '../providers/github/binary.js';
import { VERSION } from '../version.js';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

class CliError extends Error {}

const openStore = (cfg: Config): Promise<SecretStore> =>
  createSecretStore({ allowFileSecrets: cfg.allowFileSecrets, keychain: defaultKeychain() });

function guarded<A extends unknown[]>(fn: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      process.stderr.write(`Erro: ${errMsg(e)}\n`);
      process.exit(1);
    }
  };
}

// Nada além do protocolo MCP pode ir para o stdout aqui: diagnósticos vão para o stderr.
async function serve(): Promise<void> {
  await loadConfig(); // config inválida: falha já na partida
  // resolvido a cada operação: um `doctor --allow-file-secrets` posterior vale sem reiniciar o servidor
  const store = dynamicSecretStore({
    allowFileSecrets: async () => (await loadConfig()).allowFileSecrets,
    keychain: defaultKeychain(),
  });
  const app = createServer({ providers: allProviders(), store });
  const transport = new StdioServerTransport();
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await app.close();
      await app.server.close();
    } finally {
      process.exit(0);
    }
  };
  transport.onclose = () => void shutdown();
  process.stdin.on('close', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  await app.server.connect(transport);
  process.stderr.write('allmymcp: servidor MCP iniciado (stdio).\n');
}

async function deviceFlowSecret(alias: string, readOnly: boolean): Promise<StoredSecret> {
  const clientId = readOnly ? githubClientIdRo() : githubClientIdRw();
  if (!clientId) {
    throw new CliError(
      `O login por código do GitHub ainda não está configurado nesta instalação. Use: npx -y allmymcp add github ${alias} --pat`,
    );
  }
  const code = await requestDeviceCode(clientId);
  console.log(`Abra ${code.verificationUri} e digite o código ${code.userCode}`);
  console.log('Aguardando a autorização no GitHub...');
  return pollForToken(clientId, code.deviceCode, code.interval, fetch, undefined, code.expiresIn);
}

async function addGithub(alias: string, opts: { readOnly?: boolean; pat?: boolean }): Promise<void> {
  const { readOnly, notice } = await planAddGithub(alias, opts.readOnly === true);
  if (notice) process.stderr.write(`${notice}\n`);
  let secret: StoredSecret;
  if (opts.pat) {
    const token = (await password({ message: 'Cole o token de acesso pessoal (PAT) do GitHub:', mask: '*' })).trim();
    if (!token) throw new CliError('Nenhum token informado.');
    secret = { kind: 'pat', accessToken: token };
  } else {
    secret = await deviceFlowSecret(alias, readOnly);
  }
  const store = await openStore(await loadConfig());
  const r = await finishAddGithub({ alias, readOnly, secret, store });
  console.log(`Conta "${alias}" conectada ao GitHub como @${r.login}${r.readOnly ? ' (só leitura)' : ''}.`);
}

async function doctor(opts: { allowFileSecrets?: boolean }): Promise<void> {
  let failed = false;
  const line = (ok: boolean, text: string) => {
    if (!ok) failed = true;
    console.log(`${ok ? '✔' : '✖'} ${text}`);
  };

  let cfg = await loadConfig();
  if (opts.allowFileSecrets) {
    cfg = { ...cfg, allowFileSecrets: true };
    await saveConfig(cfg);
    line(true, 'Segredos em arquivo (permissão 0600) permitidos quando não houver cofre do sistema.');
  }

  const major = Number(process.versions.node.split('.')[0]);
  line(major >= 20, major >= 20 ? `Node ${process.versions.node}` : `Node ${process.versions.node} (é necessário Node 20 ou superior)`);

  const keychainOk = await defaultKeychain().available();
  if (keychainOk) line(true, 'Cofre de segredos do sistema disponível.');
  else if (cfg.allowFileSecrets) line(true, 'Cofre do sistema indisponível; os segredos ficam em secrets.json (permissão 0600).');
  else line(false, 'Nenhum cofre de segredos disponível. Execute: npx -y allmymcp doctor --allow-file-secrets');

  let wouldDownload = false;
  try {
    const bin = await ensureGithubBinary({
      fetchImpl: (async () => {
        wouldDownload = true;
        throw new Error('download desativado no doctor');
      }) as typeof fetch,
    });
    line(true, `github-mcp-server: ${bin}`);
  } catch (e) {
    if (wouldDownload) line(true, 'github-mcp-server: será baixado no primeiro uso.');
    else line(false, `github-mcp-server: ${errMsg(e)}`);
  }

  const store = await openStore(cfg);
  for (const a of cfg.accounts) {
    const label = `${a.service}/${a.alias}`;
    try {
      const secret = await store.get(secretKey(a.service, a.alias));
      if (!secret) {
        line(false, `${label}: credenciais não encontradas. Reconecte com: npx -y allmymcp add ${a.service} ${a.alias}`);
        continue;
      }
      const r = await checkSecret(secret, label, a.alias);
      line(r.ok, r.text);
    } catch (e) {
      line(false, `${label}: ${errMsg(e)}`);
    }
  }
  if (failed) process.exitCode = 1;
}

const program = new Command();
program.name('allmymcp').description('All your accounts, one MCP.').version(VERSION);

program.command('serve').description('Inicia o servidor MCP (stdio); é o comando usado no .mcp.json.').action(guarded(serve));

const add = program.command('add').description('Conecta uma conta.');
add
  .command('github <alias>')
  .description('Conecta uma conta do GitHub (login por código ou --pat).')
  .option('--read-only', 'a conta só poderá ler dados')
  .option('--pat', 'usa um token de acesso pessoal, digitado num prompt oculto')
  .action(guarded(addGithub));

program
  .command('list')
  .description('Lista as contas conectadas.')
  .action(guarded(async () => console.log(formatAccounts(await loadConfig()))));

program
  .command('remove <service> <alias>')
  .description('Remove uma conta e apaga o segredo guardado.')
  .action(
    guarded(async (service: string, alias: string) => {
      const cfg = await loadConfig();
      await saveConfig(removeAccount(cfg, service, alias));
      await (await openStore(cfg)).delete(secretKey(service, alias));
      console.log(`Conta "${alias}" removida de ${service}.`);
    }),
  );

program
  .command('default <service> <alias>')
  .description('Define a conta padrão de um serviço.')
  .action(
    guarded(async (service: string, alias: string) => {
      await saveConfig(setDefault(await loadConfig(), service, alias));
      console.log(`Conta "${alias}" agora é a padrão em ${service}.`);
    }),
  );

program
  .command('doctor')
  .description('Verifica o Node, o cofre de segredos, o github-mcp-server e as contas.')
  .option('--allow-file-secrets', 'permite guardar segredos em arquivo (0600) quando não há cofre do sistema')
  .action(guarded(doctor));

if (process.argv.length <= 2) {
  if (process.stdin.isTTY) program.outputHelp();
  else await guarded(serve)();
} else {
  await program.parseAsync(process.argv);
}
