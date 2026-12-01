import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pairings } from '../tokens/pairings.ts';
import { shippedTheme } from '../tokens/shipped.ts';

const require = createRequire(import.meta.url);
const axe = require.resolve('axe-core/axe.min.js');
const schemeColor = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const previewBackground = (scheme: 'light' | 'dark') =>
  schemeColor(shippedTheme(scheme).colors.bg);
let browser: Browser;
let server: ViteDevServer;
let url: string;

beforeAll(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    server: { port: 0 },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string')
    throw new Error('Lab Vite server did not bind');
  url = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function audit(page: Page, context: string) {
  const defects = await page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run(): Promise<{
          violations: Array<{ id: string; nodes: Array<{ target: string[] }> }>;
        }>;
      };
    };
    const results = await axe.run();
    return results.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map(({ target }) => target),
    }));
  });
  expect(defects, context).toEqual([]);
}

test.each([
  ['light', 'compact'],
  ['light', 'regular'],
  ['dark', 'compact'],
  ['dark', 'regular'],
] as const)(
  '%s / %s: scoped previews, measurements and axe',
  async (scheme, density) => {
    const page = await browser.newPage({ colorScheme: scheme });
    const requests: Array<{ url: string; kind: string }> = [];
    page.on('request', (request) =>
      requests.push({ url: request.url(), kind: request.resourceType() }),
    );
    try {
      await page.goto(url);
      await page.addScriptTag({ path: axe });
      const lab = page.getByRole('main');
      expect(await lab.getAttribute('data-ui-density')).toBe('compact');
      const densityControl = page.getByLabel('Density');
      await densityControl.selectOption(density);
      await expect
        .poll(() => lab.getAttribute('data-ui-density'))
        .toBe(density);
      expect(
        await lab.evaluate((element) => {
          const css = getComputedStyle(element);
          return [
            css.colorScheme,
            css.backgroundColor,
            css.fontSize,
            css.getPropertyValue('--ui-control-size'),
          ];
        }),
      ).toEqual([
        scheme,
        previewBackground(scheme),
        density === 'regular' ? '14px' : '13px',
        density === 'regular' ? '32px' : '28px',
      ]);
      expect(
        await page.getByRole('button', { name: 'Close lab' }).count(),
      ).toBe(0);

      const panels = page.locator('[data-preview]');
      expect(
        await panels.evaluateAll((elements) =>
          elements.map((panel) => {
            const css = getComputedStyle(panel);
            return [
              css.colorScheme,
              css.backgroundColor,
              panel.getBoundingClientRect().top,
            ];
          }),
        ),
      ).toEqual([
        [
          'light',
          previewBackground('light'),
          await panels.first().evaluate((e) => e.getBoundingClientRect().top),
        ],
        [
          'dark',
          previewBackground('dark'),
          await panels.first().evaluate((e) => e.getBoundingClientRect().top),
        ],
      ]);
      expect(
        await page.getByRole('cell', { name: 'Pass', exact: true }).count(),
      ).toBe(pairings.length * 2);
      const pageHeading = lab.getByRole('heading', { level: 1 });
      const lightHeading = panels.first().getByRole('heading', { level: 2 });
      const textEdge = await pageHeading.evaluate(
        (e) => e.getBoundingClientRect().left,
      );
      expect(
        await lightHeading.evaluate((e) => e.getBoundingClientRect().left),
      ).toBe(textEdge);
      for (const [index, preview] of (await panels.all()).entries()) {
        for (const label of [
          'compact · 13px · Item 123',
          `base · ${density === 'regular' ? '14px' : '13px'} · Item 123`,
          'Space 3 · 12px',
          'Radius: panel · 8px',
          `Size: control · ${density === 'regular' ? '32px' : '28px'}`,
          `Size: row · ${density === 'regular' ? '40px' : '32px'}`,
          `Size: toolbar · ${density === 'regular' ? '44px' : '40px'}`,
          'Size: chat column · 320px',
        ]) {
          expect(
            await preview.getByText(label, { exact: true }).count(),
            label,
          ).toBe(1);
        }
        const radius = preview.locator('.ui-lab-radius').first();
        expect((await radius.boundingBox())?.width).toBeGreaterThanOrEqual(40);
        const accent = schemeColor(
          shippedTheme(index === 0 ? 'light' : 'dark').colors.accent,
        );
        const swatchColors = await preview
          .locator('.ui-lab-space, .ui-lab-radius')
          .evaluateAll((elements) =>
            elements.map(
              (element) => getComputedStyle(element).backgroundColor,
            ),
          );
        expect([...new Set(swatchColors)]).toEqual([accent]);
      }

      const firstPair = panels.first().getByRole('row').nth(1);
      expect(await firstPair.innerText()).toMatch(
        /text on bg\s+\d+\.\d+:1\s+4\.5:1\s+Pass/,
      );
      expect(
        await firstPair.locator('.ui-lab-swatch').evaluate((element) => {
          const css = getComputedStyle(element);
          return [css.color, css.backgroundColor];
        }),
      ).toEqual([
        schemeColor(shippedTheme('light').colors.text),
        previewBackground('light'),
      ]);

      const loadedFonts = await page.evaluate(async () => {
        const fonts = await Promise.all([
          document.fonts.load('13px Inter'),
          document.fonts.load('13px "Fira Code"'),
        ]);
        return fonts.map((faces) =>
          faces.some((face) => face.status === 'loaded'),
        );
      });
      expect(loadedFonts).toEqual([true, true]);
      const fonts = await lab.evaluate((element) => {
        const code = element.querySelector('code')!;
        const before = [
          getComputedStyle(element).fontFamily,
          getComputedStyle(code).fontFamily,
        ];
        element.setAttribute('data-ui-font', 'system');
        const reading = [
          getComputedStyle(element).fontFamily,
          getComputedStyle(code).fontFamily,
        ];
        element.removeAttribute('data-ui-font');
        return { before, reading };
      });
      expect(fonts.before[0]).toContain('Inter');
      expect(fonts.reading[0]).not.toContain('Inter');
      expect(fonts.reading[0]).toContain('system-ui');
      expect(fonts.before[1]).toContain('Fira Code');
      expect(fonts.reading[1]).toBe(fonts.before[1]);

      await audit(page, `${scheme}/${density}`);
      const accentPicker = page.getByRole('button', { name: /Accent: mauve/i });
      await accentPicker.press('Enter');
      const picker = page.getByRole('dialog', { name: 'Preview accent' });
      await picker.waitFor();
      expect(
        await picker.evaluate((element) => {
          const css = getComputedStyle(element);
          return [css.colorScheme, css.backgroundColor];
        }),
      ).toEqual([
        scheme,
        schemeColor(shippedTheme(scheme).colors['overlay-bg']),
      ]);
      const mauve = picker.getByRole('radio', { name: 'mauve' });
      await expect
        .poll(() =>
          mauve.evaluate((element) => element === document.activeElement),
        )
        .toBe(true);
      await audit(page, `${scheme}/${density} with accent picker`);
      await mauve.press('ArrowRight');
      const red = picker.getByRole('radio', { name: 'red', exact: true });
      await expect.poll(() => red.isChecked()).toBe(true);
      await expect
        .poll(() =>
          panels.evaluateAll((elements) =>
            elements.map((panel) =>
              getComputedStyle(panel).getPropertyValue('--color-accent'),
            ),
          ),
        )
        .toEqual([
          shippedTheme('light', 'red').colors.accent,
          shippedTheme('dark', 'red').colors.accent,
        ]);
      expect(
        await lab.evaluate((element) =>
          getComputedStyle(element).getPropertyValue('--color-accent'),
        ),
      ).toBe(shippedTheme(scheme).colors.accent);

      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      const accentRed = page.getByRole('button', { name: /Accent: red/i });
      await expect
        .poll(() =>
          accentRed.evaluate((element) => element === document.activeElement),
        )
        .toBe(true);
      await page.emulateMedia({
        colorScheme: scheme === 'light' ? 'dark' : 'light',
      });
      await expect
        .poll(() =>
          lab.evaluate((element) => getComputedStyle(element).colorScheme),
        )
        .toBe(scheme === 'light' ? 'dark' : 'light');
      expect(await densityControl.inputValue()).toBe(density);
      expect(
        await page.getByRole('button', { name: /Accent: red/i }).count(),
      ).toBe(1);
      expect(
        await panels.evaluateAll((elements) =>
          elements.map((panel) => getComputedStyle(panel).colorScheme),
        ),
      ).toEqual(['light', 'dark']);

      expect(
        requests.every(
          (request) =>
            new URL(request.url).origin === url &&
            !['fetch', 'xhr'].includes(request.kind),
        ),
        JSON.stringify(requests),
      ).toBe(true);
      expect(
        requests.filter(({ kind }) => kind === 'font').length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      await page.close();
    }
  },
  30_000,
);

test('the comparison scrolls at narrow widths and OS reduced motion wins', async () => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 700 },
    reducedMotion: 'reduce',
  });
  try {
    await page.goto(url);
    const compare = page.getByRole('region', {
      name: 'Light and dark comparison',
    });
    expect(
      await compare.evaluate(
        (element) => element.scrollWidth > element.clientWidth,
      ),
    ).toBe(true);
    const noPageOverflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth === innerWidth);
    expect(await noPageOverflow()).toBe(true);
    const accent = page.getByRole('button', { name: /Accent/ });
    const picker = page.getByRole('dialog');
    await accent.press('Enter');
    await picker.waitFor();
    expect(await noPageOverflow()).toBe(true);
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await expect
      .poll(() =>
        accent.evaluate((element) => element === document.activeElement),
      )
      .toBe(true);

    const reduce = page.getByRole('checkbox', { name: /Reduced motion/ });
    expect(await reduce.isChecked()).toBe(true);
    expect(await reduce.isDisabled()).toBe(true);
    const time = () =>
      page
        .locator('.ui-lab-motion-track span')
        .evaluate((element) => getComputedStyle(element).transitionDuration);
    expect(await time()).toBe('0s');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(() => reduce.isEnabled()).toBe(true);
    await expect.poll(time).toBe('0.12s');
    await reduce.press('Space');
    await expect.poll(time).toBe('0s');
  } finally {
    await page.close();
  }
});
