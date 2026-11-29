import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const KEYCHAIN_SERVICE = 'com.accomplice.service';
export const LOCAL_ACCESS_ITEM = 'local-access';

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
  constructor() {
    if (process.platform !== 'darwin')
      throw new Error('Keychain requires macOS');
  }

  async #run(
    operation: KeychainOperation,
    name: string,
    value?: string,
  ): Promise<Buffer | undefined> {
    const executable = fileURLToPath(
      new URL('./keychain-helper', import.meta.url),
    );
    return new Promise((resolve, reject) => {
      const child = spawn(executable, [operation, KEYCHAIN_SERVICE, name], {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const failed = () => reject(new Error('Keychain operation failed'));
      const chunks: Buffer[] = [];
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
      child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.stdin.on('error', failed);
      child.on('error', failed);
      child.on('close', (code) => {
        clearTimeout(timeout);
        if (code === 0) resolve(Buffer.concat(chunks));
        else if (code === 3 && operation !== 'set') resolve(undefined);
        else failed();
      });
      child.stdin.end(value);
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
