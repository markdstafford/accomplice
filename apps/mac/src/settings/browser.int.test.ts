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

async function open(page: Page, scheme: string, density: string, font: string) {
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
  await page.goto(
    origin +
      '/' +
      entry +
      '?scheme=' +
      scheme +
      '&density=' +
      density +
      '&font=' +
      font,
  );
  await page.getByRole('heading', { name: 'Scratch view' }).waitFor();
}

const section = (page: Page, label: string) =>
  page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: label, exact: true });
const tab = (page: Page, name: string) =>
  page.getByRole('tab', { name, exact: true });
const field = (page: Page, name: string) =>
  page.getByRole('combobox', { name, exact: true });
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });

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

function measurements(page: Page) {
  const edges = new Map<string, [number, number]>();
  return async (section: string, required: string[]) => {
    const rows = await page
      .locator('.ac-ui-settings-content')
      .evaluate((content) => {
        const start = content.getBoundingClientRect().left;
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
                row?.querySelector('label')?.textContent,
              left: rect.left - start,
              right: rect.right - start,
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
  };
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
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      colorScheme: scheme,
      reducedMotion: 'reduce',
    });
    const measure = measurements(page);
    const font = density === 'compact' ? 'inter' : 'system';
    try {
      await open(page, scheme, density, font);
      const invoker = button(page, 'App settings');
      await invoker.focus();
      await page.keyboard.press('Enter');
      expect(
        await page
          .getByRole('heading', { name: 'Settings › Sources' })
          .evaluate((node) => node === document.activeElement),
      ).toBe(true);
      await page.keyboard.press('Tab');
      expect(
        await section(page, 'Back to app').evaluate(
          (node) => node === document.activeElement,
        ),
      ).toBe(true);
      expect(
        await page.getByRole('listbox', { name: 'Scratch items' }).count(),
      ).toBe(0);
      await button(page, 'Slack').click();
      await button(page, 'Mark app creation done').click();
      await button(page, 'Mark installation done').click();
      await measure('Sources', ['User OAuth Token', 'App-level token']);
      await page
        .getByLabel('User OAuth Token', { exact: true })
        .fill('invented-token');
      await section(page, 'AI').click();
      await field(page, 'Embedding profile').waitFor();
      await measure('AI', ['Embedding profile', 'Grouping judge profile']);
      await choose(page, 'Embedding profile', 'Alternate');
      const release = async (success: boolean) =>
        page.evaluate(
          (ok) =>
            (
              window as typeof window & {
                finishSave?: (success: boolean) => void;
              }
            ).finishSave?.(ok),
          success,
        );
      await page.getByText('Saving…', { exact: true }).waitFor();
      await measure('AI', ['Embedding profile']);
      await release(false);
      await page.getByText('Could not save', { exact: true }).waitFor();
      await measure('AI', ['Embedding profile']);
      await choose(page, 'Embedding profile', 'Alternate');
      await page.getByText('Saving…', { exact: true }).waitFor();
      await release(true);
      await page.getByText('Saved', { exact: true }).waitFor();
      await measure('AI', ['Embedding profile']);

      await tab(page, 'Profiles').click();
      await button(page, 'Add profile').click();
      await measure('AI', [
        'Name',
        'Model',
        'Endpoint',
        'Kind',
        'Output limit',
        'Effort',
        'Adaptive thinking',
      ]);
      await choose(page, 'Kind', 'Embedding');
      await measure('AI', [
        'Name',
        'Kind',
        'Target',
        'Model',
        'Endpoint',
        'Pinned model version',
        'Dimension',
        'Unit recipe',
        'Topic recipe',
      ]);
      await choose(page, 'Target', 'Local runtime');
      await measure('AI', [
        'Name',
        'Target',
        'Model filename',
        'Checksum',
        'Dimension',
        'Unit recipe',
        'Topic recipe',
      ]);
      await tab(page, 'Endpoints and credentials').click();
      await button(page, 'Add endpoint').click();
      await measure('AI', [
        'Name',
        'Protocol',
        'Base address',
        'Credential',
        'Credential name',
        'Provider key',
      ]);
      await page
        .getByLabel('Base address', { exact: true })
        .fill('http://127.0.0.1:9090');
      await measure('AI', ['Allow unencrypted loopback']);
      await tab(page, 'Usage').click();
      await page.getByRole('table', { name: 'AI usage' }).waitFor();
      await measure('AI', ['From (UTC)', 'Until (UTC, exclusive)', 'Group by']);
      await section(page, 'Appearance').click();
      const appearance = [
        'Theme mode',
        'Accent',
        'Typeface',
        'Density',
        'Row motion',
        'Speed',
      ];
      await measure('Appearance', appearance);
      await choose(
        page,
        'Density',
        density === 'regular' ? 'Compact' : 'Regular',
      );
      await page.getByText('Saving…', { exact: true }).waitFor();
      await measure('Appearance', appearance);
      await release(false);
      await page.getByText('Could not save', { exact: true }).waitFor();
      await measure('Appearance', appearance);
      await choose(page, 'Accent', 'Mauve');
      await page.getByText('Saving…', { exact: true }).waitFor();
      await release(true);
      const saved = page.getByText('Saved', { exact: true });
      await saved.waitFor();
      expect(
        await saved.evaluate((node) => getComputedStyle(node).animationName),
      ).toBe('none');
      await measure('Appearance', appearance);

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
        .waitFor();
      await page.keyboard.press('Escape');
      expect(
        await invoker.evaluate((node) => document.activeElement === node),
      ).toBe(true);
    } finally {
      await page.close();
    }
  },
);
