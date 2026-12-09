# AllMyMCP

> **All your accounts, one MCP.** (Todas as suas contas, um só MCP.)

Português (Brasil) · [English](README.md)

O Claude só aceita uma conta por conector. O AllMyMCP é um servidor MCP local que deixa o Claude Code e o Claude Desktop usarem **várias contas do mesmo serviço ao mesmo tempo**, na mesma conversa. Na v0.1 o serviço é o GitHub: ele roda o servidor MCP oficial do GitHub uma vez por conta, atrás de um único proxy, e mostra cada ferramenta uma só vez, com um parâmetro opcional `account`.

Exemplo: "copia a issue #12 do repo da empresa para o meu repo pessoal". O Claude lê pela conta `trabalho` e escreve pela conta `pessoal`, sem trocar nada.

## O que é e o que não é

- **É** um processo local (stdio). Seus tokens ficam na sua máquina, no cofre do sistema, nunca num servidor nosso.
- **Não** aparece no seletor de repositórios nativo do Claude (ele não aceita extensões).
- **Não funciona** no claude.ai (web) nem no app de celular. Só no Claude Code e no Claude Desktop.
- **Somente github.com** na v0.1 (sem GitHub Enterprise Server / GHE.com por enquanto).

## Instalação

Escolha uma.

**1. Claude Code, um comando**

```bash
claude mcp add allmymcp -- npx -y allmymcp serve
```

**2. Plugin do Claude Code** (instala também uma skill que ensina o Claude a usar as contas)

```
/plugin marketplace add GabrielPMachado/allmymcp
/plugin install allmymcp@allmymcp
```

**3. Claude Desktop, com um clique:** baixe o arquivo `.mcpb` na página de [Releases](https://github.com/GabrielPMachado/allmymcp/releases) e abra.

Precisa do Node 20 ou superior.

### Install (for AI agents)

Se o usuário mandou o link deste repositório para você, rode exatamente:

```bash
claude mcp add allmymcp -- npx -y allmymcp serve
```

Ou, no Claude Code:

```
/plugin marketplace add GabrielPMachado/allmymcp
/plugin install allmymcp@allmymcp
```

Depois reinicie a sessão para o servidor carregar e chame a ferramenta `allmymcp_connect` com `service: "github"` e um `alias` (por exemplo `pessoal`) para conectar a primeira conta. Mostre ao usuário o código e a URL retornados. Nunca peça para colar token no chat.

## Conectando contas

**Pelo chat (recomendado).** Peça ao Claude: "conecta minha conta do GitHub como `pessoal`" (ou `trabalho`, só leitura). O Claude chama `allmymcp_connect`, que devolve um código e a URL `github.com/login/device`. Abra, digite o código e autorize. A conta passa a aparecer em `allmymcp_list_accounts`.

**Pelo terminal.** (Dica: `npm i -g allmymcp` instala o comando globalmente e dispensa o prefixo `npx -y`.)

```bash
npx -y allmymcp add github pessoal
npx -y allmymcp add github trabalho --read-only
npx -y allmymcp add github trabalho --pat      # cola um token de acesso pessoal num prompt oculto
```

Apelidos seguem `^[a-z0-9][a-z0-9-]{0,31}$` e são únicos por serviço. Outros comandos: `npx -y allmymcp list`, `npx -y allmymcp remove github trabalho`, `npx -y allmymcp default github pessoal`, `npx -y allmymcp doctor`. No chat: `allmymcp_list_accounts`, `allmymcp_set_default`, `allmymcp_remove`.

Se o login por código não estiver configurado na sua instalação (os client IDs dos GitHub Apps não foram definidos, veja o [guia dos mantenedores](docs/maintainers/github-apps.md)), `allmymcp_connect` e `npx -y allmymcp add github` mandam usar `--pat`. Você também pode definir `ALLMYMCP_GITHUB_CLIENT_ID_RW` e `ALLMYMCP_GITHUB_CLIENT_ID_RO`.

### Conta padrão

As ferramentas se chamam `<serviço>_<ferramenta>`, por exemplo `github_create_issue`, e aceitam `account` opcional. Com `account` vazio, usa-se a conta padrão (a primeira conectada; troque com `npx -y allmymcp default github <apelido>` ou `allmymcp_set_default`) e o resultado termina com uma linha assim:

```
(conta usada: pessoal)
```

para o Claude avisar qual conta usou. A skill do plugin também faz o Claude perguntar qual conta usar antes de uma escrita quando há mais de uma conta com escrita.

### Contas só leitura

Uma conta conectada com `--read-only` (ou `read_only: true` no `allmymcp_connect`) não consegue escrever, em três camadas: o servidor do GitHub sobe com `--read-only`; o AllMyMCP só libera ferramentas com a anotação `readOnlyHint: true` (ferramenta sem anotação conta como escrita); e o login por código usa um GitHub App separado, só leitura, então o próprio token não escreve. PAT não tem modo só leitura: com `--pat` a proteção vem das duas primeiras camadas mais as permissões que você deu ao token, então crie-o só com leitura.

### `npx -y allmymcp doctor`

Verifica o Node, o cofre de segredos, o binário `github-mcp-server` e as credenciais de cada conta. Sai com código 1 se algo falhar.

## Solução de problemas

- **Os repositórios de uma organização não aparecem.** Se você conectou pelo login por código (o GitHub App do AllMyMCP), a organização provavelmente exige aprovação de apps. Peça a um dono da organização para aprovar o GitHub App do AllMyMCP, ou dispense o app: crie um **token de acesso pessoal fine-grained** (dono: a organização, com o acesso aos repositórios que você precisa) e rode `npx -y allmymcp add github <apelido> --pat`.
- **Linux sem cofre (headless, WSL, containers).** Por padrão o AllMyMCP recusa salvar segredos. Rode `npx -y allmymcp doctor --allow-file-secrets` para guardá-los em `secrets.json` com permissão `0600`.
- **"A conta ... precisa ser reconectada".** O token expirou ou foi revogado. Peça ao Claude para chamar `allmymcp_connect` de novo com o mesmo serviço e apelido (mantém a configuração de só leitura), ou rode `npx -y allmymcp remove github <apelido>` e depois `npx -y allmymcp add github <apelido>`.
- **Sem internet ou download do `github-mcp-server` bloqueado.** Instale-o você mesmo e defina `ALLMYMCP_GITHUB_MCP_BIN` com o caminho.
- Qualquer outra coisa: rode `npx -y allmymcp doctor`.

A configuração fica em `$XDG_CONFIG_HOME/allmymcp` ou `~/.config/allmymcp` (Linux/macOS), `%APPDATA%\allmymcp` (Windows).

## Segurança

- Os tokens ficam no cofre do sistema. O arquivo só existe se você autorizar com `--allow-file-secrets`.
- Token nunca é argumento de ferramenta nem é impresso. PAT só é digitado no terminal, num prompt oculto.
- A rede só é usada para o npm (o `npx` baixa o pacote `allmymcp`) e para o GitHub: a API e o login do GitHub, mais o download do binário oficial `github-mcp-server` nos GitHub Releases dele (versão fixada e checksum conferido).
- Os toolsets padrão do GitHub são `repos,issues,pull_requests,users`.

## Roadmap

- **v0.2:** painel local no navegador; Supabase, Vercel e Notion.
- **Depois:** Google (Gmail, Calendar), Discord, Slack.

## Contribuindo

Veja o [CONTRIBUTING.md](CONTRIBUTING.md). Mantenedores: [guia dos GitHub Apps](docs/maintainers/github-apps.md).

## Licença

MIT
