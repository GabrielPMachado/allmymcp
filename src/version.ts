// Versão do pacote: o tsup/esbuild embute só este campo do package.json no bundle (funciona no dist e no .mcpb).
import { version } from '../package.json';

export const VERSION: string = version;
