import { homedir } from 'node:os';
import { join } from 'node:path';

export function configDir(): string {
  if (process.env.ALLMYMCP_HOME) return process.env.ALLMYMCP_HOME;
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'allmymcp');
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'allmymcp');
}

export function binDir(): string {
  return join(configDir(), 'bin');
}

export function cacheDir(): string {
  return join(configDir(), 'cache');
}
