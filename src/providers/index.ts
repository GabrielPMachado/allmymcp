import type { Provider } from '../core/provider.js';
import { githubProvider } from './github/provider.js';

export function allProviders(): Provider[] {
  return [githubProvider];
}
