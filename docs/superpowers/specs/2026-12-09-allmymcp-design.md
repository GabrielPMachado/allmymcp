# AllMyMCP — design

> *All your accounts, one MCP.* · Todas as suas contas, um só MCP.

> Nome escolhido pelo Demonity: **AllMyMCP** (pacote `allmymcp`, livre no npm e no GitHub em 2026-12-09).
> Data: 2026-12-09 · Autor: Demonity (Gabriel), com Claude

## 1. Intenção e motivo

Hoje o Claude só aceita **uma conta por conector**. Quem tem dois GitHubs (pessoal e trabalho), vários Gmails ou contas de clientes precisa desconectar e reconectar a cada troca. Existe um pedido aberto na Anthropic com centenas de pessoas querendo isso, e as alternativas atuais (por exemplo, a Composio) dependem de um serviço de terceiros que guarda os tokens.

O AllMyMCP é um projeto **open source, para a comunidade**, que deixa o Claude usar **várias contas do mesmo serviço ao mesmo tempo**, na mesma conversa. Tudo roda **localmente** na máquina de cada pessoa e ninguém precisa confiar seus dados a um servidor de outra pessoa.

**Exemplo de sucesso:** numa só conversa, a pessoa pede "copia a issue #12 do repo da empresa para o meu repo pessoal", e o Claude lê pela conta `trabalho` e escreve pela conta `pessoal`, sem nenhuma troca manual.

## 2. Público

- Quem tem vários e-mails e agendas (pessoal, faculdade, trabalho).
- Freelancers com contas de clientes no mesmo serviço.
- Devs com conta pessoal e conta do trabalho.
- A galera de bots e comunidades (Discord).

O público inclui **devs e leigos**, então a instalação precisa ter os dois caminhos (seção 7).

## 3. Objetivos, não-objetivos e anti-objetivos

**Objetivos**
- Várias contas por serviço, ativas ao mesmo tempo, cada uma com um apelido (`pessoal`, `trabalho`, `cliente-x`).
- Cada ferramenta aparece **uma vez só** para o Claude, com um parâmetro `account`.
- Conta padrão por serviço: quando o pedido não diz qual conta usar, o Claude usa a padrão **e avisa qual usou**.
- Contas **só leitura**: na conexão, a pessoa escolhe se a conta permite escrita.
- Instalação com um comando, pelo marketplace de plugins, pelo link do repo mandado ao Claude ou com um clique (`.mcpb`).
- Facilitar a comunidade a adicionar serviços novos, idealmente só com configuração.

**Não-objetivos (por enquanto)**
- Funcionar no claude.ai pela web ou no celular. O projeto roda só no Claude Code e no Claude Desktop.
- Aparecer no seletor de repositórios nativo do Claude, que não aceita extensões.
- Hospedar um serviço central.
- Configurar o `git push` local por conta (chaves SSH ou credential helper). Fica para uma versão futura.

**Anti-objetivos (seria um fracasso mesmo funcionando)**
- Guardar tokens de terceiros num servidor nosso.
- Tokens em texto puro em arquivo de configuração quando o sistema oferece um cofre (keychain).
- Escrever usando uma conta marcada como só leitura, por qualquer caminho.
- O Claude ficar com dezenas de ferramentas duplicadas (uma cópia por conta) e se confundir.
- Exigir do leigo que edite JSON na mão.

## 4. Abordagens consideradas

| | Abordagem | Prós | Contras |
|---|---|---|---|
| **A** | Servidor próprio, com módulos escritos à mão por serviço | Controle total, ferramentas enxutas | Muito código por serviço, cobertura pequena |
| **B** | **Distribuidor (proxy)** que abre o servidor MCP **oficial** de cada serviço uma vez por conta e mostra cada ferramenta uma vez, com `account` | Cobertura completa dos servidores oficiais, e serviço novo é quase só configuração | Depende de existir um servidor oficial utilizável |
| **C** | Assistente que só gera entradas duplicadas no `.mcp.json` | Trivial | Ferramentas duplicadas, sem conta padrão nem só-leitura |

**Escolha do Demonity: B como principal, A como reserva**, para serviços sem servidor oficial utilizável (por exemplo, Gmail/Google Calendar). C foi descartada porque contraria os objetivos.

## 5. Arquitetura

```
Claude Code / Desktop
        │  (stdio, um único servidor MCP: "allmymcp")
        ▼
┌──────────────────── AllMyMCP ─────────────────────┐
│  Router ── catálogo de ferramentas (+ account)   │
│    │                                             │
│    ├── Provider "github"  (tipo: proxy-stdio)    │
│    │     ├── filho: github-mcp-server [pessoal]  │
│    │     └── filho: github-mcp-server [trabalho] │
│    ├── Provider "supabase" (proxy-stdio)         │
│    ├── Provider "notion"   (proxy-remoto OAuth)  │
│    └── Provider "google"   (nativo, abordagem A) │
│                                                  │
│  Cofre de contas (keychain do sistema)           │
│  Config (~/.config/allmymcp/config.json)          │
└──────────────────────────────────────────────────┘
```

### 5.1 Tipos de provider

Cada serviço é um **provider** declarado num manifesto. Existem três tipos:

1. **`proxy-stdio`**: abre o servidor oficial local como processo filho, um por conta, passando o token daquela conta por variável de ambiente ou argumento.
   Exemplos: GitHub (`github-mcp-server`, token em `GITHUB_PERSONAL_ACCESS_TOKEN`, flag `--read-only`) e Supabase (`@supabase/mcp-server-supabase`, `--access-token`, `--read-only`).
2. **`proxy-remote`**: o AllMyMCP age como **cliente MCP** de um servidor oficial remoto (HTTP), fazendo um fluxo OAuth **por conta** e guardando os tokens de cada uma.
   Candidatos: Notion (o servidor local deles está sendo descontinuado e o recomendado é o remoto), Vercel e Supabase remoto.
   ⚠️ Antes de implementar, verificar se cada servidor remoto aceita clientes de terceiros (registro dinâmico de cliente OAuth). Se não aceitar, o serviço cai no tipo 1 ou 3.
3. **`native`** (abordagem A): ferramentas escritas no próprio AllMyMCP. Usado quando não existe servidor oficial utilizável (Google: Gmail e Calendar).

### 5.2 Catálogo e roteamento de ferramentas

- Na inicialização (ou ao adicionar uma conta), o AllMyMCP lista as ferramentas do **primeiro filho saudável** de cada provider e monta o catálogo.
- Cada ferramenta é exposta como `<servico>_<ferramenta original>`, por exemplo `github_create_issue`. O schema original ganha uma propriedade **opcional** `account` (enum com os apelidos conectados), e a descrição ganha uma linha dizendo qual é a conta padrão.
- Quando `account` vem vazio, o Router usa a conta padrão e **inclui no resultado** uma linha como "(conta usada: trabalho)", para o Claude poder avisar.
- O Router remove `account` dos argumentos e repassa a chamada ao filho daquela conta.
- Se as contas tiverem conjuntos de ferramentas diferentes (por exemplo, uma só leitura), o catálogo usa a **união**, e chamar uma ferramenta que não existe na conta escolhida retorna um erro claro.
- Os filhos sobem **sob demanda** (na primeira chamada para aquela conta) e são encerrados depois de um tempo ocioso, para não deixar 10 processos abertos à toa.
- Mudanças no catálogo geram a notificação `tools/list_changed` do MCP.

### 5.3 Só leitura (defesa em camadas)

1. **No servidor filho:** se o servidor oficial tem modo só leitura (`--read-only` no GitHub e no Supabase), o AllMyMCP liga esse modo para contas só leitura.
2. **No Router:** uma ferramenta só é liberada para uma conta só leitura se tiver a anotação MCP `readOnlyHint: true`. **Ferramenta sem anotação é tratada como escrita** e bloqueada.
3. **Escopo do token:** quando o serviço permite, o fluxo de conexão pede só permissões de leitura para contas só leitura. No GitHub isso é garantido pelo GitHub App (6.2). Em serviços cujo token não tem modo só leitura, a documentação avisa que a proteção vem só das camadas 1 e 2.

### 5.4 Ferramentas de gerenciamento (sempre disponíveis)

- `allmymcp_list_accounts`: lista as contas por serviço, com o apelido, se é a padrão, se é só leitura e o status da conexão.
- `allmymcp_connect(service, alias, read_only)`: inicia a conexão. No GitHub, usa o **device flow** e retorna o código e a URL `github.com/login/device`. Em serviços com OAuth no navegador, abre o navegador com callback em `localhost`. Em serviços com token pessoal, explica onde gerar o token e como colar (ver 6.2).
- `allmymcp_set_default(service, alias)`
- `allmymcp_remove(service, alias)`

Com isso, o leigo conecta contas **conversando com o Claude**, sem tocar em terminal nem em JSON.

## 6. Contas e segredos

### 6.1 Armazenamento
- **Configuração** (sem segredos): `~/.config/allmymcp/config.json` (no Windows, `%APPDATA%\allmymcp\config.json`), com serviços habilitados, apelidos, conta padrão, flag de só leitura e opções do provider (por exemplo, os toolsets do GitHub).
- **Segredos:** no cofre do sistema (Keychain no macOS, Credential Manager no Windows, Secret Service no Linux) via uma lib nativa mantida (por exemplo, `@napi-rs/keyring`).
- **Sem cofre** (Linux headless, WSL, containers). *Escolha do Claude para a v0.1:* o servidor roda em segundo plano, sem terminal, então não tem como pedir senha mestra. Por isso, os segredos vão para `~/.config/allmymcp/secrets.json` com permissão `0600` (só o dono lê), **apenas se a pessoa aceitar explicitamente** via `allmymcp doctor --allow-file-secrets`. Sem isso, o AllMyMCP recusa salvar e explica o motivo. Arquivo criptografado com senha mestra fica para depois.

### 6.2 Conexão por serviço
- **GitHub (v1):** **device flow** com um **GitHub App** do projeto, registrado na conta do mantenedor (o client ID vai público no código). *Escolha do Claude:* GitHub App em vez de OAuth App, porque:
  - tem permissões finas, então uma conta só leitura recebe um token que **realmente** não consegue escrever (o escopo `repo` de OAuth App sempre permite escrita);
  - é instalado por organização, com acesso por repo, o que é melhor para contas de trabalho e de clientes;
  - o custo é que os tokens de usuário expiram: o AllMyMCP guarda o refresh token, renova antes de expirar e **reinicia o processo filho** daquela conta com o token novo.

  Organizações que exigem aprovação de apps: o `allmymcp_connect` detecta o erro de acesso e explica que é preciso pedir ao admin ou usar um **PAT fine-grained** colado, que segue como alternativa sempre disponível.
- **GitHub Enterprise Server / GHE.com:** fora da v0.1. O modelo de conta já guarda um campo `host` (padrão `github.com`) para não quebrar no futuro, e o README avisa que só o github.com é suportado.
- **Supabase, Vercel e Notion (depois):** token pessoal ou OAuth remoto, conforme o 5.1.
- **Google (depois):** cada pessoa cria o próprio OAuth client do tipo "app de computador" no Google Cloud, porque os escopos do Gmail são restritos e um app compartilhado exigiria verificação. Um assistente (`allmymcp setup google`) guia passo a passo e testa as credenciais.

> **Segurança de entrada de token pelo chat:** colar um token na conversa faz ele passar pelo histórico do Claude. Por isso, tokens pessoais devem ser colados num **prompt local** (no terminal, pela CLI, ou numa página `localhost` aberta pelo `allmymcp_connect`), e nunca como argumento de ferramenta. O device flow e o OAuth não têm esse problema.

## 7. Distribuição e instalação

Para devs:
- `claude mcp add allmymcp -- npx -y <pacote>`
- `/plugin marketplace add <user>/<repo>` e depois `/plugin install allmymcp@<repo>`. O plugin traz o servidor (`.mcp.json`) e uma **skill** que ensina o Claude a usar `account`, a avisar qual conta usou e a perguntar quando a escrita for ambígua entre contas.
- README com uma seção "Instalação (para agentes)" contendo os comandos exatos, para quem mandar o link do repo ao Claude.

Para leigos:
- Arquivo **`.mcpb`** (extensão do Claude Desktop) em cada Release do GitHub: download, dois cliques, instalado.
- Conexão de contas pela conversa (5.4).

CLI (também usada pelos devs): `allmymcp add <service>`, `allmymcp list`, `allmymcp remove`, `allmymcp setup google`, `allmymcp doctor` (diagnóstico).

**Dependência externa no GitHub:** o `github-mcp-server` oficial é um binário em Go, distribuído via Docker ou nos Releases. Para não exigir Docker, o AllMyMCP **baixa o binário oficial da plataforma** nos Releases do `github/github-mcp-server`, com a versão fixada, conferência de checksum e cache em `~/.config/allmymcp/bin`. Se a pessoa já tiver Docker ou o binário no PATH, pode usar o dela.

## 8. Fases

- **v0.1 — Base + GitHub:** Router, cofre, config, ferramentas de gerenciamento, provider `proxy-stdio`, GitHub com device flow e PAT, só leitura, conta padrão, CLI, plugin com skill, `.mcpb`, README em pt-BR e en.
  *Decisão do Demonity:* para leigos, na v0.1 basta o login por código (device flow) feito pelo chat. Colar token manual (PAT) fica **só pela CLI** no terminal. A página local para colar tokens fica para uma versão futura.
- **v0.2:** **painel local no navegador** (`allmymcp ui`, em `localhost`) para ver e gerenciar as contas (status, padrão, só leitura, conectar e remover), com o campo seguro para colar tokens manuais (*decisão do Claude, delegada pelo Demonity em 2026-12-09*); cartões interativos no chat (MCP Apps) ficam como extra posterior. Também na v0.2: Supabase (`proxy-stdio`) e Vercel/Notion (`proxy-remote`, se 5.1 se confirmar).
- **v0.3:** Google (Gmail e Calendar, `native`), com o assistente de setup.
- **Depois:** Discord e Slack (propostas do Claude, a confirmar), Stripe, configuração de `git push` por conta e uma página visual para gerenciar contas.

## 9. Decisões técnicas (escolhas do Claude, sujeitas a revisão)

- TypeScript, Node 20+, `@modelcontextprotocol/sdk` (servidor para o Claude e cliente para os filhos).
- Publicação no npm, instalação via `npx`.
- Licença MIT.
- Monorepo simples: `src/core` (router, cofre, config), `src/providers/<servico>`, `src/cli`, `plugin/` (manifest, `.mcp.json`, skill), `mcpb/`.
- Testes: um servidor MCP falso como filho, para testar roteamento, conta padrão, só leitura e o ciclo de vida dos filhos sem rede.
- Contribuição: cada provider é um manifesto (para os tipos proxy) ou um módulo (para o `native`), com um guia `CONTRIBUTING.md`.

## 10. Riscos e pontos em aberto

- **Servidores remotos e OAuth de terceiros:** é preciso verificar serviço por serviço se o AllMyMCP pode ser cliente.
- **Ferramentas demais:** o GitHub oficial tem dezenas de ferramentas. O AllMyMCP liga, por padrão, só um subconjunto de toolsets (repos, issues, pull_requests, users), e a pessoa pode ampliar.
- **Anotações `readOnlyHint` ausentes ou erradas** em servidores de terceiros: por isso a ferramenta sem anotação conta como escrita, e o modo só leitura nativo do servidor tem prioridade.
- **Nome:** AllMyMCP estava livre em 2026-12-09. Vale reservar o pacote no npm e a organização/repo no GitHub logo, antes que alguém pegue.
- **Linux sem cofre:** a alternativa com arquivo criptografado precisa de uma boa experiência.
