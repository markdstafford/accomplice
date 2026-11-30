import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  KEYCHAIN_SERVICE,
  KeychainSecretStore,
  LOCAL_ACCESS_ITEM,
} from '@accomplice/store';
import Sqlite from 'better-sqlite3';
import { canonicalDirectory } from '../settings.js';
import { expect, test } from 'vitest';
import {
  freePort,
  requester,
  serviceStateDeadlineMs,
  waitForHealth,
} from '../network.test-support.js';
import { waitFor } from '../wait-for.test-support.js';
import { LABEL } from './plist.js';

const cli = fileURLToPath(
  new URL('../../dist/launch-agent/cli.js', import.meta.url),
);
const entry = fileURLToPath(
  new URL('../../dist/development.js', import.meta.url),
);

function launchctl(...args: string[]) {
  return spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
}

// Use only in a disposable logged-in account (real launchd domain and login keychain).
test.skipIf(
  process.platform !== 'darwin' || process.env.ACCOMPLICE_TEST_GUI !== '1',
)(
  'real development agent keeps keychain and configuration through restart and obeys launchd policy',
  async () => {
    const { uid, homedir } = userInfo();
    const gui = `gui/${uid}`;
    const job = `${gui}/${LABEL}`;
    const plist = join(homedir, 'Library/LaunchAgents', `${LABEL}.plist`);
    const secrets = new KeychainSecretStore();
    const slots = KeychainSecretStore.privateSlots(
      join(canonicalDirectory(homedir), 'keychain-slots.lock'),
    );
    const present = launchctl('print', job);
    if (
      launchctl('print', gui).status !== 0 ||
      present.status === 0 ||
      !/Could not find service|No such process/i.test(present.stderr) ||
      existsSync(plist) ||
      (await secrets.has(LOCAL_ACCESS_ITEM))
    ) {
      throw new Error(
        'Use a disposable GUI account with no existing Accomplice agent or access item',
      );
    }
    const port = await freePort();
    const directory = mkdtempSync(join(tmpdir(), 'accomplice-gui-'));
    const name = `test-${randomBytes(8).toString('hex')}`;
    const database = join(directory, 'accomplice.sqlite');
    const allSlots = (): string[] => {
      if (!existsSync(database)) return [];
      const readonly = new Sqlite(database, { readonly: true });
      try {
        if (
          !readonly
            .prepare("SELECT 1 FROM sqlite_master WHERE name = 'secret_slots'")
            .get()
        )
          return [];
        return readonly
          .prepare('SELECT slot FROM secret_slots')
          .pluck()
          .all() as string[];
      } finally {
        readonly.close();
      }
    };
    const env = {
      ...process.env,
      // Keep Node's inherited color settings from adding warnings to stderr.
      FORCE_COLOR: undefined,
      ACCOMPLICE_PORT: String(port),
      ACCOMPLICE_DATA_DIR: directory,
      ACCOMPLICE_SECRET_STORE: 'keychain',
      ACCOMPLICE_LOG_LEVEL: 'trace',
    };
    const command = (action: string) =>
      spawnSync(process.execPath, [cli, action], { env, encoding: 'utf8' });
    const pid = () =>
      launchctl('print', job).stdout.match(/^\s+pid = (\d+)$/m)?.[1];
    const replaced = (original?: string) =>
      waitFor(
        () => {
          const current = pid();
          return current && current !== original ? current : undefined;
        },
        {
          deadlineMs: 25_000,
          intervalMs: 100,
          description: 'a new launchd process',
        },
      );
    try {
      expect(command('install').status).toBe(0);
      const pid1 = await replaced();
      const bearer = await waitFor(() => secrets.get(LOCAL_ACCESS_ITEM), {
        deadlineMs: serviceStateDeadlineMs,
        intervalMs: 100,
        description: 'the login Keychain access item',
      });
      const request = requester(port, bearer);
      await waitForHealth(request, 'ready');
      expect((await requester(port)('/health')).status).toBe(401);
      // Check that another keychain client can locate the same generic-password item.
      // Don't pass -g or -w: neither stdout nor stderr should contain a credential.
      expect(
        spawnSync(
          '/usr/bin/security',
          [
            'find-generic-password',
            '-s',
            KEYCHAIN_SERVICE,
            '-a',
            LOCAL_ACCESS_ITEM,
          ],
          { stdio: 'ignore' },
        ).status,
      ).toBe(0);

      const duplicate = spawnSync(process.execPath, [entry], {
        env,
        encoding: 'utf8',
        timeout: 4000,
      });
      expect(duplicate.status).toBe(2);
      expect(duplicate.stdout === '' && duplicate.stderr === '').toBe(true);
      expect(
        readFileSync(join(directory, 'service.log'), 'utf8').includes(
          'service already running',
        ),
      ).toBe(true);

      const secret = `synthetic-secret-${randomBytes(8).toString('hex')}`;
      const secretPath = `/v1/secrets/${name}`;
      await secrets.set(name, 'synthetic-legacy-value');
      expect((await request(secretPath)).json()).toEqual({
        name,
        present: true,
      });
      const identity = 'initial-secret';
      expect(
        (await request(secretPath, 'PUT', { value: secret }, identity)).json(),
      ).toEqual({ name, present: true });
      expect((await slots.get(allSlots()[0]!)) === secret).toBe(true);
      const value = { enabled: true, credential: { secretRef: name } };
      const namespace = '/v1/config/dev.test';
      const written = (
        await request(`${namespace}/one`, 'PUT', { value })
      ).json();
      expect(written).toMatchObject({ value, revision: 1 });

      expect(launchctl('kickstart', '-k', job).status).toBe(0);
      const pid2 = await replaced(pid1);
      await waitForHealth(request, 'ready');
      expect((await request(namespace)).json()).toEqual({
        namespace: 'dev.test',
        records: [written],
      });
      expect((await request(secretPath)).json()).toEqual({
        name,
        present: true,
      });
      const newer = `synthetic-newer-${randomBytes(8).toString('hex')}`;
      expect((await request(secretPath, 'PUT', { value: newer })).status).toBe(
        200,
      );
      expect(
        (await request(secretPath, 'PUT', { value: secret }, identity)).status,
      ).toBe(200);
      await waitFor(
        async () => {
          const active = allSlots();
          return active.length === 1 &&
            (await slots.get(active[0]!)) === newer &&
            !(await secrets.has(name))
            ? true
            : undefined;
        },
        {
          deadlineMs: 35_000,
          intervalMs: 100,
          description: 'retired slots to be collected',
        },
      );
      expect(readFileSync(database).includes(newer)).toBe(false);

      expect(launchctl('kill', 'SIGTERM', job).status).toBe(0);
      await waitFor(() => (pid() === undefined ? true : undefined), {
        deadlineMs: serviceStateDeadlineMs,
        intervalMs: 100,
        description: 'launchd to report the service stopped',
      });
      // Observe beyond launchd's usual throttle interval.
      await sleep(12_000);
      expect(pid()).toBeUndefined();
      expect(launchctl('print', job).status).toBe(0);

      expect(launchctl('kickstart', job).status).toBe(0);
      const pid3 = await replaced(pid2);
      await waitForHealth(request, 'ready');
      expect(launchctl('kill', 'SIGKILL', job).status).toBe(0);
      await replaced(pid3);
      await waitForHealth(request, 'ready');

      const logs = readFileSync(join(directory, 'service.log'), 'utf8');
      expect(
        logs.includes(secret) || logs.includes(newer) || logs.includes(bearer),
      ).toBe(false);
      expect(command('uninstall').status).toBe(0);
      expect(launchctl('print', job).status).not.toBe(0);
      expect(existsSync(plist)).toBe(false);
      expect(existsSync(join(directory, 'accomplice.sqlite'))).toBe(true);
      expect(await secrets.has(name)).toBe(false);
    } finally {
      expect(
        command('uninstall').status,
        'Could not clean up launch agent',
      ).toBe(0);
      for (const slot of allSlots()) await slots.delete(slot);
      await secrets.delete(name);
      await secrets.delete(LOCAL_ACCESS_ITEM);
      rmSync(directory, { recursive: true, force: true });
    }
  },
  180_000,
);
