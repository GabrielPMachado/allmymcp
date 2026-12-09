// IDs dos dois GitHub Apps (leitura e escrita / só leitura). Preenchidos pelo mantenedor
// depois de registrar os apps; a variável de ambiente sempre tem prioridade.
export const githubClientIdRw = (): string => process.env.ALLMYMCP_GITHUB_CLIENT_ID_RW || '';
export const githubClientIdRo = (): string => process.env.ALLMYMCP_GITHUB_CLIENT_ID_RO || '';
