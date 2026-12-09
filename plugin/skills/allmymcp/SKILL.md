---
name: allmymcp
description: Use when the user mentions an account, an account alias, "another account" / "outra conta" / "minha conta de trabalho", or wants to connect, list, switch or remove accounts of a service such as GitHub. Teaches how to use the `account` parameter of allmymcp tools. / Use quando o pedido citar uma conta, um apelido de conta, "outra conta", ou pedir para conectar, listar, trocar ou remover contas de um serviço como o GitHub.
---

# AllMyMCP: several accounts, one MCP / várias contas, um MCP

Service tools are named `<service>_<tool>` (e.g. `github_create_issue`) and take an optional `account` parameter (an alias). If the tool already has its own `account` field, use `allmymcp_account` instead.
As ferramentas de serviço se chamam `<serviço>_<ferramenta>` (ex.: `github_create_issue`) e aceitam o parâmetro opcional `account` (um apelido). Se a ferramenta já tiver um campo `account` próprio, use `allmymcp_account`.

## Rules / Regras

1. **User names an account -> pass `account`.** If the request mentions an account or alias ("on my work account"), set `account` to that alias.
   **Usuário cita uma conta -> passe `account`.** Se o pedido citar uma conta ou apelido ("na conta do trabalho"), use esse apelido em `account`.

2. **No account named -> leave `account` empty and tell the user which account was used.** The result ends with `(conta usada: <alias>)`; relay it.
   **Nenhuma conta citada -> deixe `account` vazio e diga ao usuário qual conta foi usada.** O resultado termina com `(conta usada: <alias>)`; repasse essa informação.

3. **Write actions with no account named -> check first, ask if ambiguous.** Creating issues, commenting, pushing, merging, etc. Before the write, call `allmymcp_list_accounts` (it shows `escrita` vs `só leitura` per account); if more than one account of that service is writable, ask which one. Never write with the default by guessing. Read-only accounts block write tools.
   **Escrita sem conta citada -> verifique antes, pergunte se houver dúvida.** Criar issue, comentar, fazer push, merge etc. Antes da escrita, chame `allmymcp_list_accounts` (mostra `escrita` ou `só leitura` em cada conta); se houver mais de uma conta com escrita nesse serviço, pergunte qual usar. Nunca escreva com a padrão por palpite. Contas só leitura bloqueiam ferramentas de escrita.

4. **Connecting an account -> use `allmymcp_connect({service, alias, read_only?})`** and show the user the code and the URL it returns. **Never ask the user to paste a token in chat.** If it returns an explanation instead of a code/URL (e.g. GitHub device login not configured), relay that message to the user as-is. For a manual token, tell them to run in the terminal: `npx -y allmymcp add github <alias> --pat`. After the user says they authorized, call `allmymcp_list_accounts`: if it shows a line `<service> · <alias> · falhou: <reason>`, relay the reason and suggest trying `allmymcp_connect` again or running `npx -y allmymcp add github <alias> --pat`.
   **Conectar uma conta -> use `allmymcp_connect({service, alias, read_only?})`** e mostre o código e a URL retornados. **Nunca peça token no chat.** Se retornar uma explicação em vez de código/URL (ex.: login do GitHub não configurado), repasse a mensagem ao usuário como está. Para token manual, indique no terminal: `npx -y allmymcp add github <alias> --pat`. Depois que o usuário disser que autorizou, chame `allmymcp_list_accounts`: se aparecer uma linha `<serviço> · <apelido> · falhou: <motivo>`, repasse o motivo e sugira tentar `allmymcp_connect` de novo ou rodar `npx -y allmymcp add github <alias> --pat`.

5. **Unsure which accounts exist -> call `allmymcp_list_accounts`.**
   **Em dúvida sobre quais contas existem -> chame `allmymcp_list_accounts`.**

6. **A tool says "precisa ser reconectada" -> offer `allmymcp_connect` for that alias** (same service and alias) so the user can reauthorize.
   **Uma ferramenta diz "precisa ser reconectada" -> ofereça `allmymcp_connect` para esse apelido** (mesmo serviço e apelido) para o usuário reautorizar.

## Management tools / Ferramentas de gestão

- `allmymcp_list_accounts`
- `allmymcp_connect({service, alias, read_only?})`
- `allmymcp_set_default({service, alias})`: change the default account / troca a conta padrão
- `allmymcp_remove({service, alias})`: remove an account / remove uma conta (confirm with the user first / confirme com o usuário antes)
