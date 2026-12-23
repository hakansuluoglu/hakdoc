import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SecretValue } from '../agent/config.ts';

const MIN_ENV_TOKEN_LENGTH = 16;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * The bearer token an outside agent presents at the MCP endpoint. Either fixed by the environment
 * (`HAKDOC_MCP_TOKEN`), or minted once and kept in the data directory, readable by the owner only.
 */
export class McpToken {
  readonly source: 'env' | 'file';
  private readonly file: string;
  private value: string | null;
  private loading: Promise<string> | null = null;

  constructor(dataDir: string, fromEnv?: SecretValue) {
    this.file = path.join(dataDir, 'mcp-token');
    const fixed = fromEnv?.reveal().trim() ?? '';
    // The characters a bearer token may consist of (RFC 6750). Anything else could not be sent in
    // the header as it is, or would break the command line the owner copies.
    const usable = fixed.length >= MIN_ENV_TOKEN_LENGTH && /^[A-Za-z0-9._~+/-]+=*$/.test(fixed);
    if (fixed !== '' && !usable) {
      // A guessable or unusable token would be worse than a minted one; say so without printing it.
      console.warn(
        `[hakdoc] HAKDOC_MCP_TOKEN is ignored (it must be at least ${MIN_ENV_TOKEN_LENGTH} characters of letters, digits and - . _ ~ + /); a random token is used instead`,
      );
    }
    this.source = usable ? 'env' : 'file';
    this.value = usable ? fixed : null;
  }

  /** The token in force, minting and storing one on first use. */
  async current(): Promise<string> {
    if (this.value !== null) return this.value;
    this.loading ??= (async () => {
      try {
        const stored = (await fs.readFile(this.file, 'utf8')).trim();
        if (stored.length >= 32) return stored;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      return this.mint();
    })();
    try {
      this.value = await this.loading;
    } finally {
      this.loading = null;
    }
    return this.value;
  }

  /** Replace the token; every client configured with the old one is locked out at once. */
  async rotate(): Promise<string> {
    if (this.source === 'env') throw new Error('token is fixed by the environment');
    this.value = await this.mint();
    return this.value;
  }

  /**
   * Whether `presented` is the token. The digests are compared, in constant time: comparing the
   * strings themselves would leak how many leading characters matched, and their length.
   */
  async matches(presented: string): Promise<boolean> {
    return timingSafeEqual(digest(presented), digest(await this.current()));
  }

  private async mint(): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const temp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(temp, token + '\n', { mode: 0o600 });
    await fs.rename(temp, this.file);
    return token;
  }
}
