import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KEYCHAIN_SERVICE } from './local-service-settings.generated.js';

export {
  KEYCHAIN_SERVICE,
  LOCAL_ACCESS_ITEM,
} from './local-service-settings.generated.js';
const SLOT_SERVICE = 'com.accomplice.service.slots';

export const slackSecretPrefix = 'slack-private.';
export const isPrivateSecretRef = (name: string): boolean =>
  name.toLowerCase().startsWith(slackSecretPrefix);

export interface SecretStore {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  has(name: string): Promise<boolean>;
}

export class MemorySecretStore implements SecretStore {
  readonly #items = new Map<string, string>();

  async get(name: string) {
    return this.#items.get(name);
  }
  async set(name: string, value: string) {
    this.#items.set(name, value);
  }
  async delete(name: string) {
    this.#items.delete(name);
  }
  async has(name: string) {
    return this.#items.has(name);
  }
}

type KeychainOperation = 'get' | 'set' | 'delete' | 'has';

export class KeychainSecretStore implements SecretStore {
  #slotGuard?: string;

  constructor() {
    if (process.platform !== 'darwin')
      throw new Error('Keychain requires macOS');
  }

  static privateSlots(guardFile: string): SecretStore {
    const backend = new KeychainSecretStore();
    backend.#slotGuard = guardFile;
    return backend;
  }

  async #run(
    operation: KeychainOperation,
    name: string,
    value?: string,
  ): Promise<Buffer | undefined> {
    const executable = fileURLToPath(
      new URL('./keychain-helper', import.meta.url),
    );
    const staging = this.#slotGuard !== undefined && operation === 'set';
    const retiring = this.#slotGuard !== undefined && operation === 'delete';
    const args = [
      staging ? 'stage' : retiring ? 'retire' : operation,
      this.#slotGuard === undefined ? KEYCHAIN_SERVICE : SLOT_SERVICE,
      name,
    ];
    if (this.#slotGuard !== undefined && (staging || retiring))
      args.push(this.#slotGuard);
    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        // A stage must be able to settle under its fence if launchd reaps the
        // service's process group or the request reaches its deadline.
        detached: staging,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let failed = false;
      let ready = false;
      const chunks: Buffer[] = [];
      const timeout = setTimeout(() => {
        failed = true;
        // Once bytes have been sent, killing the helper could release its
        // fence while Security.framework is still committing the write.
        if (!staging || !ready) child.kill('SIGKILL');
        child.unref();
        child.stdin.destroy();
        child.stdout.destroy();
        reject(new Error('Keychain operation timed out'));
      }, 10_000);
      child.stdout.on('data', (chunk: Buffer) => {
        if (!staging) {
          chunks.push(chunk);
        } else if (!ready && !failed && chunk.length === 1 && chunk[0] === 1) {
          ready = true;
          // Keep the request deadline, but let a timed-out helper settle
          // on its own. Without a successful return its slot cannot activate.
          child.stdin.end(value);
        }
      });
      child.stdin.on('error', () => {
        if (value !== undefined) failed = true;
      });
      child.on('error', () => {
        failed = true;
      });
      child.on('close', (code) => {
        clearTimeout(timeout);
        if (!failed && code === 0 && (!staging || ready))
          resolve(Buffer.concat(chunks));
        else if (!failed && code === 3 && operation !== 'set')
          resolve(undefined);
        else reject(new Error('Keychain operation failed'));
      });
      if (!staging) child.stdin.end(value);
    });
  }

  async get(name: string) {
    return (await this.#run('get', name))?.toString('utf8');
  }
  async set(name: string, value: string) {
    await this.#run('set', name, value);
  }
  async delete(name: string) {
    await this.#run('delete', name);
  }
  async has(name: string) {
    return (await this.#run('has', name)) !== undefined;
  }
}
