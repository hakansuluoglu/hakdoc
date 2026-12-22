import { ServerApi } from './api';

let current: ServerApi | null = null;

/**
 * The page's connection to the HakDoc server. Created on first use against the
 * page's own origin; tests install a stand-in with `setServerApi`.
 */
export function getServerApi(): ServerApi {
  current ??= new ServerApi('');
  return current;
}

export function setServerApi(api: ServerApi | null): void {
  current = api;
}
