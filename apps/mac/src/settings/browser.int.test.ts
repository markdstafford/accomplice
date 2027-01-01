import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  chromium,
  type Browser,
  type Locator,
  type Page,
} from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { createSettingsFixture } from './fixture.test-support.js';
import type { createLiveViewsFixture } from './live-views.test-support.js';

declare global {
  interface Window {
    viewFixture: ReturnType<typeof createLiveViewsFixture>;
    updateFixture: ReturnType<typeof createSettingsFixture>['updateFixture'];
  }
}

const mac = fileURLToPath(new URL('../../', import.meta.url));
const entry = 'src/settings/browser.test-support.html';
// Use a trustworthy browser origin so crypto.randomUUID is available.
const origin = 'http://127.0.0.1:43128';
const assets = new Map<string, string | Buffer>();
const axe = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
let browser: Browser;

beforeAll(async () => {
  // Intercept a real Vite build in Chromium. An actual service or TCP listener
  // is not needed, and the fixture HTML is never an app build entry.
  const bundles = await build({
    root: mac,
    logLevel: 'silent',
    build: {
      write: false,
      rollupOptions: {
        input: fileURLToPath(
          new URL('./browser.test-support.html', import.meta.url),
        ),
      },
    },
  });
  for (const bundle of Array.isArray(bundles) ? bundles : [bundles]) {
    if (!('output' in bundle)) throw new Error('Expected a Vite bundle');
    for (const output of bundle.output) {
      const source = output.type === 'chunk' ? output.code : output.source;
      assets.set(
        '/' + output.fileName,
        typeof source === 'string' ? source : Buffer.from(source),
      );
    }
  }
  browser = await chromium.launch();
}, 30_000);

afterAll(async () => browser?.close());

async function open(
  page: Page,
  scheme: string,
  density: string,
  font: string,
  extra: Record<string, string> = {},
) {
  await page.route(origin + '/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = assets.get(path);
    if (!body) return route.fulfill({ status: 404 });
    const extension = path.split('.').at(-1);
    const contentType =
      extension === 'html'
        ? 'text/html'
        : extension === 'css'
          ? 'text/css'
          : extension === 'woff2'
            ? 'font/woff2'
            : 'text/javascript';
    return route.fulfill({ body, contentType });
  });
  const query = new URLSearchParams({
    scheme,
    density,
    font,
    // The AI tests open its page directly and let saves through.
    ...(extra.show ? {} : { holdSaves: '1' }),
    ...extra,
  });
  await page.goto(origin + '/' + entry + '?' + query);
  await page
    .getByRole('heading', {
      name: extra.firstRun
        ? 'Get started › Welcome'
        : // The page opens there by itself, and may leave To do unseen.
          extra.show
          ? 'Settings › ' + extra.show
          : 'To do',
      exact: true,
      // A question that is already open hides the page behind it.
      includeHidden: !!extra.show,
    })
    .waitFor();
}

const firstRunNav = (page: Page) =>
  page.getByRole('navigation', { name: 'Get started steps' });
const intro = (page: Page, title: string) =>
  page.getByRole('heading', { name: 'Get started › ' + title, exact: true });
async function keyboardClick(target: Locator) {
  await target.focus();
  await target.press('Enter');
}

async function afterOverlayFrames(page: Page) {
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise<number>(requestAnimationFrame);
    }
  });
}

test.each([
  ['light', 'compact'],
  ['dark', 'regular'],
])(
  'in-app offer keeps notes and consent separate at minimum width (%s, %s)',
  async (scheme, density) => {
    const page = await browser.newPage({
      viewport: { width: 360, height: 640 },
      reducedMotion: 'reduce',
    });
    try {
      await open(page, scheme, density, 'inter', { update: '1' });
      const trigger = page.getByRole('button', { name: 'Update', exact: true });
      await trigger.waitFor();
      const triage = page.getByRole('button', { name: 'Triage', exact: true });
      expect((await trigger.boundingBox())!.x).toBeLessThan(
        (await triage.boundingBox())!.x,
      );
      expect(
        await page
          .getByRole('dialog', { name: 'Accomplice 1.0.2 is available' })
          .count(),
      ).toBe(0);
      await keyboardClick(trigger);
      const panel = page.getByRole('dialog', {
        name: 'Accomplice 1.0.2 is available',
      });
      const notes = panel.getByRole('region', { name: 'Release notes' });
      await notes.waitFor();
      expect(await notes.getByRole('link').count()).toBe(0);
      expect(
        await notes
          .getByText('<a href="https://example.invalid">Just text</a>')
          .count(),
      ).toBe(1);
      expect(await notes.getByText('Accomplice 1.0.1').count()).toBe(1);
      expect(
        await notes
          .getByText('Some earlier release notes aren’t included here.')
          .count(),
      ).toBe(1);
      expect(
        await notes.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      ).toBe(true);
      const restart = panel.getByRole('button', { name: 'Restart to update' });
      const before = await restart.boundingBox();
      await notes.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      expect(await restart.boundingBox()).toEqual(before);
      await keyboardClick(panel.getByRole('button', { name: 'Not now' }));
      await panel.waitFor({ state: 'hidden' });
      // Radix restores focus in a task after the panel unmounts.
      await trigger.and(page.locator(':focus')).waitFor({ state: 'attached' });
      await page.keyboard.press('Enter');
      await keyboardClick(restart);
      const failed = page.getByRole('dialog', {
        name: 'Accomplice wasn’t updated',
      });
      await failed.waitFor();
      expect(await failed.getByText(/Free up 4 GB/).count()).toBe(1);
      expect(
        await failed
          .getByText('Nothing was changed. You’re still using 1.0.0.')
          .count(),
      ).toBe(1);
      await keyboardClick(failed.getByRole('button', { name: 'Not now' }));
      await failed.waitFor({ state: 'hidden' });
      await page
        .getByRole('button', { name: 'Update failed', exact: true })
        .waitFor();
      await triage.waitFor();
    } finally {
      await page.close();
    }
  },
);

test('in-app toolbar omits missing offers and links a single release to the fixed changelog action', async () => {
  const page = await browser.newPage();
  try {
    await open(page, 'light', 'regular', 'inter');
    const trigger = page.getByRole('button', { name: 'Update', exact: true });
    await page.waitForFunction(() => window.updateFixture.checks() > 0);
    expect(await trigger.count()).toBe(0);
    await open(page, 'light', 'regular', 'inter', { update: 'single' });
    await keyboardClick(trigger);
    const panel = page.getByRole('dialog', {
      name: 'Accomplice 1.0.2 is available',
    });
    const notes = panel.getByRole('region', { name: 'Release notes' });
    await notes.getByText('2000-01-03').waitFor();
    expect(
      await notes.getByText('Accomplice 1.0.2', { exact: true }).count(),
    ).toBe(0);
    const changelog = panel.getByRole('button', { name: 'Full changelog' });
    expect(await changelog.locator('svg.lucide-external-link').count()).toBe(1);
    await keyboardClick(changelog);
    expect(
      await page.evaluate(() => window.updateFixture.changelogCalls()),
    ).toEqual([[]]);
    expect(await page.evaluate(() => window.updateFixture.attempts())).toBe(0);
  } finally {
    await page.close();
  }
});

test.each([
  ['menu', 'Not now'],
  ['dialog', 'Escape'],
] as const)(
  'in-app failure waits for a %s, preserves the list, and stays closed after %s and reload',
  async (overlay, dismiss) => {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 720 },
      reducedMotion: 'reduce',
    });
    try {
      await page.clock.install();
      await open(page, 'light', 'compact', 'inter', {
        update: 'single',
        longAll: '1',
      });
      await button(page, 'All conversations').click();
      const list = page.getByRole('listbox', { name: 'Conversations' });
      const selected = list.getByRole('option').filter({
        has: page.getByText('Extra review 12', { exact: true }),
      });
      await selected.evaluate((node) =>
        node.scrollIntoView({ block: 'center', behavior: 'instant' }),
      );
      await selected.click();
      const preview = page.getByText('Preview for Extra review 12', {
        exact: true,
      });
      await preview.waitFor();
      const mounted = await list.elementHandle();
      const offset = await list.evaluate((node) => node.scrollTop);
      expect(offset).toBeGreaterThan(0);

      if (overlay === 'menu') await button(page, 'More').click();
      else
        await page.evaluate(() =>
          (
            window as unknown as { openNativeShortcuts(): void }
          ).openNativeShortcuts(),
        );
      const other =
        overlay === 'menu'
          ? page.getByRole('menu', { name: 'More', exact: true })
          : page.getByRole('dialog', { name: 'Keyboard shortcuts' });
      const panel = page.getByRole('dialog', {
        name: 'Accomplice wasn’t updated',
      });
      const failed = page.getByRole('button', {
        name: 'Update failed',
        exact: true,
        includeHidden: true,
      });
      await other.waitFor();
      await page.evaluate(() => window.updateFixture.failure());
      await page.clock.fastForward(30_000);
      await failed.waitFor();
      await afterOverlayFrames(page);
      expect(await panel.count()).toBe(0);
      await page.keyboard.press('Escape');
      await other.waitFor({ state: 'hidden' });
      await panel.waitFor();
      expect(await list.evaluate((node, old) => node === old, mounted)).toBe(
        true,
      );
      expect(await list.evaluate((node) => node.scrollTop)).toBe(offset);
      expect(await selected.getAttribute('aria-selected')).toBe('true');
      expect(await preview.count()).toBe(1);
      const checks = await page.evaluate(() => window.updateFixture.checks());
      const notNow = panel.getByRole('button', { name: 'Not now' });
      await notNow.press(dismiss === 'Escape' ? 'Escape' : 'Enter');
      // Let the observer and Radix's focus return run before checking dismissal.
      await afterOverlayFrames(page);
      expect(await panel.count()).toBe(0);
      expect(
        await failed.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(await page.evaluate(() => window.updateFixture.checks())).toBe(
        checks,
      );

      await page.evaluate(() => {
        const url = new URL(location.href);
        url.searchParams.set('update', 'failed');
        history.replaceState(null, '', url);
      });
      await page.reload();
      await failed.waitFor();
      await afterOverlayFrames(page);
      expect(await panel.count()).toBe(0);
      await keyboardClick(failed);
      await panel.waitFor();
    } finally {
      await page.close();
    }
  },
);

test('in-app failure clears on retry, success and replacement by a newer offer', async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install();
    await open(page, 'light', 'regular', 'inter', { update: 'failed' });
    const failed = page.getByRole('button', {
      name: 'Update failed',
      exact: true,
    });
    const trigger = page.getByRole('button', { name: 'Update', exact: true });
    const failure = page.getByRole('dialog', {
      name: 'Accomplice wasn’t updated',
    });
    await failure.waitFor();
    await keyboardClick(failure.getByRole('button', { name: 'Try again' }));
    await page.getByRole('status').filter({ hasText: 'Downloading' }).waitFor();
    expect(await failed.count()).toBe(0);
    const preparing = page.getByRole('button', { name: 'Updating…' });
    await preparing.waitFor();
    await page.evaluate(() => window.updateFixture.finishRetry());
    await preparing.waitFor({ state: 'hidden' });
    expect(await failed.count()).toBe(0);

    await page.evaluate(() => window.updateFixture.failure(2));
    await page.clock.fastForward(30_000);
    await failure.waitFor();
    await page.evaluate(() => window.updateFixture.newer());
    await page.clock.fastForward(30_000);
    await trigger.waitFor();
    expect(await failed.count()).toBe(0);
    const offer = page.getByRole('dialog', {
      name: 'Accomplice 1.0.3 is available',
    });
    await offer.getByText('A newer improvement.').waitFor();
    expect(await page.evaluate(() => window.updateFixture.attempts())).toBe(1);
  } finally {
    await page.close();
  }
});

test.each(['saving', 'refusal'] as const)(
  'in-app progress survives native handoff until %s',
  async (outcome) => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
      await page.clock.install();
      await open(page, 'light', 'compact', 'inter', { update: 'handoff' });
      await keyboardClick(
        page.getByRole('button', { name: 'Update', exact: true }),
      );
      await keyboardClick(
        page.getByRole('button', { name: 'Restart to update' }),
      );
      const panel = page.getByRole('dialog', {
        name: 'Updating Accomplice',
        exact: true,
      });
      await panel
        .getByRole('status')
        .filter({ hasText: 'Installing 1.0.2…' })
        .waitFor();
      const progress = page.getByRole('button', { name: 'Updating…' });
      expect(await panel.getByRole('button', { name: 'Cancel' }).count()).toBe(
        0,
      );
      expect(await page.evaluate(() => window.updateFixture.attempts())).toBe(
        1,
      );

      const saving = page.getByText('Saving a copy of your data…', {
        exact: true,
      });
      if (outcome === 'saving') {
        await page.evaluate(() => {
          const url = new URL(location.href);
          url.searchParams.set('update', 'preparing');
          history.replaceState(null, '', url);
        });
        await page.reload();
        await progress.waitFor();
        await page.evaluate(() => window.updateFixture.saving());
        await page.clock.fastForward(2_000);
        await saving.waitFor();
      } else {
        await page.evaluate(() => window.updateFixture.failure());
        await page.clock.fastForward(1_500);
        const failure = page.getByRole('dialog', {
          name: 'Accomplice wasn’t updated',
        });
        await failure
          .getByText('Nothing was changed. You’re still using 1.0.0.')
          .waitFor();
        expect(await saving.count()).toBe(0);
      }
      await progress.waitFor({ state: 'hidden' });
    } finally {
      await page.close();
    }
  },
);

test.each([
  ['light', 'compact'],
  ['dark', 'regular'],
])(
  'in-app update can be watched, closed, reopened and canceled by keyboard (%s, %s)',
  async (scheme, density) => {
    const page = await browser.newPage({
      viewport: { width: 760, height: 720 },
      reducedMotion: 'reduce',
    });
    try {
      await open(page, scheme, density, 'inter', { update: 'running' });
      await page.addScriptTag({ path: axe });
      const accessible = async () =>
        expect(
          await page.evaluate(async () => {
            const { axe } = window as unknown as {
              axe: typeof import('axe-core');
            };
            const result = await axe.run('.ac-ui-popover');
            return result.violations.map((violation) => violation.id);
          }),
        ).toEqual([]);
      await keyboardClick(
        page.getByRole('button', { name: 'Update', exact: true }),
      );
      await keyboardClick(
        page.getByRole('button', { name: 'Restart to update' }),
      );
      const panel = page.getByRole('dialog', { name: 'Updating Accomplice' });
      await panel.waitFor();
      // The pressed button is gone. The keyboard stays here, but not on Cancel.
      await panel.and(page.locator(':focus')).waitFor({ state: 'attached' });
      await page.evaluate(() =>
        window.updateFixture.progress('downloading', 34_000_000),
      );
      const status = panel.getByRole('status');
      await status.filter({ hasText: '34 of 85 MB' }).waitFor();
      const bar = panel.getByRole('progressbar', { name: 'Update download' });
      const edge = async (target: Locator) =>
        Math.round((await target.boundingBox())!.x);
      expect(await edge(bar)).toBe(await edge(status));
      expect(await edge(panel.getByText('Full changelog'))).toBeGreaterThan(0);
      await accessible();

      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      const updating = page.getByRole('button', { name: 'Updating…' });
      await updating.and(page.locator(':focus')).waitFor({ state: 'attached' });
      await page.keyboard.press('Enter');
      await status.filter({ hasText: '34 of 85 MB' }).waitFor();
      expect(await page.evaluate(() => window.updateFixture.cancels())).toBe(0);

      await keyboardClick(panel.getByRole('button', { name: 'Cancel' }));
      await status.filter({ hasText: 'Canceling…' }).waitFor();
      await page.evaluate(() => window.updateFixture.settle('canceled'));
      const offer = page.getByRole('dialog', {
        name: 'Accomplice 1.0.2 is available',
      });
      await offer
        .getByText('Update canceled. You’re still using 1.0.0.')
        .waitFor();
      expect(
        await offer.evaluate((node) => node.contains(document.activeElement)),
      ).toBe(true);
      await accessible();
      await keyboardClick(offer.getByRole('button', { name: 'Not now' }));
      await offer.waitFor({ state: 'hidden' });
      await keyboardClick(
        page.getByRole('button', { name: 'Update', exact: true }),
      );
      await offer.waitFor();
      expect(await offer.getByText('Update canceled').count()).toBe(0);
    } finally {
      await page.close();
    }
  },
);

test.each([1280, 900, 680, 360])(
  'first run and Profile are keyboard accessible without horizontal scroll at %s px',
  async (width) => {
    for (const scheme of ['light', 'dark'])
      for (const density of ['regular', 'compact']) {
        const page = await browser.newPage({
          viewport: { width, height: 800 },
          reducedMotion: 'reduce',
        });
        try {
          await open(page, scheme, density, 'inter', { firstRun: '1' });
          await page.addScriptTag({ path: axe });
          const checkLayout = async (title: string) => {
            const heading = intro(page, title);
            await heading.waitFor();
            expect(
              await heading.evaluate((node) => document.activeElement === node),
            ).toBe(true);
            const layout = await page
              .locator('.ac-ui-settings-scroll')
              .evaluate((node) => ({
                overflow: node.scrollWidth - node.clientWidth,
                edge:
                  node
                    .querySelector('.ac-ui-settings-content')!
                    .getBoundingClientRect().left -
                  node.getBoundingClientRect().left,
              }));
            expect(layout.overflow, title).toBeLessThanOrEqual(1);
            expect(Math.abs(layout.edge - 16), title).toBeLessThanOrEqual(1);
            await audit(page);
          };
          await checkLayout('Welcome');
          expect(
            await firstRunNav(page).getByText('Connect Slack').count(),
          ).toBe(0);
          await keyboardClick(button(page, 'Get started'));
          await checkLayout('Choose a source');
          await page.getByRole('radio', { name: 'Slack' }).press('Space');
          await keyboardClick(button(page, 'Continue'));
          await checkLayout('Connect Slack');
          expect(
            await firstRunNav(page).locator('.ac-ui-tag').allTextContents(),
          ).toEqual(['Slack', 'Slack']);
          await keyboardClick(button(page, 'I already have both tokens'));
          await page
            .getByLabel('User OAuth Token', { exact: true })
            .fill('xoxp-invented');
          await page
            .getByLabel('App-level token', { exact: true })
            .fill('xapp-invented');
          await keyboardClick(button(page, 'Check and save'));
          const recheck = await button(page, 'Recheck').boundingBox();
          const disconnect = await button(page, 'Disconnect').boundingBox();
          expect(
            disconnect!.x >= recheck!.x + recheck!.width + 8 ||
              disconnect!.y >= recheck!.y + recheck!.height + 8,
          ).toBe(true);
          expect(
            await page
              .locator('dd')
              .first()
              .evaluate((el) => getComputedStyle(el).marginInlineStart),
          ).toBe('0px');
          const sync = button(page, 'Sync now');
          await keyboardClick(sync);
          await page.getByText('Slack sync queued', { exact: true }).waitFor();
          expect(
            await sync.evaluate((node) => node === document.activeElement),
          ).toBe(true);
          await keyboardClick(sync);
          await page
            .getByText('Joined the current Slack sync', { exact: true })
            .waitFor();
          await page.getByText(/Last accepted event:/).waitFor();
          await page.getByText(/Still looking for conversations/).waitFor();
          await audit(page);
          await keyboardClick(button(page, 'Continue'));
          await checkLayout('Important channels');
          await page
            .getByText('Suggestions will appear as history loads.', {
              exact: true,
            })
            .waitFor();
          await page
            .getByRole('combobox', { name: 'Add important channel' })
            .fill('platform');
          await keyboardClick(button(page, 'Skip'));
          await checkLayout('Set up AI');
          const skip = (await button(page, 'Skip').boundingBox())!;
          expect(skip.y + skip.height).toBeLessThanOrEqual(800);
          for (const step of ['Manager', 'VIPs', 'Topics you own']) {
            await keyboardClick(button(page, 'Skip'));
            await checkLayout(step);
          }
          const create = await button(page, 'New topic').boundingBox();
          const finish = await button(page, 'Finish').boundingBox();
          expect(finish!.y).toBeGreaterThanOrEqual(
            create!.y + create!.height + 8,
          );
          await keyboardClick(button(page, 'Finish'));
          await page
            .getByRole('heading', { name: 'To do', exact: true })
            .waitFor();
          await keyboardClick(button(page, 'More'));
          await keyboardClick(
            page.getByRole('menuitem', { name: /App settings/ }),
          );
          await page
            .getByRole('heading', { name: 'Settings › Profile', exact: true })
            .waitFor();
          await audit(page);
        } finally {
          await page.close();
        }
      }
  },
  180_000,
);

test('AI setup, suggestion selection and skip retain independent first-run state', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await open(page, 'light', 'regular', 'inter', { firstRun: '1' });
    await button(page, 'Get started').click();
    await page.getByRole('radio', { name: 'Slack' }).click();
    await button(page, 'Continue').click();
    await button(page, 'I already have both tokens').click();
    await page
      .getByLabel('User OAuth Token', { exact: true })
      .fill('xoxp-invented');
    await page
      .getByLabel('App-level token', { exact: true })
      .fill('xapp-invented');
    await button(page, 'Check and save').click();
    await button(page, 'Continue').click();
    await button(page, 'Skip').click();
    await intro(page, 'Set up AI').waitFor();
    expect(await button(page, 'Turn on AI').count()).toBe(0);
    await firstRunNav(page)
      .getByRole('button', { name: 'Manager', exact: true })
      .click();
    const manager = field(page, 'Select manager');
    await manager.focus();
    expect(
      await manager.evaluate((el) => {
        const css = getComputedStyle(el);
        return [css.outlineWidth, css.outlineOffset, css.borderTopColor];
      }),
    ).toEqual(['2px', '-2px', 'rgba(0, 0, 0, 0)']);
    await page.getByRole('option', { name: 'Morgan Example' }).waitFor();
    await manager.press('Escape');
    expect(await manager.getAttribute('aria-expanded')).toBe('false');
    await manager.press('ArrowDown');
    await manager.press('Enter');
    expect(await manager.evaluate((el) => document.activeElement === el)).toBe(
      true,
    );
    await page.getByText('Morgan Example', { exact: false }).first().waitFor();
    await firstRunNav(page)
      .getByRole('button', { name: 'Set up AI', exact: true })
      .click();
    await pick(page, 'Connect a provider…', 'OpenRouter');
    await page.getByLabel('API key', { exact: true }).fill('invented-91c0');
    expect(await button(page, 'Turn on AI').count()).toBe(0);
    await button(page, 'Connect').click();
    await page.getByText('Pay as you go · Key ending 91c0').waitFor();
    await turnOnAi(page);
    await intro(page, 'Manager').waitFor();
    expect(
      await page.getByRole('navigation', { name: 'Settings sections' }).count(),
    ).toBe(0);
    expect(
      await page.getByText('Morgan Example', { exact: false }).count(),
    ).toBeGreaterThan(0);
  } finally {
    await page.close();
  }
}, 40_000);

/** From a connected provider to AI on, as the owner does it in setup. */
async function turnOnAi(page: Page) {
  await page.getByText('Nothing is sent until you turn on AI.').waitFor();
  expect(await button(page, 'Turn on AI').isDisabled()).toBe(true);
  await field(page, 'Use for everything').click();
  await page.getByRole('option', { name: /Haiku/ }).click();
  await release(page, true);
  await page.getByText('Saved', { exact: true }).waitFor();
  await button(page, 'Turn on AI').click();
  await release(page, true);
}
async function release(page: Page, success: boolean) {
  await page.waitForFunction(() => 'finishSave' in window);
  await page.evaluate(
    (ok) =>
      (window as unknown as { finishSave(value: boolean): void }).finishSave(
        ok,
      ),
    success,
  );
}

test('first run turns AI on with a Claude subscription', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await open(page, 'light', 'regular', 'inter', { firstRun: '1' });
    await firstRunNav(page)
      .getByRole('button', { name: 'Set up AI', exact: true })
      .click();
    await startSignIn(page);
    await page.evaluate(
      (name) =>
        (
          window as unknown as { finishSignIn(account: string): void }
        ).finishSignIn(name),
      'morgan@example.test · Example Team',
    );
    await turnOnAi(page);
    await firstRunNav(page)
      .getByRole('button', { name: 'Completed Set up AI', exact: true })
      .waitFor();
  } finally {
    await page.close();
  }
}, 40_000);

async function startSignIn(page: Page) {
  await pick(page, 'Connect a provider…', 'Anthropic');
  await button(page, 'Sign in…').click();
  await page.getByText('Waiting for you to sign in.').waitFor();
}

test('To do says that AI is not set up after a skipped sign-in, and that it is off once a model is saved', async () => {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 860 },
  });
  page.setDefaultTimeout(5_000);
  const finish = async () => {
    await firstRunNav(page)
      .getByRole('button', { name: /Topics you own/ })
      .click();
    await button(page, 'Finish').click();
    await page.getByRole('strong').getByText('To do needs AI').waitFor();
  };
  const skipTo = async (step: string) => {
    await firstRunNav(page).getByRole('button', { name: step }).click();
    await button(page, 'Skip').click();
  };
  const ai = { firstRun: '1', emptyTodo: '1' };
  try {
    await open(page, 'dark', 'compact', 'inter', ai);
    for (const step of ['Welcome', 'Choose a source']) await skipTo(step);
    await firstRunNav(page).getByRole('button', { name: 'Set up AI' }).click();
    await startSignIn(page);
    expect(await button(page, 'Turn on AI').count()).toBe(0);
    await button(page, 'Skip').click();
    await intro(page, 'Manager').waitFor();
    // The sign-in went with it.
    await firstRunNav(page)
      .getByRole('button', { name: /Set up AI/ })
      .click();
    await button(page, 'Connect a provider…').waitFor();
    for (const step of ['Manager', 'VIPs']) await skipTo(step);
    await finish();
    await page
      .getByText('AI isn’t set up yet. Set it up in Settings › AI.')
      .waitFor();

    await open(page, 'dark', 'compact', 'inter', { ...ai, ai: 'off' });
    for (const step of [
      'Welcome',
      'Choose a source',
      'Set up AI',
      'Manager',
      'VIPs',
    ])
      await skipTo(step);
    await finish();
    await page.getByText('AI is off. Turn it on in Settings › AI.').waitFor();
    await button(page, 'Show all conversations').click();
    await page.getByRole('option').first().waitFor();
  } finally {
    await page.close();
  }
});

const section = (page: Page, label: string) =>
  page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: label, exact: true });
const field = (page: Page, name: string) =>
  page.getByRole('combobox', { name, exact: true });
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });

// setViewportSize resolves before the page dispatches its resize event, and an
// open Select closes on resize. Wait for the event before opening one, or a late
// event closes the menu and the next Escape leaves Settings instead.
async function resizeViewport(page: Page, width: number, height: number) {
  const resized = await page.evaluateHandle((width) => {
    const state = { handled: false };
    window.addEventListener('resize', function handle() {
      if (window.innerWidth !== width) return;
      window.removeEventListener('resize', handle);
      state.handled = true;
    });
    return state;
  }, width);
  await page.setViewportSize({ width, height });
  await page.waitForFunction((state) => state.handled, resized);
}
// What a failed wait was looking at. An open Select hides the rest of the page
// from role queries, so read the DOM: a missing heading may be hidden or gone.
const onScreen = (page: Page) =>
  page.evaluate(() => {
    const name = (el: Element | null) =>
      el &&
      `${el.tagName.toLowerCase()} ${el.getAttribute('role') ?? ''} "${(
        el.getAttribute('aria-label') ??
        el.textContent ??
        ''
      ).slice(0, 60)}"`;
    return JSON.stringify({
      headings: [...document.querySelectorAll('h1, h2')].map(
        (el) =>
          name(el) + (el.closest('[aria-hidden="true"]') ? ' (hidden)' : ''),
      ),
      open: [
        ...document.querySelectorAll(
          '[role="listbox"], [role="menu"], [role="dialog"]',
        ),
      ].map(name),
      focus: name(document.activeElement),
    });
  });
async function choose(page: Page, name: string, option: string) {
  await field(page, name).click();
  await page
    .getByRole('listbox', { name, exact: true })
    .getByRole('option', { name: option, exact: true })
    .click();
}
async function audit(page: Page, surface?: Locator) {
  const violations = await page.evaluate(
    async (element) => {
      const { axe } = window as unknown as {
        axe: {
          run(element?: Element): Promise<{
            violations: Array<{
              id: string;
              nodes: Array<{ target: string[] }>;
            }>;
          }>;
        };
      };
      return (await axe.run(element ?? undefined)).violations.map(
        ({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }),
      );
    },
    surface ? await surface.elementHandle() : null,
  );
  expect(violations).toEqual([]);
}

async function expectInsetTriagePanel(panel: Locator) {
  expect(
    await panel.evaluate((node) => {
      const outer = node
        .closest('.ac-ui-shell-content')!
        .getBoundingClientRect();
      const inner = node.getBoundingClientRect();
      const css = getComputedStyle(node);
      const background = getComputedStyle(
        node.closest('.ac-ui-theme-scope')!,
      ).backgroundColor;
      return {
        inset: [
          inner.top - outer.top,
          outer.right - inner.right,
          outer.bottom - inner.bottom,
          inner.left - outer.left,
        ],
        radius: css.borderRadius,
        separateSurface: css.backgroundColor !== background,
      };
    }),
  ).toEqual({ inset: [8, 8, 8, 8], radius: '8px', separateSurface: true });
}

test.each(
  ['light', 'dark'].flatMap((scheme) =>
    ['compact', 'regular'].flatMap((density) =>
      [1280, 900, 680, 360].map((width) => ({ scheme, density, width })),
    ),
  ),
)(
  'grouping, pin, and triage at $width, $scheme, $density',
  async ({ scheme, density, width }) => {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5_000);
    try {
      await open(page, scheme, density, 'inter');
      await page.addScriptTag({ path: axe });
      if (width === 360 && scheme === 'light' && density === 'compact') {
        const chat = button(page, 'Chat is coming later');
        for (const size of [439, 440, 441, width]) {
          await resizeViewport(page, size, 800);
          await chat.waitFor({ state: size > 440 ? 'visible' : 'hidden' });
        }
      }
      await button(page, 'More').click();
      await page.getByRole('menuitem', { name: /View settings/ }).click();
      await button(page, 'Group None').click();
      await choose(page, 'Group by', 'Topics');
      const list = page.getByRole('listbox', { name: 'Conversations' });
      const launch = list.getByRole('group', { name: /^Launch/ });
      const docs = list.getByRole('group', { name: /^Docs/ });
      const item = 'Approve launch checklist';
      await launch.getByRole('option', { name: new RegExp(item) }).waitFor();
      await docs.getByRole('option', { name: new RegExp(item) }).waitFor();
      await button(page, 'Back to view settings').click();
      await page.getByRole('switch', { name: 'Pin to sidebar' }).click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[role="switch"][aria-label="Pin to sidebar"]')
            ?.getAttribute('aria-checked') === 'true',
      );
      await page.keyboard.press('Escape');
      await page
        .getByRole('dialog', { name: 'View settings' })
        .waitFor({ state: 'hidden' });
      await audit(page, list);
      await list.press('Home');
      await list
        .getByRole('option', { name: new RegExp(item), selected: true })
        .waitFor();
      expect(
        await launch
          .getByRole('option', { selected: true })
          .evaluate((row) => getComputedStyle(row).outlineStyle),
      ).toBe('solid');
      await button(page, 'Triage').click();
      const triage = page.getByRole('region', { name: 'Triage item' });
      await triage.getByRole('heading', { name: item }).waitFor();
      if (width === 360 && scheme === 'light' && density === 'compact') {
        expect(
          (await page.locator('.ac-ui-triage-item').boundingBox())!.width,
        ).toBeLessThan(400);
        expect(
          await triage
            .getByRole('button', { name: 'Open in source' })
            .isVisible(),
        ).toBe(true);
        expect(
          await triage.getByRole('button', { name: 'More actions' }).count(),
        ).toBe(0);
      }
      expect(
        await triage.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(await page.getByRole('tooltip').count()).toBe(0);
      expect(
        await triage
          .getByRole('region', { name: 'Conversation messages' })
          .evaluate((node) =>
            getComputedStyle(node).getPropertyValue('scrollbar-color'),
          ),
      ).toContain('rgba(0, 0, 0, 0)');
      const progress = triage.getByText('1 of 3', { exact: true });
      expect(await progress.isVisible()).toBe(true);
      expect(
        await progress.evaluate((node) => {
          const text = document.createRange();
          text.selectNodeContents(node);
          const { x, y, width, height } = text.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          );
        }),
      ).toBe(true);
      await expectInsetTriagePanel(triage);
      const circle = triage.getByRole('img', {
        name: 'Item 1 of 3: Undecided',
      });
      const circleBox = (await circle.boundingBox())!;
      expect([circleBox.width, circleBox.height]).toEqual([16, 16]);
      expect(
        await circle.evaluate(
          (el) =>
            el.getBoundingClientRect().top -
            el.closest('.ac-ui-triage-rail-window')!.getBoundingClientRect()
              .top,
        ),
      ).toBeGreaterThanOrEqual(3);
      expect(
        await page.getByRole('button', { name: 'App settings' }).count(),
      ).toBe(0);
      expect(
        await triage.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      await audit(page);
      await triage.getByRole('button', { name: 'Open in source' }).focus();
      await page.keyboard.press('j');
      await triage.getByText('2 of 3', { exact: true }).waitFor();
      expect(
        await triage.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      await page.keyboard.press('j');
      await page.keyboard.press('j');
      const tally = page.getByRole('region', { name: 'Triage tally' });
      await tally.getByRole('heading', { name: '3 left undecided' }).waitFor();
      await expectInsetTriagePanel(tally);
      expect(await tally.getByRole('button').count()).toBe(1);
      await page.keyboard.press('Enter');
      await list.waitFor();
      expect(await page.getByRole('tooltip').count()).toBe(0);
      expect(
        await list.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(
        await list.locator('[aria-selected="true"]').textContent(),
      ).toContain(item);
    } finally {
      await page.close();
    }
  },
);

test.each(['slide', 'lift', 'crossfade'] as const)(
  'triage plays %s and shifts the long rail in both directions',
  async (motion) => {
    const page = await browser.newPage({ reducedMotion: 'no-preference' });
    page.setDefaultTimeout(5_000);
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    try {
      await open(page, 'light', 'compact', 'inter', {
        motion,
        longTriage: '1',
      });
      await button(page, 'Triage').click();
      const triage = page.getByRole('region', { name: 'Triage item' });
      const firstTitle = 'Approve launch checklist';
      const item = (name: string) =>
        triage.getByRole('heading', { name, exact: true });
      await item(firstTitle).waitFor();
      const rail = triage.getByRole('list', { name: 'Triage queue' });
      const dots = rail.getByRole('listitem');
      await dots.nth(11).waitFor();
      await page.setViewportSize({ width: 1280, height: 360 });
      await dots.nth(9).waitFor({ state: 'detached' });
      expect(await dots.count()).toBe(9);
      const actions = triage.getByRole('button', { name: 'Done', exact: true });
      const top = (await actions.boundingBox())?.y;
      expect(top).toBeLessThan(360);
      // Decide the first item; it immediately leaves To do but keeps its rail tooltip.
      await page.keyboard.press('e');
      await item('Review deployment notes').waitFor();
      expect((await actions.boundingBox())?.y).toBe(top);
      const decided = rail.getByRole('img', { name: 'Item 1 of 12: Done' });
      expect(await decided.getAttribute('tabindex')).toBe('0');
      await decided.focus();
      await page.getByRole('tooltip', { name: firstTitle }).waitFor();
      await triage.focus();

      for (const title of [
        'Confirm support handoff',
        'Extra review 1',
        'Extra review 2',
        'Extra review 3',
      ]) {
        await page.keyboard.press('j');
        await item(title).waitFor();
      }
      await triage.getByText('+1', { exact: true }).waitFor();
      expect(await rail.getByRole('listitem').count()).toBe(9);
      await page.keyboard.press('k');
      await item('Extra review 2').waitFor();
      await triage
        .getByText('+1', { exact: true })
        .waitFor({ state: 'hidden' });
      expect(
        await triage.getByText('5 of 12', { exact: true }).isVisible(),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

function measurements(page: Page) {
  const edges = new Map<string, [number, number]>();
  return async (section: string, required: string[]) => {
    const rows = await page
      .locator('.ac-ui-settings-content')
      .evaluate((content) => {
        const column = content.getBoundingClientRect();
        return [
          ...content.querySelectorAll(
            '.ac-ui-settings-input > :first-child, .ac-ui-form-control > :first-child',
          ),
        ]
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => {
            const rect = element.getBoundingClientRect();
            const row = element.closest('.ac-ui-form-row');
            return {
              name:
                element.getAttribute('aria-label') ??
                element
                  .querySelector('[role="combobox"]')
                  ?.getAttribute('aria-label') ??
                row?.querySelector('label')?.textContent,
              left: rect.left - column.left,
              right: rect.right - column.left,
              top: rect.top - column.top,
            };
          });
      });
    expect(
      rows.map(({ name }) => name),
      section,
    ).toEqual(expect.arrayContaining(required));
    const [first] = rows;
    expect(first, section).toBeDefined();
    const edge = edges.get(section) ?? [first!.left, first!.right];
    edges.set(section, edge);
    for (const row of rows) {
      expect(
        Math.abs(row.left - edge[0]),
        section + ': ' + row.name + ' left',
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(row.right - edge[1]),
        section + ': ' + row.name + ' right',
      ).toBeLessThanOrEqual(1);
      expect(row.right, section + ': ' + row.name).toBeGreaterThan(row.left);
    }
    const box = await page.locator('.ac-ui-settings-content').boundingBox();
    expect(box?.width).toBeLessThanOrEqual(680);
    expect(
      await page
        .locator('.ac-ui-settings-scroll')
        .evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    return rows;
  };
}

test.each(
  ['light', 'dark'].flatMap((scheme) =>
    [1280, 680].map((width) => ({ scheme, width })),
  ),
)(
  'live To do geometry, preview and row actions at $width, $scheme',
  async ({ scheme, width }) => {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5_000);
    try {
      await open(page, scheme, 'compact', 'inter');
      await page.waitForFunction(
        (expected) =>
          document
            .querySelector('.ac-ui-theme-scope')
            ?.getAttribute('data-ui-theme') === expected,
        scheme,
      );
      await page.addScriptTag({ path: axe });
      const list = page.getByRole('listbox', { name: 'Conversations' });
      const first = list.getByRole('option', {
        name: /Approve launch checklist/,
      });
      const second = list.getByRole('option', {
        name: /Review deployment notes/,
      });
      const preview = page.getByRole('region', {
        name: 'Preview',
        exact: true,
      });
      const views = page.getByRole('navigation', {
        name: 'Views',
        exact: true,
      });
      const title = page.getByRole('heading', { name: 'To do', exact: true });
      const x = async (locator: Locator) => (await locator.boundingBox())!.x;
      const near = (actual: number, expected: number) =>
        expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);

      await first.waitFor();
      for (const surface of [list, preview]) {
        expect(
          await surface.evaluate((node) =>
            getComputedStyle(node).getPropertyValue('scrollbar-color'),
          ),
        ).toContain('rgba(0, 0, 0, 0)');
      }
      const listX = await x(list);
      const rowX = await x(first);
      const textEdge = (await x(first.locator('.ac-ui-row-gutter'))) - listX;
      const fillEdge = rowX - listX;
      near(textEdge, 16);
      near(fillEdge, 8);
      // The row title follows the reserved unread gutter; neither read nor
      // unread status changes the title's x coordinate.
      const gutter = await first.locator('.ac-ui-row-gutter').boundingBox();
      near(
        (await x(first.locator('strong'))) - listX,
        textEdge + gutter!.width,
      );
      near(await x(first.locator('strong')), await x(second.locator('strong')));
      expect(
        await first
          .getByText('Waiting for your sign-off', { exact: true })
          .count(),
      ).toBe(1);
      expect(await second.locator('.ac-ui-row-text > span').count()).toBe(0);
      expect(await first.getByText('input', { exact: true }).count()).toBe(1);
      expect(await first.getByText('Docs', { exact: true }).count()).toBe(1);
      expect(await first.getByText('high', { exact: true }).count()).toBe(1);
      expect(await first.locator('time').textContent()).toBeTruthy();
      if (width === 680) await button(page, 'Views').click();
      const nav = views.getByRole('button', { name: 'To do', exact: true });
      near((await x(nav)) - (await x(views)), fillEdge);
      near(
        (await x(nav.locator('.ac-ui-nav-label'))) - (await x(views)),
        textEdge,
      );
      if (width === 1280) near((await x(title)) - listX, textEdge);
      else {
        // Compact title starts after the native/toolbar controls, independently
        // of the list and of the left column when it opens as an overlay.
        const titleInset = await title.evaluate((el) => {
          const parent = el.closest('.ac-ui-shell-title')!;
          return (
            el.getBoundingClientRect().left -
            parent.getBoundingClientRect().left -
            parseFloat(getComputedStyle(parent).paddingInlineStart)
          );
        });
        near(titleInset, 0);
        await button(page, 'Views').click();
      }

      await list.focus();
      expect(await first.getAttribute('aria-selected')).toBe('true');
      await page.keyboard.press('j');
      expect(await second.getAttribute('aria-selected')).toBe('true');
      await page.keyboard.press('k');
      await preview
        .getByRole('heading', { name: 'Approve launch checklist' })
        .waitFor();
      await preview.getByText('The draft is ready for review.').waitFor();
      expect(await preview.locator('[data-header-row="state"]').count()).toBe(
        1,
      );
      const listBox = (await list.boundingBox())!;
      const previewBox = (await preview.boundingBox())!;
      if (width === 680)
        expect(previewBox.y).toBeGreaterThanOrEqual(
          listBox.y + listBox.height - 1,
        );
      else {
        near(previewBox.y, (await first.boundingBox())!.y);
        expect(previewBox.x).toBeGreaterThan(listBox.x);
      }

      const ring = () =>
        first.evaluate((row) => {
          const css = getComputedStyle(row);
          return {
            shadow: css.boxShadow,
            outline: css.outlineStyle,
            offset: parseFloat(css.outlineOffset),
          };
        });
      const focused = await ring();
      expect(focused.shadow).toBe('none');
      expect(focused.outline).toBe('solid');
      expect(focused.offset).toBe(-2);
      expect(await list.getAttribute('aria-activedescendant')).toBe(
        await first.getAttribute('id'),
      );
      await preview.focus();
      const inactive = await ring();
      expect(inactive.shadow).toContain('inset');
      expect(inactive.outline).toBe('none');
      await audit(page);

      await list.focus();
      await page.keyboard.press('Shift+F10');
      const context = page.getByRole('menu', { name: 'Conversation actions' });
      await context.waitFor();
      await context
        .getByRole('menuitemcheckbox', { name: /Mark done|Done/ })
        .waitFor();
      await audit(page, context);
      await page.keyboard.press('Escape');
      await context.waitFor({ state: 'hidden' });

      const done = preview.getByRole('button', { name: 'Done', exact: true });
      await done.hover();
      const tip = page.getByRole('tooltip', { name: /Done/ });
      await tip.waitFor();
      await audit(page, tip);
      await page.keyboard.press('Escape');
      await tip.waitFor({ state: 'hidden' });
      const narrow = width === 1280 && scheme === 'light';
      if (narrow) await exerciseNarrowPreview(page, list, preview);
      const slot = (await first.boundingBox())!;
      if (narrow) {
        await preview
          .getByRole('button', { name: 'More actions' })
          .press('Enter');
        const menu = page.getByRole('menu', { name: 'More actions' });
        await menu.waitFor();
        const choices = menu.getByRole('menuitemcheckbox');
        expect(await choices.count()).toBe(2);
        expect(await menu.getByRole('menuitem').count()).toBe(2);
        expect(await choices.first().getAttribute('aria-checked')).toBe(
          'false',
        );
        expect(
          await menu
            .getByRole('menuitem', { name: /Open in source/ })
            .isEnabled(),
        ).toBe(true);
        const target = choices.first();
        await page.keyboard.press('Home');
        await expect
          .poll(() => target.evaluate((el) => el === document.activeElement))
          .toBe(true);
        await page.keyboard.press('Enter');
      } else {
        await done.click();
      }
      await first.waitFor({ state: 'hidden' });
      await page.waitForFunction(
        () =>
          document.querySelector('.ac-ui-row[aria-selected="true"] strong')
            ?.textContent === 'Review deployment notes',
      );
      const feedback = page.locator('.ac-ui-feedback-overlay');
      await feedback
        .getByText('Approve launch checklist', { exact: true })
        .waitFor();
      expect(await feedback.count()).toBe(1);
      await expect
        .poll(async () => {
          const marker = (await feedback.boundingBox())!;
          return Math.max(
            Math.abs(marker.x - slot.x),
            Math.abs(marker.y - slot.y),
          );
        })
        .toBeLessThanOrEqual(1);
      const [marker, following] = await Promise.all([
        feedback.boundingBox(),
        second.boundingBox(),
      ]);
      expect(marker!.y + marker!.height).toBeLessThanOrEqual(
        following!.y + 0.5,
      );
      if (width === 1280 && scheme === 'light') {
        expect(await page.getByLabel('Item count').textContent()).toBe(
          '1 unread | 2 total',
        );
        await page.setViewportSize({ width: 640, height: 800 });
        await feedback
          .getByText('Approve launch checklist', { exact: true })
          .waitFor();
        await list.focus();
        await page.keyboard.press('Meta+z');
      } else {
        await feedback.getByRole('button', { name: /Undo/ }).click();
      }
      await first.waitFor();
      await feedback.waitFor({ state: 'hidden' });
      if (narrow) await exerciseSettingsWithdrawal(page, list, preview);
    } finally {
      await page.close();
    }
  },
  30_000,
);

async function exerciseNarrowPreview(
  page: Page,
  list: Locator,
  preview: Locator,
) {
  const more = button(page, 'More');
  const previewMore = preview.getByRole('button', { name: 'More actions' });
  const done = preview.getByRole('button', { name: 'Done', exact: true });
  const listNode = await list.elementHandle();
  const previewNode = await preview.elementHandle();
  const descendant = await list.getAttribute('aria-activedescendant');
  const order = await list
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.id));
  const geometry = () =>
    list.evaluate((node) => {
      const layout = node.closest('.ac-ui-panes')!;
      const list = node.closest('.ac-ui-list-pane')!.getBoundingClientRect();
      const preview = layout
        .querySelector('.ac-ui-preview-pane')!
        .getBoundingClientRect();
      return {
        stacked: preview.top >= list.bottom,
        widths: [list.width, preview.width],
        count: !!document.querySelector('[aria-label="Item count"]'),
        splitter: !!layout.querySelector('[role="separator"]'),
        inPlace:
          layout.closest('.ac-ui-shell')?.getAttribute('data-in-place') ===
          'true',
      };
    });
  await done.focus();
  for (const width of [
    1280, 960, 901, 900, 899, 860, 681, 680, 679, 640, 560,
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => {
        const { stacked, count, splitter, inPlace } = await geometry();
        return [stacked, count, splitter, inPlace];
      })
      .toEqual([width <= 680, width > 680, width > 680, width > 900]);
    if (width === 960) {
      await done.waitFor({ state: 'detached' });
      expect(
        await previewMore.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(await page.getByRole('tooltip').count()).toBe(0);
    }
    if (width === 900) {
      const before = (await geometry()).widths;
      await button(page, 'Views').click();
      expect((await geometry()).widths).toEqual(before);
      await button(page, 'Views').click();
    }
  }
  expect(
    await list.evaluate((node, original) => node === original, listNode),
  ).toBe(true);
  expect(
    await preview.evaluate((node, original) => node === original, previewNode),
  ).toBe(true);
  expect(await list.getAttribute('aria-activedescendant')).toBe(descendant);
  expect(
    await list
      .getByRole('option')
      .evaluateAll((rows) => rows.map((row) => row.id)),
  ).toEqual(order);
  expect(await page.evaluate(() => window.viewFixture.viewWrites())).toBe(0);

  await more.hover();
  await page.getByRole('tooltip', { name: 'More', exact: true }).waitFor();
  await more.press('Enter');
  const toolbarMenu = page.getByRole('menu', { name: 'More', exact: true });
  await toolbarMenu.waitFor();
  expect(await page.getByRole('tooltip').count()).toBe(0);
  await toolbarMenu.getByRole('menuitem', { name: /View settings/ }).click();
  await expectSettingsOverList(page);
  await page.getByRole('button', { name: /^Properties/ }).click();
  const draft = page.getByRole('textbox', { name: 'Search properties' });
  await draft.fill('draft text');
  const draftNode = await draft.elementHandle();
  // Make the list short enough to require scrolling, then cross into side-by-side layout.
  await page.setViewportSize({ width: 640, height: 320 });
  await expectSettingsOverList(page);
  expect(
    await page
      .getByRole('dialog', { name: 'Properties' })
      .evaluate((panel) => panel.scrollHeight > panel.clientHeight),
  ).toBe(true);
  await page.setViewportSize({ width: 860, height: 800 });
  await expectSettingsOverList(page);
  expect(
    await draft.evaluate(
      (node, original) => node === original && document.activeElement === node,
      draftNode,
    ),
  ).toBe(true);
  expect(await draft.inputValue()).toBe('draft text');
  await button(page, 'Views').hover();
  expect(await page.getByRole('tooltip').count()).toBe(0);
  await page.keyboard.press(']');
  expect(await preview.isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await page
    .getByRole('dialog', { name: 'Properties' })
    .waitFor({ state: 'hidden' });
  await expect
    .poll(() => list.evaluate((node) => node === document.activeElement))
    .toBe(true);
  expect(await page.getByRole('tooltip').count()).toBe(0);
  await list.press('.');
  await expectSettingsOverList(page);
  const settings = page.getByRole('dialog', { name: 'View settings' });
  await settings.getByRole('switch', { name: 'Pin to sidebar' }).press('Tab');
  await settings.waitFor({ state: 'hidden' });
  expect(await page.evaluate(() => window.viewFixture.viewWrites())).toBe(0);
}

async function expectSettingsOverList(page: Page) {
  await expect
    .poll(
      () =>
        page
          .locator('.ac-ui-popover[data-width="view-settings"]')
          .evaluate((panel) => {
            const frame = document
              .querySelector('.ac-ui-row-list')!
              .closest('.ac-ui-panes')!;
            const list = frame
              .querySelector('.ac-ui-list-pane')!
              .getBoundingClientRect();
            const lead = frame
              .querySelector('.ac-ui-preview-heading')!
              .getBoundingClientRect();
            const box = panel.getBoundingClientRect();
            return (
              panel.hasAttribute('data-pane-bounded') &&
              box.width > 0 &&
              box.height > 0 &&
              box.left >= list.left &&
              box.top >= list.top &&
              box.right <= list.right &&
              box.bottom <= list.bottom &&
              (box.right <= lead.left || box.bottom <= lead.top)
            );
          })
          .catch(() => false),
      { timeout: 5000 },
    )
    .toBe(true);
}

async function exerciseSettingsWithdrawal(
  page: Page,
  list: Locator,
  preview: Locator,
) {
  const original = preview.getByRole('heading', {
    name: 'Approve launch checklist',
  });
  await original.waitFor();
  await list.press('.');
  const panel = page.getByRole('dialog', { name: 'View settings' });
  await panel.waitFor();
  await page.evaluate(() => window.viewFixture.withdraw(0));
  await original.waitFor({ state: 'detached' });
  expect(await panel.getAttribute('data-pane-bounded')).toBe('true');
  await page.evaluate(() => {
    window.viewFixture.withdraw(1);
    window.viewFixture.withdraw(2);
  });
  await preview.waitFor({ state: 'detached' });
  await expect.poll(() => panel.getAttribute('data-pane-bounded')).toBeNull();
  expect(await panel.isVisible()).toBe(true);
  await page.evaluate(() => window.viewFixture.invalidateView());
  await panel.waitFor({ state: 'detached' });
}

async function toolbarTitleOffset(title: Locator) {
  return title.evaluate((node) => {
    const heading = node.getBoundingClientRect();
    const toolbar = node
      .closest('.ac-ui-shell-toolbar')!
      .getBoundingClientRect();
    return heading.top + heading.height / 2 - toolbar.top - toolbar.height / 2;
  });
}

async function narrowAppearance(page: Page) {
  const content = page.locator('.ac-ui-settings-content');
  const geometry = await content.evaluate((column) => {
    const bounds = column.getBoundingClientRect();
    const controls = [
      ...column.querySelectorAll('.ac-ui-settings-input > :first-child'),
    ];
    const track = column.querySelector('.ac-ui-segments')!;
    return {
      left: bounds.left,
      edges: controls.map((node) => {
        const rect = node.getBoundingClientRect();
        return [rect.left - bounds.left, rect.right - bounds.right];
      }),
      segments: [...track.querySelectorAll('button')].map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          top: rect.top,
          height: rect.height,
          overflow: button.scrollWidth - button.clientWidth,
        };
      }),
    };
  });
  expect(Math.abs(geometry.left - 16)).toBeLessThanOrEqual(1);
  expect(geometry.edges).toHaveLength(12);
  for (const [left, right] of geometry.edges) {
    expect(Math.abs(left!)).toBeLessThanOrEqual(1);
    expect(Math.abs(right!)).toBeLessThanOrEqual(1);
  }
  expect(geometry.segments).toHaveLength(4);
  for (const { top, height, overflow } of geometry.segments) {
    expect(Math.abs(top - geometry.segments[0]!.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(height - geometry.segments[0]!.height)).toBeLessThanOrEqual(
      1,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }
}

const conversationSample = (page: Page) =>
  page.getByRole('region', { name: 'Sample conversation', exact: true });
const followUpGroup = (page: Page) =>
  conversationSample(page).locator(
    '[data-follow-up=true] .ac-ui-timeline-message',
  );
const visibleClock = (clock: Locator) =>
  clock.locator('.ac-ui-timeline-full:visible, .ac-ui-timeline-short:visible');
const conversationFields = [
  ['Avatars', 'Show'],
  ['Dates', 'Relative and calendar'],
  ['Time format', 'System (locale default)'],
  ['Place divider alignment', 'Right'],
  ['Follow-up times', 'Hover or keyboard focus'],
] as const;
const rendered = (locator: Locator) =>
  locator.evaluate(
    (node) =>
      node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === 'visible' &&
      Number(getComputedStyle(node).opacity) > 0,
  );

async function sweepConversationPreferences(
  page: Page,
  release: (success: boolean) => Promise<void>,
) {
  const sample = conversationSample(page);
  const group = page.getByRole('group', { name: 'Conversations', exact: true });
  const avatar = sample.getByText('ME', { exact: true }).first();
  const followUp = followUpGroup(page);
  const mainTime = sample.locator('.ac-ui-timeline-clock').first();
  const followUpTime = followUp.locator('.ac-ui-timeline-clock');
  const clockControl = followUpTime.locator('time');
  const place = sample.locator('.ac-ui-timeline-place').first();
  const date = sample.locator('.ac-ui-timeline-date time').first();
  const before = await sample.ariaSnapshot();
  for (const [name, value] of conversationFields)
    expect(await field(page, name).innerText()).toBe(value);
  expect(await group.getByText('Saved', { exact: true }).count()).toBe(0);
  expect(await avatar.isVisible()).toBe(true);
  expect(await date.innerText()).toBe('Yesterday · Dec 17');
  expect(await date.getAttribute('datetime')).toBe('2026-12-17');
  expect(await visibleClock(mainTime).innerText()).toMatch(/^4:15(?:\sPM)?$/);
  expect(await isCentered()).toBe(false);
  expect(await rendered(followUpTime)).toBe(false);

  function isCentered() {
    return place.evaluate(
      (node) => getComputedStyle(node, '::after').content !== 'none',
    );
  }
  const feedback = (name: string) =>
    group.locator('.ac-ui-settings-control', { has: field(page, name) });
  async function begin(name: string, value: string) {
    await choose(page, name, value);
    await feedback(name).getByText('Saving…', { exact: true }).waitFor();
    expect(await field(page, name).isDisabled()).toBe(true);
  }
  async function confirm(name: string, value: string) {
    await release(true);
    await feedback(name).getByText('Saved', { exact: true }).waitFor();
    expect(await field(page, name).innerText()).toBe(value);
  }
  async function save(name: string, value: string) {
    await begin(name, value);
    await confirm(name, value);
  }

  await begin('Avatars', 'Hide');
  expect(await avatar.isVisible()).toBe(true);
  expect(await field(page, 'Dates').isEnabled()).toBe(true);
  await release(false);
  await feedback('Avatars')
    .getByText('Could not save', { exact: true })
    .waitFor();
  expect(await sample.ariaSnapshot()).toBe(before);
  await feedback('Avatars').getByRole('button', { name: 'Retry save' }).click();
  await feedback('Avatars').getByText('Saving…', { exact: true }).waitFor();
  await confirm('Avatars', 'Hide');
  expect(await avatar.count()).toBe(0);
  expect(
    await sample
      .getByText('Morgan Example', { exact: true })
      .first()
      .isVisible(),
  ).toBe(true);

  const assertTimestamps = async () => {
    expect(await rendered(mainTime)).toBe(true);
    const tree = await sample.ariaSnapshot();
    expect(tree).toMatch(/4:15\sPM/);
    expect(tree).toMatch(/Morgan Example, 4:35\sPM/);
  };
  const tabToFollowUp = async () => {
    await field(page, 'Follow-up times').focus();
    await page.keyboard.press('Tab'); // Lead time is also keyboard reachable.
    await page.keyboard.press('Tab');
  };
  await page.mouse.move(0, 0);
  expect(await rendered(followUpTime)).toBe(false);
  await assertTimestamps();
  const geometry = () =>
    followUpTime.evaluate((node) => {
      const { width, height, x, y } = node.getBoundingClientRect();
      const scroller = node.closest('.ac-ui-settings-scroll')!;
      const { left, top } = scroller.getBoundingClientRect();
      // Tab can scroll Settings to reveal the clock without moving it in the layout.
      return {
        width,
        height,
        x: x - left + scroller.scrollLeft,
        y: y - top + scroller.scrollTop,
      };
    });
  const reserved = await geometry();
  await tabToFollowUp();
  expect(
    await clockControl.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  expect(
    await clockControl.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).toBe('solid');
  expect(await rendered(followUpTime)).toBe(true);
  expect(await geometry()).toEqual(reserved);
  await page.keyboard.press('Tab');
  expect(await rendered(followUpTime)).toBe(false);
  await followUp.hover();
  expect(await rendered(followUpTime)).toBe(true);
  await page.mouse.move(0, 0);
  expect(await rendered(followUpTime)).toBe(false);

  await save('Follow-up times', 'Always');
  await page.mouse.move(0, 0);
  expect(await rendered(followUpTime)).toBe(true);
  await assertTimestamps();
  await tabToFollowUp();
  expect(
    await clockControl.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  await save('Follow-up times', 'Hover or keyboard focus');
  await page.mouse.move(0, 0);
  expect(await rendered(followUpTime)).toBe(false);
  await save('Avatars', 'Show');
  expect(await avatar.isVisible()).toBe(true);

  await save('Dates', 'Relative only');
  expect(await date.innerText()).toBe('Yesterday');
  await save('Dates', 'Calendar only');
  expect(await date.innerText()).toBe('Thu, Dec 17');
  await save('Dates', 'Relative and calendar');
  expect(await date.innerText()).toBe('Yesterday · Dec 17');

  await save('Time format', '24-hour');
  expect(await visibleClock(mainTime).innerText()).toBe('16:15');
  expect(await visibleClock(followUpTime).innerText()).toBe('16:35');
  await save('Time format', '12-hour');
  await assertTimestamps();
  await save('Time format', 'System (locale default)');
  await assertTimestamps();

  await save('Place divider alignment', 'Center');
  expect(await isCentered()).toBe(true);
  await save('Place divider alignment', 'Right');
  expect(await isCentered()).toBe(false);
}

test.each(
  (['light', 'dark'] as const).flatMap((scheme) =>
    ['compact', 'regular'].flatMap((density) =>
      [390, 1280].map((width) => ({ scheme, density, width })),
    ),
  ),
)(
  'Settings field edges at $width, $scheme / $density',
  async ({ scheme, density, width }) => {
    const locale =
      scheme === 'dark' && density === 'regular' && width === 1280
        ? 'en-GB'
        : 'en-US';
    const page = await browser.newPage({
      locale,
      timezoneId: 'UTC',
      viewport: { width, height: 800 },
      colorScheme: scheme,
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5_000);
    const measure = measurements(page);
    const font = density === 'compact' ? 'inter' : 'system';
    try {
      await open(page, scheme, density, font, {
        timeZone: 'America/Los_Angeles',
      });
      const appOffset = await toolbarTitleOffset(
        // Without the left column, the title is the button that lists views.
        width > 900
          ? page.getByRole('heading', { name: 'To do', exact: true })
          : button(page, 'To do, switch view'),
      );
      const invoker = button(page, 'More');
      await invoker.focus();
      await page.keyboard.press('Enter');
      await keyboardClick(page.getByRole('menuitem', { name: /App settings/ }));
      expect(
        await page
          .getByRole('heading', { name: 'Settings › Profile' })
          .evaluate((node) => node === document.activeElement),
      ).toBe(true);
      const title = page.getByRole('heading', { name: 'Settings › Profile' });
      expect(
        await title.evaluate((el) => getComputedStyle(el).outlineStyle),
      ).toBe('none');
      const settingsOffset = await toolbarTitleOffset(title);
      expect(Math.abs(settingsOffset)).toBeLessThanOrEqual(1);
      expect(Math.abs(settingsOffset - appOffset)).toBeLessThanOrEqual(1);
      if (width === 1280) {
        const navLabels = await page
          .getByRole('navigation', { name: 'Settings sections' })
          .locator('.ac-ui-nav-label')
          .evaluateAll((labels) =>
            labels.map((label) => ({
              name: label.textContent,
              left: (() => {
                const range = document.createRange();
                range.selectNodeContents(label.lastChild!);
                return range.getBoundingClientRect().left;
              })(),
            })),
          );
        expect(navLabels.map(({ name }) => name)).toEqual([
          'Back to app',
          'Profile',
          'Sources',
          'AI',
          'Keyboard',
          'Appearance',
        ]);
        for (const { left } of navLabels)
          expect(Math.abs(left - 38)).toBeLessThanOrEqual(1);
      }
      await page.keyboard.press('Tab');
      expect(
        await section(page, 'Back to app').evaluate(
          (node) => node === document.activeElement,
        ),
      ).toBe(true);
      expect(
        await page.getByRole('listbox', { name: 'Conversations' }).count(),
      ).toBe(0);
      await section(page, 'Sources').click();
      await page
        .getByRole('region', { name: 'Sources' })
        .getByText('No sources connected yet.', { exact: true })
        .waitFor();
      await button(page, 'Slack').click();
      await button(page, 'Mark app creation done').click();
      await button(page, 'Mark installation done').click();
      // The tokens stay hidden until the service confirms the checklist write.
      for (const name of ['User OAuth Token', 'App-level token'])
        await page.getByLabel(name, { exact: true }).waitFor();
      await measure('Sources', ['User OAuth Token', 'App-level token']);
      await page
        .getByLabel('User OAuth Token', { exact: true })
        .fill('invented-token');
      await section(page, 'AI').click();
      const mainModel = 'Use for everything';
      await field(page, mainModel).waitFor();
      const aiFields = [
        mainModel,
        'Requests and attention',
        'Summaries and outcomes',
      ];
      await measure('AI', aiFields);
      const metered = 'Sonnet 5.6 · Anthropic API key';
      const release = async (success: boolean) => {
        expect(
          await page.evaluate((ok) => {
            const { finishSave } = window as typeof window & {
              finishSave?: (success: boolean) => void;
            };
            if (!finishSave) return false;
            finishSave(ok);
            return true;
          }, success),
        ).toBe(true);
      };
      await choose(page, mainModel, metered);
      await page.getByText('Saving…', { exact: true }).waitFor();
      await measure('AI', aiFields);
      await release(false);
      await page.getByText('Could not save', { exact: true }).waitFor();
      await measure('AI', aiFields);
      await choose(page, mainModel, metered);
      await page.getByText('Saving…', { exact: true }).waitFor();
      await release(true);
      await page.getByText('Saved', { exact: true }).waitFor();
      await measure('AI', aiFields);

      await button(page, 'Show usage').click();
      await page.getByRole('table', { name: 'AI usage' }).waitFor();
      await measure('AI', [
        ...aiFields,
        'From (UTC)',
        'Until (UTC, exclusive)',
        'Group by',
      ]);
      await section(page, 'Appearance').click();
      const appearance = [
        'Theme mode',
        'Accent',
        'Typeface',
        'Density',
        'Row motion',
        'Speed',
        ...conversationFields.map(([name]) => name),
      ];
      const baseline = await measure('Appearance', appearance);
      const assertAppearancePositions = async () => {
        const current = await measure('Appearance', appearance);
        expect(current.map(({ name }) => name)).toEqual(
          baseline.map(({ name }) => name),
        );
        for (const [index, row] of current.entries())
          expect(
            Math.abs(row.top - baseline[index]!.top),
            row.name,
          ).toBeLessThanOrEqual(1);
      };
      const note = page
        .locator('.ac-ui-settings-control', { has: field(page, 'Accent') })
        .locator('.ac-ui-field-note');
      await choose(page, 'Accent', 'Mauve');
      await note.getByText('Saving…', { exact: true }).waitFor();
      await assertAppearancePositions();
      await release(false);
      await note.getByText('Could not save', { exact: true }).waitFor();
      await assertAppearancePositions();
      await note.getByRole('button', { name: 'Retry save' }).click();
      await note.getByText('Saving…', { exact: true }).waitFor();
      await assertAppearancePositions();
      await release(true);
      const saved = note.getByText('Saved', { exact: true });
      await saved.waitFor();
      expect(
        await saved.evaluate((node) => getComputedStyle(node).animationName),
      ).toBe('none');
      await assertAppearancePositions();
      if (width === 390) {
        await narrowAppearance(page);
        await resizeViewport(page, 360, 800);
        await narrowAppearance(page);
        await resizeViewport(page, width, 800);
      }

      if (scheme === 'light' && density === 'compact' && width === 1280)
        await sweepConversationPreferences(page, release);
      const mainTime = conversationSample(page)
        .locator('.ac-ui-timeline-clock')
        .first();
      expect(await rendered(mainTime)).toBe(true);
      expect(await visibleClock(mainTime).innerText()).toMatch(
        locale === 'en-GB' ? /^16:15$/ : /^4:15(?:\sPM)?$/,
      );
      const followUp = followUpGroup(page).locator('.ac-ui-timeline-clock');
      const control = followUp.locator('time');
      await field(page, 'Follow-up times').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      expect(
        await control.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(
        await control.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).toBe('solid');
      expect(await rendered(followUp)).toBe(true);

      const scope = page.locator('.ac-ui-theme-scope');
      expect(await scope.getAttribute('data-ui-theme')).toBe(scheme);
      expect(await scope.getAttribute('data-ui-font')).toBe(font);
      expect(
        await scope.evaluate((node) => getComputedStyle(node).fontFamily),
      ).toContain(font === 'system' ? 'system-ui' : 'Inter');
      await page.addScriptTag({ path: axe });
      await audit(page);
      await field(page, 'Accent').focus();
      await page.keyboard.press('Enter');
      const menu = page.getByRole('listbox', { name: 'Accent' });
      await menu.waitFor();
      expect(
        await menu.evaluate((node) => getComputedStyle(node).fontFamily),
      ).toContain(font === 'system' ? 'system-ui' : 'Inter');
      await audit(page, menu);
      await page.keyboard.press('Escape');
      await page
        .getByRole('heading', { name: 'Settings › Appearance' })
        .waitFor()
        .catch(async (error: unknown) => {
          throw new Error('After Escape: ' + (await onScreen(page)), {
            cause: error,
          });
        });
      await page.keyboard.press('Escape');
      expect(
        await page
          .getByRole('listbox', { name: 'Conversations' })
          .evaluate((node) => document.activeElement === node),
      ).toBe(true);
    } finally {
      await page.close();
    }
  },
);

const pick = async (page: Page, menu: string, item: string) => {
  await keyboardClick(button(page, menu));
  await page.getByRole('menuitem', { name: item, exact: true }).press('Enter');
};
const focused = (target: Locator) =>
  expect
    .poll(() => target.evaluate((node) => node === document.activeElement))
    .toBe(true);
async function openAi(page: Page, scheme: string, ai: string) {
  await open(page, scheme, 'compact', 'inter', { ai, show: 'AI' });
  await page.addScriptTag({ path: axe });
}

test('Sources keeps rejected-event logging off until it is turned on, from the keyboard', async () => {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
    reducedMotion: 'reduce',
  });
  try {
    await open(page, 'light', 'compact', 'inter', { show: 'Sources' });
    const group = page.getByRole('group', { name: 'Rejected events' });
    const toggle = group.getByRole('switch', {
      name: 'Log events Accomplice can’t read',
    });
    await group
      .locator('[role="switch"][data-state="unchecked"]:enabled')
      .waitFor();
    await toggle.focus();
    await page.keyboard.press('Space');
    // Only a confirmed save moves the switch.
    await group.locator('[role="switch"][data-state="checked"]').waitFor();
    await group.getByText('Saved', { exact: true }).waitFor();
    await section(page, 'Appearance').click();
    await section(page, 'Sources').click();
    await group.locator('[role="switch"][data-state="checked"]').waitFor();
  } finally {
    await page.close();
  }
});

test('AI settings give the recharge warning before enabling AI on restored data', async () => {
  const page = await browser.newPage();
  try {
    await open(page, 'dark', 'compact', 'inter', {
      recovered: 'yes',
      ai: 'off',
      show: 'AI',
    });
    const use = page.getByRole('switch', { name: 'Use AI' });
    await use.waitFor();
    expect(await use.getAttribute('aria-checked')).toBe('false');
    await page
      .getByText(
        'Some checks may run again, and you may be charged again. Your daily limit still applies.',
      )
      .waitFor();
  } finally {
    await page.close();
  }
});

test('AI goes from nothing connected to on, with the keyboard, and shows usage in place', async () => {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 860 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5_000);
  try {
    await openAi(page, 'dark', 'empty');
    await page.getByText('Connect a subscription or an API key').waitFor();
    await audit(page);
    // Leaving the form puts the keyboard back where it came from.
    await pick(page, 'Connect a provider…', 'Another address');
    await focused(page.getByLabel('Name', { exact: true }));
    await keyboardClick(button(page, 'Cancel'));
    await focused(button(page, 'Connect a provider…'));
    await pick(page, 'Connect a provider…', 'OpenRouter');
    const key = page.getByLabel('API key', { exact: true });
    await focused(key);
    await key.fill('invented-key-91c0');
    await key.press('Enter');
    await page.getByText('Pay as you go · Key ending 91c0').waitFor();

    const main = field(page, 'Use for everything');
    await main.focus();
    await main.pressSequentially('sonnet');
    await page
      .getByRole('option', { name: /Sonnet/ })
      .first()
      .waitFor();
    await audit(
      page,
      page.getByRole('listbox', { name: 'Use for everything' }),
    );
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.getByText('Saved', { exact: true }).waitFor();
    expect(await main.inputValue()).toMatch(/Sonnet.* · OpenRouter API key/);
    const use = page.getByRole('switch', { name: 'Use AI' });
    await use.press('Space');
    await expect.poll(() => use.getAttribute('aria-checked')).toBe('true');

    await pick(page, 'Use a different model for…', 'Topics');
    await focused(field(page, 'Topics'));
    await page.keyboard.press('Escape');
    await keyboardClick(button(page, 'Show usage'));
    await page.getByRole('table', { name: 'AI usage' }).waitFor();
    await audit(page);
    await keyboardClick(button(page, 'Hide usage'));
    await focused(button(page, 'Show usage'));
    expect(await page.getByRole('table', { name: 'AI usage' }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

test.each([
  ['dark', 1000],
  ['light', 390],
] as const)(
  'AI warnings, exceptions, and questions fit and pass accessibility in %s at %s',
  async (scheme, width) => {
    const page = await browser.newPage({
      viewport: { width, height: 860 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5_000);
    const fits = async (name: string) =>
      expect(
        await page
          .locator('.ac-ui-settings-scroll')
          .evaluate((node) => node.scrollWidth - node.clientWidth),
        name,
      ).toBeLessThanOrEqual(1);
    try {
      for (const scenario of [
        'multiple-stops',
        'duplicate-accounts',
        'typed-models',
        'embedding-download',
        'review',
      ]) {
        await openAi(page, scheme, scenario);
        await field(page, 'Use for everything').waitFor();
        await fits(scenario);
        await audit(page);
      }
      await openAi(page, scheme, 'incomplete-checks');
      const table = page.getByRole('table', { name: 'Incomplete checks' });
      await table.waitFor();
      const { gaps, lines, between } = await table.evaluate((node) => ({
        // From what a cell holds to the start of the next column.
        between: [...node.querySelectorAll('tbody td:not(:last-child)')].map(
          (cell) =>
            cell.nextElementSibling!.getBoundingClientRect().left -
            Math.max(
              ...[...cell.children].map(
                (item) => item.getBoundingClientRect().right,
              ),
            ),
        ),
        gaps: [...document.querySelectorAll('.ac-ui-settings-heading')].map(
          (heading) => getComputedStyle(heading).marginBlockStart,
        ),
        lines: [...node.querySelectorAll('tbody tr:first-child td')].map(
          (cell) => {
            const text = document.createRange();
            text.selectNodeContents(
              document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode()!,
            );
            return text.getBoundingClientRect().top;
          },
        ),
      }));
      expect(gaps.length).toBeGreaterThan(3);
      expect(new Set(gaps).size, 'space above each heading').toBe(1);
      // The columns stack in a narrow window.
      if (width === 1000) {
        expect(Math.max(...lines) - Math.min(...lines)).toBeLessThan(1);
        expect(Math.min(...between)).toBeGreaterThanOrEqual(16);
      }

      // The warning opens the editor in its entry.
      await openAi(page, scheme, 'multiple-stops');
      await keyboardClick(button(page, 'Replace key…').first());
      await focused(page.getByLabel('New API key', { exact: true }));
      await fits('replace key');
      await audit(page);

      await openAi(page, scheme, 'confirm');
      const question = page.getByRole('dialog');
      await question.waitFor();
      await audit(page, question);
      await page.keyboard.press('Escape');
      await question.waitFor({ state: 'detached' });

      await openAi(page, scheme, 'catalog-paged');
      await pick(page, 'Actions for OpenRouter API key', 'Disconnect…');
      await question.waitFor();
      await page.keyboard.press('Escape');
      await focused(button(page, 'Actions for OpenRouter API key'));
    } finally {
      await page.close();
    }
  },
);

const problems = (page: Page) => button(page, 'Problems');
// Only a pointer that moves is pointing at something.
const point = async (page: Page) => {
  await problems(page).hover({ position: { x: 5, y: 5 } });
  await problems(page).hover();
};
const banner = (page: Page) =>
  page.locator('.ac-ui-shell-content > .ac-ui-banner');
const stopProvider = async (page: Page, reason: string | null) => {
  await page.evaluate(
    (next) =>
      (
        window as unknown as {
          stopProvider(label: string, reason: string | null): void;
        }
      ).stopProvider('Claude', next),
    reason,
  );
  await page.evaluate(() =>
    window.dispatchEvent(new Event('visibilitychange')),
  );
};

test('provider trouble shows in the toolbar and in a banner that stays dismissed until it recurs', async () => {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 860 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5_000);
  const panel = page.getByRole('dialog', { name: 'Needs attention' });
  const list = page.getByRole('listbox', { name: 'Conversations' });
  try {
    await open(page, 'dark', 'compact', 'inter', { ai: 'mixed-stop' });
    await page.addScriptTag({ path: axe });
    await banner(page)
      .getByText('Slack and 2 AI providers have stopped.')
      .waitFor();
    await audit(page);

    // Pointing opens the list without taking the keyboard from the view.
    await focused(list);
    const selected = await list.getAttribute('aria-activedescendant');
    await point(page);
    await panel.waitFor();
    await focused(list);
    await page.keyboard.press('j');
    await expect
      .poll(() => list.getAttribute('aria-activedescendant'))
      .not.toBe(selected);
    await panel.getByText('Slack is disconnected.').hover();
    await page.mouse.move(400, 600);
    await panel.waitFor({ state: 'detached' });
    await focused(list);

    // A click keeps it open and moves into it. Escape gives the icon focus.
    await point(page);
    await panel.waitFor();
    await problems(page).click();
    await focused(panel.getByRole('button', { name: 'Open Sources' }));
    await page.mouse.move(400, 600);
    await audit(page, panel);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await focused(problems(page));

    // Both pages need the owner, so the banner opens the same list.
    await keyboardClick(button(page, 'See problems'));
    await focused(panel.getByRole('button', { name: 'Open Sources' }));
    await panel.getByRole('button', { name: 'Open AI settings' }).click();
    await focused(page.getByRole('heading', { name: 'Settings › AI' }));
    await keyboardClick(button(page, 'Back to app'));

    await button(page, 'Triage').click();
    await page.getByRole('heading', { name: 'Triage' }).waitFor();
    await banner(page).waitFor();
    await button(page, 'See problems').click();
    await panel.getByRole('button', { name: 'Open AI settings' }).click();
    await focused(page.getByRole('heading', { name: 'Settings › AI' }));
    await keyboardClick(button(page, 'Back to app'));
    await page.getByRole('heading', { name: 'Triage' }).waitFor();
    await focused(problems(page));
    await button(page, 'Exit triage').click();

    await keyboardClick(button(page, 'Dismiss warning'));
    await banner(page).waitFor({ state: 'detached' });
    await focused(problems(page));
    await page.reload();
    await problems(page).waitFor();
    expect(await banner(page).count()).toBe(0);

    // It works again, and then stops again.
    await stopProvider(page, null);
    await problems(page).click();
    await expect.poll(() => panel.innerText()).not.toContain('Claude');
    await page.keyboard.press('Escape');
    await stopProvider(page, 'sign-in-required');
    await banner(page)
      .getByText('Claude signed you out. Some things may be missing')
      .waitFor();
    await banner(page)
      .getByRole('button', { name: 'Open AI settings' })
      .waitFor();
  } finally {
    await page.close();
  }
});

test.each([
  ['retrying', 'OpenRouter isn'],
  ['off-with-stop', 'OpenRouter isn'],
  ['unused-provider-stop', 'OpenRouter isn'],
])('%s shows the icon without a banner', async (ai, text) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 860 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5_000);
  try {
    await open(page, 'light', 'compact', 'inter', { ai });
    await problems(page).click();
    const panel = page.getByRole('dialog', { name: 'Needs attention' });
    await panel.getByText(text).waitFor();
    expect(await banner(page).count()).toBe(0);
  } finally {
    await page.close();
  }
});

test('discovers shortcuts from the list, edits without an optimistic change, and manages conflicts and reset', async () => {
  const page = await browser.newPage({
    viewport: { width: 660, height: 850 },
    reducedMotion: 'reduce',
  });
  const reads = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          fixtureReads(): { config: number; sources: number };
        }
      ).fixtureReads(),
    );
  const saved = async () => {
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { finishSave?: unknown }).finishSave ===
        'function',
    );
    await page.evaluate(() =>
      (window as unknown as { finishSave(success: boolean): void }).finishSave(
        true,
      ),
    );
    await page.getByText('Saved', { exact: true }).waitFor();
  };
  const focused = async (locator: Locator) => {
    await page.waitForFunction(
      (el) => document.activeElement === el,
      await locator.elementHandle(),
    );
  };
  const settingsHeadingY = () =>
    page
      .getByRole('heading', { name: 'Navigate', exact: true })
      .evaluate((el) => {
        const scroller = el.closest('.ac-ui-settings-scroll')!;
        return (
          el.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop
        );
      });
  const capRight = (edit: Locator) =>
    edit
      .locator('kbd')
      .evaluateAll((caps) =>
        Math.max(...caps.map((cap) => cap.getBoundingClientRect().right)),
      );
  async function alignedSettingsCaps() {
    const unchanged = await capRight(button(page, 'Edit Previous item'));
    const changed = await capRight(next);
    expect(Number.isFinite(changed)).toBe(true);
    expect(Math.abs(changed - unchanged)).toBeLessThanOrEqual(1);
  }
  const list = page.getByRole('listbox', { name: 'Conversations' });
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  const search = sheet.getByRole('textbox', { name: 'Search shortcuts' });
  const next = button(page, 'Edit Next item');
  try {
    await open(page, 'dark', 'regular', 'system');
    await page.addScriptTag({ path: axe });
    await list.focus();
    const initial = await list.getAttribute('aria-activedescendant');
    expect(initial).not.toBeNull();
    await page.keyboard.press('Alt+j');
    expect(await list.getAttribute('aria-activedescendant')).toBe(initial);
    await page.keyboard.press('j');
    const selection = await list.getAttribute('aria-activedescendant');
    expect(selection).not.toBeNull();
    const preview = page.getByRole('region', { name: 'Preview' });
    await preview.focus();
    await page.keyboard.press(']');
    await preview.waitFor({ state: 'hidden' });
    await focused(list);
    await button(page, 'More').click();
    await page.getByRole('menuitem', { name: /Show preview/ }).click();
    await preview.waitFor();
    expect(await list.getAttribute('aria-activedescendant')).toBe(selection);
    await page.setViewportSize({ width: 1280, height: 850 });
    await list.focus();
    // Playwright's shifted slash reports "/" on this fixture. Send the logical key.
    await page.keyboard.press('?');
    await sheet.waitFor();
    await focused(search);
    const sheetEdges = await sheet.evaluate((dialog) => {
      const input = dialog.querySelector('input')!;
      const search = input.getBoundingClientRect();
      const label = input.labels![0]!.getBoundingClientRect();
      const rows = Array.from(
        dialog.querySelectorAll('.ac-ui-shortcut-row'),
        (row) => ({
          left: row.firstElementChild!.getBoundingClientRect().left,
          right: Math.max(
            ...Array.from(
              row.querySelectorAll('kbd'),
              (cap) => cap.getBoundingClientRect().right,
            ),
          ),
        }),
      );
      return {
        labelAbove: label.bottom <= search.top,
        leftError: Math.max(
          ...rows.map((row) => Math.abs(row.left - search.left)),
        ),
        rightError: Math.max(
          ...rows.map((row) => Math.abs(row.right - search.right)),
        ),
        rowCount: rows.length,
      };
    });
    expect(sheetEdges.rowCount).toBeGreaterThan(1);
    expect(sheetEdges.labelAbove).toBe(true);
    expect(sheetEdges.leftError).toBeLessThanOrEqual(1);
    expect(sheetEdges.rightError).toBeLessThanOrEqual(1);
    await search.fill('down arrow');
    expect(await sheet.getByText('Next item', { exact: true }).count()).toBe(1);
    await search.fill('⌘');
    expect(await sheet.getByText('Undo', { exact: true }).count()).toBe(1);
    await search.fill('not in this list');
    await sheet.getByText('No matching shortcuts').waitFor();
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('role') === 'listbox',
    );
    const before = await reads();
    await page.keyboard.press('?');
    await sheet.getByRole('button', { name: 'Keyboard settings' }).click();
    await next.waitFor();
    await focused(page.getByRole('heading', { name: 'Settings › Keyboard' }));
    expect(await reads()).toEqual(before);
    await audit(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight <= window.innerHeight,
      ),
    ).toBe(true);
    const navigateY = await settingsHeadingY();
    expect(await button(page, 'Reset all').isDisabled()).toBe(true);
    await next.focus();
    await page.keyboard.press('Enter');
    const recorder = page.getByRole('dialog', { name: 'Edit Next item' });
    const first = recorder.getByRole('button', {
      name: /Record step 1 of alternative 1/,
    });
    await first.focus();
    await page.keyboard.press('Alt+j');
    await recorder.getByText('Option combinations aren’t supported').waitFor();
    expect(await first.getAttribute('aria-label')).toContain(': J');
    await recorder.getByRole('button', { name: 'Add alternative' }).click();
    const second = recorder.getByRole('button', {
      name: /Record step 1 of alternative 2/,
    });
    await second.focus();
    await page.keyboard.press('g');
    await recorder
      .getByRole('button', { name: 'Add second step' })
      .last()
      .click();
    await recorder
      .getByRole('button', { name: /Record step 2 of alternative 2/ })
      .focus();
    await page.keyboard.press('j');
    await recorder.getByRole('button', { name: 'Save', exact: true }).click();
    await next.getByText('J or Down arrow').waitFor();
    await saved();
    await next.getByText('J or G then J or Down arrow').waitFor();
    expect(await button(page, 'Reset all').isEnabled()).toBe(true);
    expect(
      Math.abs((await settingsHeadingY()) - navigateY),
    ).toBeLessThanOrEqual(1);
    await alignedSettingsCaps();
    const noteRight = await page
      .getByText('Saved', { exact: true })
      .evaluate((el) => {
        const row = el.closest('.ac-ui-shortcut-row')!;
        return (
          el.getBoundingClientRect().right - row.getBoundingClientRect().right
        );
      });
    expect(noteRight).toBeLessThanOrEqual(0);

    await next.click();
    await recorder
      .getByRole('button', { name: 'Remove alternative 2: G then J' })
      .click();
    await focused(
      recorder.getByRole('button', { name: 'Remove alternative 1: J' }),
    );
    await recorder.getByRole('button', { name: 'Save', exact: true }).click();
    await saved();
    await next.getByText('J or Down arrow').waitFor();

    await next.click();
    await first.focus();
    await page.keyboard.press('e'); // Done uses E.
    await recorder.getByRole('button', { name: 'Save', exact: true }).click();
    await recorder.getByText('Done:', { exact: false }).waitFor();
    await recorder.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await first.getAttribute('aria-label')).toContain(': E');
    expect(
      await page.evaluate(
        () => (window as unknown as { finishSave?: unknown }).finishSave,
      ),
    ).toBeUndefined();
    await recorder.getByRole('button', { name: 'Save', exact: true }).click();
    await recorder.getByRole('button', { name: 'Use here' }).click();
    await saved();
    expect(await button(page, 'Edit Done').textContent()).toBe('Not assigned');
    await next.getByText('E or Down arrow').waitFor();
    await alignedSettingsCaps();

    await button(page, 'Reset all').click();
    await page
      .getByRole('dialog', { name: 'Reset all shortcuts?' })
      .getByRole('button', { name: 'Reset all' })
      .click();
    await saved();
    await next.getByText('J or Down arrow').waitFor();
    await page.evaluate(() =>
      (
        window as unknown as { openNativeShortcuts(): void }
      ).openNativeShortcuts(),
    );
    await sheet.waitFor();
    await audit(page, sheet);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    expect(
      await page.getByRole('heading', { name: 'Settings › Keyboard' }).count(),
    ).toBe(1);
    await button(page, 'Back to app').click();
    await focused(list);
    expect(await list.getAttribute('aria-activedescendant')).toBe(selection);
  } finally {
    await page.close();
  }
}, 45_000);

test.each([1280, 480])(
  'Topics stays in Settings and aligns controls at %s px',
  async (width) => {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
    });
    try {
      await open(
        page,
        width === 1280 ? 'latte' : 'macchiato',
        width === 1280 ? 'compact' : 'regular',
        'inter',
      );
      const invoker = button(page, 'More');
      await invoker.click();
      await page.getByRole('menuitem', { name: /App settings/ }).click();
      const count = () =>
        page.evaluate(() =>
          (window as unknown as { topicReads: () => number }).topicReads(),
        );
      const settings = page.getByRole('heading', {
        name: 'Settings › Profile',
      });
      expect(
        await settings.evaluate((node) => document.activeElement === node),
      ).toBe(true);
      expect(await section(page, 'Profile').getAttribute('aria-current')).toBe(
        'page',
      );
      await button(page, 'Launch').click();
      expect(await count()).toBeGreaterThan(0);
      const name = page.getByRole('textbox', { name: 'Name', exact: true });
      const description = page.getByRole('textbox', { name: 'Description' });
      await name.waitFor();
      const [a, b, c] = await Promise.all([
        name.boundingBox(),
        description.boundingBox(),
        field(page, 'Status').boundingBox(),
      ]);
      expect(a).not.toBeNull();
      for (const rect of [b, c]) {
        expect(Math.abs(a!.x - rect!.x)).toBeLessThanOrEqual(1);
        expect(
          Math.abs(a!.x + a!.width - rect!.x - rect!.width),
        ).toBeLessThanOrEqual(1);
      }
      await choose(page, 'Status', 'Archived');
      await page.getByRole('dialog', { name: 'Archive Launch?' }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      expect(await field(page, 'Status').textContent()).toContain('Active');
      await section(page, 'Back to app').click();
      await page.getByRole('heading', { name: 'To do', exact: true }).waitFor();
      expect(
        await page
          .getByRole('listbox', { name: 'Conversations' })
          .evaluate((node) => document.activeElement === node),
      ).toBe(true);
    } finally {
      await page.close();
    }
  },
);

test('J and K navigate the first view on launch and after reload without a click', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  try {
    await open(page, 'light', 'compact', 'inter');
    const list = page.getByRole('listbox', { name: 'Conversations' });
    const rows = list.getByRole('option');
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await rows.first().waitFor();
      expect(await list.evaluate((el) => el === document.activeElement)).toBe(
        true,
      );
      expect(await rows.first().getAttribute('aria-selected')).toBe('true');
      await page.keyboard.press('j');
      expect(await rows.nth(1).getAttribute('aria-selected')).toBe('true');
      await page.keyboard.press('k');
      expect(await rows.first().getAttribute('aria-selected')).toBe('true');
    }
  } finally {
    await page.close();
  }
});

test.each([
  ['light', 'compact', 1260],
  ['dark', 'regular', 720],
] as const)(
  'ordered preview keeps reading position and purges a withdrawn header (%s, %s)',
  async (scheme, density, width) => {
    const page = await browser.newPage({
      viewport: { width, height: 740 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5000);
    try {
      await open(page, scheme, density, 'inter', { orderedHeader: '1' });
      const preview = page.getByRole('region', { name: 'Preview' });
      const title = preview.getByRole('heading', {
        name: 'Approve launch checklist',
      });
      const toggle = preview.getByRole('button', {
        name: 'Details',
        exact: true,
      });
      const why = preview.getByText('Check the release order.', {
        exact: true,
      });
      await title.waitFor();
      await expect
        .poll(() => preview.evaluate((node) => node.scrollTop))
        .toBe(0);
      await toggle.click();
      await why.waitFor();
      expect(await preview.evaluate((node) => node.scrollTop)).toBe(0);
      expect(
        await toggle.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      await toggle.press('Enter');
      await why.waitFor({ state: 'hidden' });
      expect(
        await toggle.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      await toggle.press('Enter');
      await why.waitFor();

      const list = page.getByRole('listbox', { name: 'Conversations' });
      await list.press('.');
      await page.getByRole('button', { name: /^Properties/ }).click();
      await page.getByRole('button', { name: /Shown when open/ }).click();
      const search = page.getByRole('textbox', { name: 'Search properties' });
      const up = page.getByRole('button', { name: 'Move Details up' });
      await search.fill('state');
      expect(await up.count()).toBe(0);
      await search.clear();
      await page
        .getByText('Title (always shown at the top)', { exact: true })
        .waitFor();
      const reads = await page.evaluate(() =>
        window.viewFixture.previewReads(),
      );
      const savingOrder = page
        .getByRole('dialog', { name: 'Shown when open' })
        .locator('fieldset[aria-busy="true"]');
      await page.evaluate(() => window.viewFixture.holdViewReceipt());
      await up.press('Enter');
      await expect
        .poll(() =>
          preview
            .locator('[data-conversation-details] [data-header-row="state"]')
            .count(),
        )
        .toBe(1);
      // The confirmed order may render before the PATCH receipt arrives.
      expect(await savingOrder.count()).toBe(1);
      expect(await up.getAttribute('aria-disabled')).toBe('true');
      expect(await up.evaluate((node) => node === document.activeElement)).toBe(
        true,
      );
      await page.evaluate(() => window.viewFixture.releaseViewReceipt());
      await savingOrder.waitFor({ state: 'detached' });
      expect(await up.evaluate((node) => node === document.activeElement)).toBe(
        true,
      );
      expect(await page.evaluate(() => window.viewFixture.previewReads())).toBe(
        reads,
      );
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');

      const settingsRow = (label: string) =>
        page.locator('.ac-ui-view-setting-row').filter({
          has: page.getByText(label, { exact: true }),
        });
      const detailsFact = (key: string) =>
        preview.locator(
          '[data-conversation-details] [data-header-row="' + key + '"]',
        );
      const addWhy = page.getByRole('button', { name: 'Add Why to order' });
      const returnWhy = page.getByRole('button', {
        name: 'Return Why to default',
      });
      await addWhy.click();
      await returnWhy.waitFor();
      await detailsFact('whyHeadline').waitFor();

      // Moving Why crosses the unchanged gap; moving the divider back above
      // Why puts it in Details without moving the entry.
      const drag = { sourcePosition: { x: 6, y: 6 } };
      await settingsRow('Why').dragTo(
        settingsRow('Title (always shown at the top)'),
        drag,
      );
      await preview
        .locator('.ac-ui-conversation-lead [data-header-row="whyHeadline"]')
        .waitFor();
      await detailsFact('topAsk').waitFor();
      const divider = page.locator('.ac-ui-view-setting-row[data-divider]');
      await divider.dragTo(settingsRow('Why'), drag);
      await detailsFact('whyHeadline').waitFor();
      expect(
        await preview
          .locator('[data-conversation-details] [data-header-row]')
          .first()
          .getAttribute('data-header-row'),
      ).toBe('whyHeadline');
      await returnWhy.click();
      await addWhy.waitFor();
      await detailsFact('whyHeadline').waitFor();
      expect(await why.count()).toBe(1);
      await divider.dragTo(settingsRow('Top ask'), drag);
      await preview
        .locator('.ac-ui-conversation-lead [data-header-row="topAsk"]')
        .waitFor();
      await page.keyboard.press('Escape');

      const messageOffset = () =>
        preview.evaluate((node) => {
          const dock = node.querySelector(
            '[data-conversation-dock][data-compact]',
          );
          const innerTop = node.getBoundingClientRect().top + node.clientTop;
          const top = dock?.getBoundingClientRect().bottom ?? innerTop;
          const message = [
            ...node.querySelectorAll('[id^="message-ordered-"]'),
          ].find((row) => {
            const rect = row.getBoundingClientRect();
            return rect.bottom > top && rect.top < innerTop + node.clientHeight;
          });
          if (!message) throw new Error('No visible fixture message');
          return {
            id: message.id,
            offset: message.getBoundingClientRect().top - top,
          };
        });
      const expectAnchor = async (
        anchor: Awaited<ReturnType<typeof messageOffset>>,
      ) => {
        const current = await messageOffset();
        expect(current.id).toBe(anchor.id);
        expect(Math.abs(current.offset - anchor.offset)).toBeLessThanOrEqual(1);
      };
      const visibleBelowDock = (target: Locator) =>
        target.evaluate((node) => {
          const port = node.closest<HTMLElement>('[data-preview-scrollport]')!;
          const inset = port.getBoundingClientRect().top + port.clientTop;
          const edge =
            port
              .querySelector('[data-conversation-dock][data-compact]')
              ?.getBoundingClientRect().bottom ?? inset;
          const rect = node.getBoundingClientRect();
          return rect.top >= edge && rect.bottom <= inset + port.clientHeight;
        });
      await preview.evaluate((node) => {
        node.scrollTop = 560;
      });
      const dock = preview.locator('[data-conversation-dock][data-compact]');
      await dock.waitFor();
      expect(
        await dock.evaluate((node) => {
          const port = node.closest<HTMLElement>('[data-preview-scrollport]')!;
          return (
            node.getBoundingClientRect().top -
            (port.getBoundingClientRect().top + port.clientTop)
          );
        }),
      ).toBe(0);
      expect(await title.count()).toBe(1);
      expect(await visibleBelowDock(toggle)).toBe(false);
      const anchor = await messageOffset();
      const late = 'A later detail changed the reviewed wording. '
        .repeat(12)
        .trim();
      await page.evaluate((value) => window.viewFixture.changeWhy(value), late);
      await preview.getByText(late, { exact: true }).waitFor();
      await expectAnchor(anchor);
      await page.setViewportSize({ width, height: 660 });
      await afterOverlayFrames(page);
      await expectAnchor(anchor);

      // The real (non-sticky) button is revealed on focus. Tab from it to a
      // timeline link, then let a controlled native opener rejection add the notice.
      await toggle.focus();
      expect(await visibleBelowDock(toggle)).toBe(true);
      const link = preview.getByRole('link', { name: 'Sample release notes' });
      const focused = () =>
        link.evaluate((node) => node === document.activeElement);
      for (let i = 0; !(await focused()) && i < 30; i++)
        await page.keyboard.press('Tab');
      expect(await focused()).toBe(true);
      expect(await visibleBelowDock(link)).toBe(true);
      // Put the link just below the dock while retaining keyboard focus.
      await link.evaluate((node) => {
        const port = node.closest<HTMLElement>('[data-preview-scrollport]')!;
        const dock = port.querySelector('[data-conversation-dock]')!;
        port.scrollTop +=
          node.getBoundingClientRect().top -
          dock.getBoundingClientRect().bottom -
          24;
      });
      expect(await visibleBelowDock(toggle)).toBe(false);
      const beforeNotice = await messageOffset();
      await page.keyboard.press('Enter');
      const notice = preview.getByText('Could not open link.', { exact: true });
      await notice.waitFor();
      expect(
        await notice.evaluate((node) => {
          const port = node.closest('[data-preview-scrollport]')!;
          const details = port.querySelector(
            '[data-conversation-details]:not([hidden])',
          )!;
          const first = port.querySelector('[id^="message-ordered-"]')!;
          const precedes = (from: Node, to: Node) =>
            !!(
              from.compareDocumentPosition(to) &
              Node.DOCUMENT_POSITION_FOLLOWING
            );
          return (
            precedes(details, node) &&
            !details.contains(node) &&
            precedes(node, first)
          );
        }),
      ).toBe(true);
      await expectAnchor(beforeNotice);
      await page.evaluate((value) => window.viewFixture.changeWhy(value), late);
      await notice.waitFor({ state: 'detached' });
      await expectAnchor(beforeNotice);

      const nextMessage = await preview
        .locator('#' + beforeNotice.id)
        .evaluate((node) => node.nextElementSibling!.id);
      await page.evaluate(
        (id) => window.viewFixture.removeMessage(id),
        beforeNotice.id.slice('message-'.length),
      );
      await preview
        .locator('#' + beforeNotice.id)
        .waitFor({ state: 'detached' });
      await expectAnchor({ id: nextMessage, offset: beforeNotice.offset });

      await page.evaluate(() => {
        window.viewFixture.holdPreview();
        window.viewFixture.changeWhy(
          'This late reply must not restore the old header.',
        );
      });
      await page.waitForFunction(() => window.viewFixture.previewWaiting());
      await page.evaluate(() => window.viewFixture.withdraw(0));
      await title.waitFor({ state: 'detached' });
      expect(await preview.getByText(late, { exact: true }).count()).toBe(0);
      await page.evaluate(() => window.viewFixture.releasePreview());
      // Withdrawal clears the selection. It does not open the next item.
      const empty = preview.getByText('Select an item to preview', {
        exact: true,
      });
      const lateReply = preview.getByText(
        'This late reply must not restore the old header.',
      );
      await empty.waitFor();
      await afterOverlayFrames(page);
      expect(await empty.count()).toBe(1);
      expect(await title.count()).toBe(0);
      expect(await lateReply.count()).toBe(0);
      expect(await preview.locator('[data-header-row]').count()).toBe(0);

      await list.focus();
      await page.keyboard.press('j');
      await preview
        .getByRole('heading', { name: 'Review deployment notes' })
        .waitFor();
      expect(await title.count()).toBe(0);
      expect(await lateReply.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
);

test('ordered preview holds a partway Details toggle and scrolls the minimum in a short pane', async () => {
  const viewport = { width: 1000, height: 740 };
  const page = await browser.newPage({
    viewport,
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5000);
  try {
    await open(page, 'light', 'regular', 'inter', { orderedHeader: '1' });
    const preview = page.getByRole('region', { name: 'Preview' });
    const toggle = preview.getByRole('button', {
      name: 'Details',
      exact: true,
    });
    const firstMessage = preview.locator('#message-ordered-0');
    const firstDetail = preview
      .locator('[data-conversation-details] .ac-ui-conversation-fact-wording')
      .first();
    const geometry = (target: Locator, firstLine = false) =>
      target.evaluate((node, line) => {
        const port = node.closest<HTMLElement>('[data-preview-scrollport]')!;
        const innerTop = port.getBoundingClientRect().top + port.clientTop;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect =
          (line && range.getClientRects()[0]) || node.getBoundingClientRect();
        return {
          top: rect.top - innerTop,
          bottom: rect.bottom - innerTop,
          height: port.clientHeight,
        };
      }, firstLine);
    const scrollTop = () => preview.evaluate((node) => node.scrollTop);
    const scrollTo = (top: number) =>
      preview.evaluate((node, y) => {
        node.scrollTop = y;
      }, top);

    await firstMessage.waitFor();
    await toggle.focus();
    await scrollTo(20);
    const offset = (await geometry(toggle)).top;
    expect(offset).toBeGreaterThan(0);
    const first = await geometry(firstMessage);
    expect(first.bottom).toBeGreaterThan(0);
    expect(first.top).toBeLessThan(first.height);
    await page.keyboard.press('Enter');
    await firstDetail.waitFor();
    expect(Math.abs((await geometry(toggle)).top - offset)).toBeLessThanOrEqual(
      1,
    );
    expect((await geometry(firstMessage)).top).toBeGreaterThan(first.top);
    await page.keyboard.press('Enter');
    await firstDetail.waitFor({ state: 'detached' });
    expect(Math.abs((await geometry(toggle)).top - offset)).toBeLessThanOrEqual(
      1,
    );
    expect(
      await toggle.evaluate((node) => node === document.activeElement),
    ).toBe(true);

    // Measure the first line at zero, then clip just that line. Keep the
    // viewport wide so shortening it does not also rewrap the facts.
    await scrollTo(0);
    await page.keyboard.press('Enter');
    await firstDetail.waitFor();
    expect(await scrollTop()).toBe(0);
    const firstLine = await geometry(firstDetail, true);
    await page.keyboard.press('Enter');
    await firstDetail.waitFor({ state: 'detached' });
    await resizeViewport(
      page,
      viewport.width,
      viewport.height - firstLine.height + Math.floor(firstLine.bottom - 8),
    );
    await afterOverlayFrames(page);
    const { height: shortHeight, bottom: toggleBottom } =
      await geometry(toggle);
    expect(toggleBottom).toBeLessThanOrEqual(shortHeight);
    expect(shortHeight).toBeLessThan(firstLine.bottom);
    expect(await scrollTop()).toBe(0);
    await page.keyboard.press('Enter');
    await firstDetail.waitFor();
    expect(await scrollTop()).toBe(Math.ceil(firstLine.bottom - shortHeight));
    const revealed = await geometry(firstDetail, true);
    expect(revealed.bottom).toBeLessThanOrEqual(revealed.height);
    expect((await geometry(toggle)).top).toBeGreaterThanOrEqual(0);
  } finally {
    await page.close();
  }
});

test('All keeps its list, selection, preview and scroll until coverage is held', async () => {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5000);
  try {
    await open(page, 'light', 'compact', 'inter', { longAll: '1' });
    await button(page, 'All conversations').click();
    const list = page.getByRole('listbox', { name: 'Conversations' });
    const selected = list
      .getByRole('option')
      .filter({ has: page.getByText('Extra review 12', { exact: true }) });
    const preview = page.getByText('Preview for Extra review 12', {
      exact: true,
    });
    // Visibility alone doesn't establish a nonzero list offset.
    await selected.evaluate((node) =>
      node.scrollIntoView({
        block: 'center',
        inline: 'nearest',
        behavior: 'instant',
      }),
    );
    await selected.click();
    await preview.waitFor();
    await page.waitForFunction(() => window.viewFixture.followingAll());
    const mounted = await list.elementHandle();
    const selection = await list.getAttribute('aria-activedescendant');
    const offset = await list.evaluate((node) => node.scrollTop);
    expect(offset).toBeGreaterThan(0);
    expect(selection).toBeTruthy();
    expect(await selected.getAttribute('aria-selected')).toBe('true');
    const snapshots = await page.evaluate(() =>
      window.viewFixture.allSnapshots(),
    );
    expect(snapshots).toBeGreaterThan(0);

    await page.evaluate(() => {
      window.viewFixture.arrive(true);
      window.viewFixture.receiptOnly();
      window.viewFixture.rename(35, 'A normal edit at the end');
    });
    await list.getByRole('option', { name: /New input arrived/ }).waitFor();
    await list
      .getByRole('option', { name: /A normal edit at the end/ })
      .waitFor();
    expect(await list.evaluate((node, old) => node === old, mounted)).toBe(
      true,
    );
    expect(await list.getAttribute('aria-activedescendant')).toBe(selection);
    expect(await selected.getAttribute('aria-selected')).toBe('true');
    expect(await list.evaluate((node) => node.scrollTop)).toBe(offset);
    expect(await preview.count()).toBe(1);
    expect(await page.evaluate(() => window.viewFixture.allSnapshots())).toBe(
      snapshots,
    );

    await page.evaluate(() => {
      window.viewFixture.withdraw(15);
      window.viewFixture.holdAll();
    });
    await preview.waitFor({ state: 'hidden' });
    await selected.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      (n) => window.viewFixture.allSnapshots() > n,
      snapshots,
    );
    expect(await list.getByRole('option').count()).toBe(0);
    await page.evaluate(() => window.viewFixture.releaseAll());
    await list
      .getByRole('option', { name: /A normal edit at the end/ })
      .waitFor();
    expect(await selected.count()).toBe(0);
    expect(await preview.count()).toBe(0);
  } finally {
    await page.close();
  }
});

test('Catch up keeps the opened reader through successive settings snapshots', async () => {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5000);
  try {
    await open(page, 'light', 'compact', 'inter');
    await page.evaluate(() => window.viewFixture.watch(1));
    await button(page, 'All conversations').click();
    await page
      .getByRole('navigation', { name: 'Conversation views' })
      .getByRole('button', { name: /^Catch up/ })
      .click();
    const list = page.getByRole('listbox', { name: 'Conversations' });
    const chosen = list.getByRole('option').filter({
      has: page.getByText('Read rollout digest', { exact: true }),
    });
    await chosen.click();
    await page.waitForFunction(() => window.viewFixture.opened(3));
    await button(page, 'More').click();
    await page.getByRole('menuitem', { name: 'View settings' }).click();
    const pin = page.getByRole('switch', { name: 'Pin to sidebar' });
    for (const state of ['true', 'false']) {
      await pin.click();
      await page.waitForFunction(
        (expected) =>
          document
            .querySelector('[aria-label="Pin to sidebar"]')
            ?.getAttribute('aria-checked') === expected,
        state,
      );
      await page.evaluate(() => window.viewFixture.holdView('catch-up'));
      await chosen.waitFor({ state: 'hidden' });
      await page.evaluate(() => window.viewFixture.releaseAll());
      await chosen.waitFor();
      expect(await chosen.getAttribute('aria-selected')).toBe('true');
      expect(
        await page
          .getByRole('heading', { name: 'Read rollout digest' })
          .count(),
      ).toBe(1);
      expect(await page.evaluate(() => window.viewFixture.opened(1))).toBe(
        false,
      );
    }
  } finally {
    await page.close();
  }
});

test.each([1280, 1024, 760, 390])(
  'every view is reachable with the left column hidden at %s px',
  async (width) => {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5000);
    try {
      await open(page, 'light', 'regular', 'inter');
      const column = page.locator('.ac-ui-shell-views');
      const box = async (target: Locator) => (await target.boundingBox())!;
      if (width > 900) {
        await page.mouse.move(100, 300);
        await page.keyboard.press('[');
        await column.waitFor({ state: 'detached' });
        // The first approach to the edge counts, though the column closed
        // under the pointer.
        await page.mouse.move(400, 300);
        await page.mouse.move(4, 300);
        await column.waitFor();
        await page.mouse.move(600, 300);
        await column.waitFor({ state: 'detached' });
      }
      const title = button(page, 'To do, switch view');
      await title.press('Enter');
      const menu = page.getByRole('menu', { name: 'All views' });
      await menu.getByRole('menuitemradio', { name: 'All' }).press('Enter');
      await page
        .getByRole('heading', { name: 'Conversations', exact: true })
        .waitFor({ state: 'attached' });
      const chips = page.getByRole('navigation', {
        name: 'Conversation views',
      });
      await chips
        .getByRole('button', { name: /^All/, pressed: true })
        .waitFor();
      if (width >= 760)
        await chips.getByRole('button', { name: /^Catch up/ }).waitFor();
      else await button(page, '2 more…').waitFor();
      const last = await box(chips);
      const actions = await box(page.locator('.ac-ui-shell-actions'));
      expect(last.x + last.width).toBeLessThanOrEqual(actions.x);
      const search = page.getByRole('searchbox');
      if (await search.isVisible())
        expect(last.x + last.width).toBeLessThanOrEqual((await box(search)).x);

      // Notices never sit on the buttons they are about.
      await button(page, 'Triage').click();
      await button(page, 'Mute').click();
      const notice = page.locator('.ac-ui-toast');
      await notice.waitFor();
      for (const name of ['Done', 'Mute'])
        await button(page, name).click({ trial: true });
      const [mute, placed] = [
        await box(button(page, 'Mute')),
        await box(notice),
      ];
      expect(
        placed.x >= mute.x + mute.width || placed.y + placed.height <= mute.y,
      ).toBe(true);
      expect(placed.x + placed.width).toBeLessThanOrEqual(width);
    } finally {
      await page.close();
    }
  },
  20_000,
);

test.each(['compact', 'regular'])(
  'Browse keeps the active view, search center and distinct focus at %s density',
  async (density) => {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(5000);
    try {
      await open(page, 'light', density, 'inter');
      await button(page, 'All conversations').click();
      const list = page.getByRole('listbox', { name: 'Conversations' });
      await list.waitFor();
      await expect
        .poll(() => list.evaluate((node) => node === document.activeElement))
        .toBe(true);
      await page.keyboard.press('j');
      expect(
        await list.getByRole('option').nth(1).getAttribute('aria-selected'),
      ).toBe('true');
      await page.keyboard.press('k');
      await button(page, 'More').press('Enter');
      await page.getByRole('menu', { name: 'More' }).waitFor();
      await page.keyboard.press('Escape');
      await expect
        .poll(() =>
          button(page, 'More').evaluate(
            (node) => node === document.activeElement,
          ),
        )
        .toBe(true);
      expect(await page.getByRole('tooltip').count()).toBe(0);
      await button(page, 'More').click();
      await page.getByRole('menuitem', { name: /View settings/ }).click();
      await page.getByRole('dialog', { name: 'View settings' }).waitFor();
      await page.keyboard.press('Escape');
      // A conversation is selected, so its shortcuts work at once.
      await expect
        .poll(() => list.evaluate((node) => node === document.activeElement))
        .toBe(true);
      await page.keyboard.press('j');
      expect(
        await list.getByRole('option').nth(1).getAttribute('aria-selected'),
      ).toBe('true');
      await page.keyboard.press('k');
      expect(await page.getByRole('tooltip').count()).toBe(0);
      await button(page, 'More').click();
      await page.getByRole('menuitem', { name: /View settings/ }).click();
      const dialog = page.getByRole('dialog', { name: 'View settings' });
      await dialog.getByRole('switch').press('Tab');
      await dialog.waitFor({ state: 'hidden' });
      expect(
        await button(page, 'More').evaluate(
          (node) => node === document.activeElement,
        ),
      ).toBe(false);
      const chips = page.getByRole('navigation', {
        name: 'Conversation views',
      });
      await chips
        .getByRole('button', { name: /^All/, pressed: true })
        .waitFor();
      const search = (await page.getByRole('searchbox').boundingBox())!;
      const content = (await page
        .locator('.ac-ui-shell-content')
        .boundingBox())!;
      expect(
        Math.abs(search.x + search.width / 2 - content.x - content.width / 2),
      ).toBeLessThanOrEqual(1);
      expect((await button(page, 'Triage').boundingBox())!.x).toBeGreaterThan(
        search.x + search.width,
      );
      const first = page.getByRole('option', {
        name: /Approve launch checklist/,
      });
      await first.click();
      await page.getByText('The draft is ready for review.').waitFor();
      expect(
        await first.evaluate((el) => getComputedStyle(el).outlineStyle),
      ).toBe('none');
      expect(
        await page
          .getByRole('list', { name: 'Messages', exact: true })
          .locator('.ac-ui-timeline-clock time')
          .getAttribute('datetime'),
      ).toBe('2026-12-02T19:00:00.000Z');
      for (const width of [880, 680, 360]) {
        await page.setViewportSize({ width, height: 700 });
        const active = chips.getByRole('button', {
          name: /^All/,
          pressed: true,
        });
        await active.waitFor();
        // The chips collapse on a resize observation after the viewport changes.
        // Read both boxes in one frame and wait for the settled layout.
        const triage = await button(page, 'Triage').elementHandle();
        await expect
          .poll(() =>
            active.evaluate((el, other) => {
              const chip = el.getBoundingClientRect();
              return chip.width > 0
                ? other!.getBoundingClientRect().left - chip.right
                : Number.NEGATIVE_INFINITY;
            }, triage),
          )
          .toBeGreaterThanOrEqual(0);
        const more = button(page, 'More');
        await expect
          .poll(async () => (await more.boundingBox())?.x ?? Infinity)
          .toBeLessThan(width);
      }
    } finally {
      await page.close();
    }
  },
);

test('Appearance demonstrates new motion, lets the user stop it and keeps sample navigation local', async () => {
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  try {
    await open(page, 'dark', 'compact', 'inter');
    await button(page, 'More').click();
    await page.getByRole('menuitem', { name: /App settings/ }).click();
    await section(page, 'Appearance').click();
    const sample = page.getByRole('listbox', { name: 'Sample conversations' });
    const rows = sample.getByRole('option');
    await sample.press('j');
    expect(await rows.nth(1).getAttribute('aria-selected')).toBe('true');
    await sample.press('k');
    expect(await rows.first().getAttribute('aria-selected')).toBe('true');
    await page.getByText('Lift', { exact: true }).click();
    await button(page, 'Stop').waitFor();
    await sample
      .locator('[data-row-motion]')
      .first()
      .waitFor({ state: 'attached', timeout: 3000 });
    await button(page, 'Stop').click();
    await button(page, 'Replay').waitFor();
    await button(page, 'Replay').click();
    await button(page, 'Stop').waitFor();
  } finally {
    await page.close();
  }
});
