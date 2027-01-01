import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import type { Browser, Locator, Page } from 'playwright-core';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { shellGeometry } from '../index.ts';
import { pairings } from '../tokens/pairings.ts';
import { ratio } from '../tokens/contrast.ts';
import { shippedTheme } from '../tokens/shipped.ts';

import {
  actions,
  variants,
  actionStates,
  fields,
  fieldStates,
  choices,
  choiceStates,
  badgeTones,
  iconToggles,
  overlays,
  requiredSpecimens,
} from './required-specimens.test-support.ts';

const require = createRequire(import.meta.url);
const axe = require.resolve('axe-core/axe.min.js');
const hangGuardMs = 12_000;
const schemeColor = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const previewBackground = (scheme: 'light' | 'dark') =>
  schemeColor(shippedTheme(scheme).colors.bg);
let browser: Browser;
let server: ViteDevServer;
let url: string;
const toastTestUrl = () => new URL('?test-no-toast-expiry=1', url).href;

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

async function newPage(options?: Parameters<Browser['newPage']>[0]) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(hangGuardMs);
  return page;
}

function poll<T>(
  callback: () => T | Promise<T>,
  options?: Parameters<typeof expect.poll>[1],
) {
  return expect.poll(callback, { ...options, timeout: hangGuardMs });
}

async function audit(page: Page, context: string, overlay?: Locator) {
  // Check the full page at rest. Modal primitives hide the rest of the page
  // from AT while trapping focus; audit the active subtree when a layer is open.
  const defects = await page.evaluate(
    async (surface) => {
      const { axe } = window as unknown as {
        axe: {
          run(surface?: Element): Promise<{
            violations: Array<{
              id: string;
              nodes: Array<{ target: string[] }>;
            }>;
          }>;
        };
      };
      const results = await axe.run(surface ?? undefined);
      return results.violations.map(({ id, nodes }) => ({
        id,
        targets: nodes.map(({ target }) => target),
      }));
    },
    overlay ? await overlay.elementHandle() : null,
  );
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
    const page = await newPage({ colorScheme: scheme });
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
      await poll(() => lab.getAttribute('data-ui-density')).toBe(density);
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
      const lightHeading = panels
        .first()
        .getByRole('heading', { level: 2, name: 'Light · Latte', exact: true });
      const textEdge = await pageHeading.evaluate(
        (e) => e.getBoundingClientRect().left,
      );
      expect(
        await lightHeading.evaluate((e) => e.getBoundingClientRect().left),
      ).toBe(textEdge);
      for (const [index, preview] of (await panels.all()).entries()) {
        const timeline = preview.locator('.ac-ui-timeline').first();
        expect(
          await timeline.getByRole('list', { name: 'Messages' }).count(),
        ).toBe(1);
        expect(
          await timeline
            .getByText('Place unavailable', { exact: true })
            .count(),
        ).toBe(1);
        expect(
          await timeline
            .locator('[data-follow-up=true] time[tabindex="0"]')
            .count(),
        ).toBe(1);
        for (const label of [
          'compact · 13px · Item 123',
          `base · ${density === 'regular' ? '14px' : '13px'} · Item 123`,
          'Space 3 · 12px',
          'Radius: panel · 8px',
          `Size: control · ${density === 'regular' ? '32px' : '28px'}`,
          `Size: row · ${density === 'regular' ? '40px' : '32px'}`,
          'Size: toolbar · 40px',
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

      const textPair = panels
        .first()
        .getByRole('table', { name: 'Contrast pairings', exact: true })
        .getByRole('row')
        .filter({
          has: page.getByRole('cell', { name: 'text on bg', exact: true }),
        });
      expect(await textPair.innerText()).toMatch(
        /text on bg\s+\d+\.\d+:1\s+4\.5:1\s+Pass/,
      );
      expect(
        await textPair.locator('.ui-lab-swatch').evaluate((element) => {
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
      await poll(() =>
        mauve.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await audit(page, `${scheme}/${density} with accent picker`);
      await mauve.press('ArrowRight');
      const red = picker.getByRole('radio', { name: 'red', exact: true });
      await poll(() => red.isChecked()).toBe(true);
      await poll(() =>
        panels.evaluateAll((elements) =>
          elements.map((panel) =>
            getComputedStyle(panel).getPropertyValue('--color-accent'),
          ),
        ),
      ).toEqual([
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
      await poll(() =>
        accentRed.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      await page.emulateMedia({
        colorScheme: scheme === 'light' ? 'dark' : 'light',
      });
      await poll(() =>
        lab.evaluate((element) => getComputedStyle(element).colorScheme),
      ).toBe(scheme === 'light' ? 'dark' : 'light');
      expect(await densityControl.inputValue()).toBe(density);
      expect(
        await page.getByRole('button', { name: /Accent: red/i }).count(),
      ).toBe(1);
      expect(
        await panels.evaluateAll((elements) =>
          elements.map((panel) => getComputedStyle(panel).colorScheme),
        ),
      ).toEqual(['light', 'dark']);

      for (const label of [
        ':rehearsed:',
        ':waving:',
        ':queued:',
        ':banner:',
        ':tower:',
      ]) {
        const slots = lab.locator(
          '[data-emoji-shortcode="' + label + '"][data-box]',
        );
        await slots.first().waitFor();
        expect(
          await slots.evaluateAll((elements) =>
            elements.every((node) => {
              const box = node.getBoundingClientRect();
              return box.width === 16 && box.height === 16;
            }),
          ),
        ).toBe(true);
      }
      expect(
        await lab
          .locator('[data-emoji-shortcode=":absent:"][data-box]')
          .count(),
      ).toBe(0);
      const wave = lab.locator('[data-emoji-shortcode=":waving:"]').first();
      const variant = () =>
        wave
          .locator('img')
          .evaluateAll((images) =>
            images
              .filter((node) => getComputedStyle(node).display !== 'none')
              .map((node) => node.getAttribute('data-emoji-motion')),
          );
      await poll(variant).toEqual(['animated']);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await poll(variant).toEqual(['still']);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await poll(variant).toEqual(['animated']);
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

async function pauseRowAnimations(page: Page) {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const result = animate.apply(this, args);
      if (
        this.matches('[data-row-key], .ac-ui-row-silhouette, .ac-ui-row-tint')
      ) {
        result.pause();
        result.currentTime = 0;
      }
      return result;
    };
  });
}

test('the lab plays arrivals, rank moves and departures for every style, including both reduced-motion sources', async () => {
  const page = await newPage();
  try {
    await pauseRowAnimations(page);
    await page.goto(url);
    const header = page.locator('.ui-lab > header');
    const control = (label: string) =>
      header.getByRole('button', { name: label, exact: true });
    const speed = header.getByRole('combobox', { name: 'Speed' });
    const style = (name: string) =>
      header.getByRole('radio', { name, exact: true });
    const previews = page.getByRole('list', { name: 'Invented rows' });
    const chooseSpeed = async (name: string) => {
      await speed.press('Enter');
      const menu = page.getByRole('listbox', { name: 'Speed' });
      await menu.waitFor();
      await expectFocus(menu.getByRole('option', { name: 'Normal' }));
      expect(await menu.getByRole('option').allTextContents()).toEqual([
        'Slow',
        'Relaxed',
        'Normal',
        'Brisk',
        'Fast',
      ]);
      if (name === 'Brisk') await page.keyboard.press('ArrowDown');
      else await page.keyboard.press('Home');
      // Radix schedules option focus after the navigation key event.
      await expectFocus(menu.getByRole('option', { name, exact: true }));
      await page.keyboard.press('Enter');
      await poll(() => speed.textContent()).toBe(name);
      await expectFocus(speed);
    };
    const visuals = (index: number) =>
      previews.nth(index).evaluate((element) =>
        element.getAnimations({ subtree: true }).map((animation) => {
          const effect = animation.effect as KeyframeEffect;
          const node = effect.target as HTMLElement;
          const keys = new Set(
            effect.getKeyframes().flatMap((frame) => Object.keys(frame)),
          );
          return {
            target:
              node.dataset.rowMotion ??
              (node.matches('.ac-ui-row-tint') ? 'tint' : 'silhouette'),
            content: node.textContent,
            duration: effect.getTiming().duration,
            properties: ['transform', 'opacity', 'boxShadow'].filter((key) =>
              keys.has(key),
            ),
          };
        }),
      );
    const finish = async () =>
      previews.evaluateAll((elements) => {
        for (const element of elements)
          for (const animation of element.getAnimations({ subtree: true }))
            animation.finish();
      });
    for (const [label, duration, arriveProps, travelProps, departProps] of [
      [
        'Slide',
        210,
        ['transform', 'opacity'],
        ['transform'],
        ['transform', 'opacity'],
      ],
      [
        'Lift',
        2000,
        ['transform', 'boxShadow'],
        ['transform', 'boxShadow'],
        ['transform', 'opacity', 'boxShadow'],
      ],
      ['Crossfade in place', 360, ['opacity'], ['opacity'], ['opacity']],
      ['Calm', 1800, ['opacity'], ['opacity'], []],
    ] as const) {
      await style(label).press('Enter');
      if (label === 'Slide') await chooseSpeed('Brisk');
      if (label === 'Lift') await chooseSpeed('Slow');
      if (label === 'Calm') expect(await speed.count()).toBe(0);
      await control('Reset').press('Enter');
      for (const index of [0, 1]) expect(await visuals(index)).toEqual([]);
      await control('Arrive').press('Space');
      for (const index of [0, 1]) {
        expect(await visuals(index)).toEqual([
          {
            target: label === 'Calm' ? 'tint' : 'foreground',
            content: label === 'Calm' ? '' : 'Share notes',
            duration,
            properties: arriveProps,
          },
        ]);
      }
      await finish();
      await control('Move').press('Enter');
      for (const index of [0, 1]) {
        expect(
          await previews.nth(index).getByRole('listitem').allTextContents(),
        ).toEqual([
          'Review checklist',
          'Draft agenda',
          'Sketch layout',
          'Share notes',
        ]);
        const effects = await visuals(index);
        expect(effects).toContainEqual({
          target: label === 'Calm' ? 'tint' : 'foreground',
          content: label === 'Calm' ? '' : 'Review checklist',
          duration,
          properties: travelProps,
        });
        if (label === 'Crossfade in place') {
          expect(
            effects.filter(({ target }) => target === 'silhouette'),
          ).toHaveLength(1);
          for (const effect of effects)
            expect(effect.properties).toEqual(['opacity']);
        } else if (label !== 'Calm') {
          expect(
            effects
              .filter(({ target }) => target === 'displaced')
              .map(({ properties }) => properties),
          ).toEqual([['transform'], ['transform']]);
        }
      }
      await finish();
      await control('Leave').press('Enter');
      for (const index of [0, 1]) {
        expect(await previews.nth(index).getByText('Share notes').count()).toBe(
          0,
        );
        expect(await visuals(index)).toEqual(
          departProps.length
            ? [
                {
                  target: 'silhouette',
                  content: '',
                  duration,
                  properties: departProps,
                },
              ]
            : [],
        );
      }
      await finish();
      if (label === 'Crossfade in place') {
        // Leaving from the middle also displaces a neighbor, but only the
        // departure may create a silhouette.
        await control('Reset').press('Enter');
        await control('Leave').press('Enter');
        for (const index of [0, 1]) {
          expect(await visuals(index)).toEqual(
            expect.arrayContaining([
              {
                target: 'silhouette',
                content: '',
                duration,
                properties: ['opacity'],
              },
              {
                target: 'displaced',
                content: 'Review checklist',
                duration,
                properties: ['opacity'],
              },
            ]),
          );
          expect(
            (await visuals(index)).filter(
              ({ target }) => target === 'silhouette',
            ),
          ).toHaveLength(1);
        }
        await finish();
      }
      await poll(() =>
        previews
          .locator('.ac-ui-row-silhouette, .ac-ui-row-tint, [data-row-motion]')
          .count(),
      ).toBe(0);
    }
    await style('Slide').press('Space');
    expect(await speed.textContent()).toBe('Brisk');
    await style('Lift').press('Space');
    expect(await speed.textContent()).toBe('Slow');
    await control('Move').press('Enter');
    expect(
      (await visuals(0)).some(({ properties }) =>
        properties.includes('transform'),
      ),
    ).toBe(true);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await poll(() => visuals(0)).toEqual([]);
    const local = header.getByRole('checkbox', { name: /Reduced motion/ });
    expect(await local.isDisabled()).toBe(true);
    await control('Move').press('Enter');
    expect(await visuals(0)).toEqual([
      { target: 'tint', content: '', duration: 1800, properties: ['opacity'] },
    ]);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await poll(() => visuals(0)).toEqual([]);
    await local.press('Space');
    await control('Move').press('Enter');
    expect(await visuals(0)).toEqual([
      { target: 'tint', content: '', duration: 1800, properties: ['opacity'] },
    ]);
    await control('Reset').press('Enter');
    expect(await visuals(0)).toEqual([]);
    expect(await speed.textContent()).toBe('Slow');
  } finally {
    await page.close();
  }
}, 30_000);

test('Normal Lift still travels at 40% and can reverse from its in-flight position', async () => {
  const page = await newPage();
  try {
    await pauseRowAnimations(page);
    await page.goto(url);
    await page.getByRole('radio', { name: 'Lift', exact: true }).press('Enter');
    const move = page.getByRole('button', { name: 'Move', exact: true });
    await move.press('Enter');
    const row = page
      .locator('[data-preview="light"]')
      .getByRole('listitem')
      .filter({ hasText: 'Review checklist' });
    const { start, pastLiftOff, middle, end } = await row.evaluate(
      (element) => {
        const [animation] = element.getAnimations();
        const centerAt = (time: number) => {
          animation!.currentTime = time;
          const rect = element.getBoundingClientRect();
          return rect.top + rect.height / 2;
        };
        const start = centerAt(0);
        const pastLiftOff = centerAt(220);
        const end = centerAt(999);
        return { start, pastLiftOff, end, middle: centerAt(400) };
      },
    );
    expect(pastLiftOff).toBeCloseTo(start, 1);
    expect(start - middle).toBeGreaterThan(8);
    expect(middle - end).toBeGreaterThan(8);
    await move.press('Enter');
    const restarted = await row.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    expect(restarted).toBeCloseTo(middle, 1);
  } finally {
    await page.close();
  }
});

test.each([
  ['light', 'compact'],
  ['dark', 'compact'],
  ['light', 'regular'],
  ['dark', 'regular'],
])(
  'foreground stacking is opaque in %s / %s and follows final order',
  async (theme, density) => {
    const page = await newPage();
    try {
      await pauseRowAnimations(page);
      await page.goto(
        `${url}/row-motion-test-fixture.html?theme=${theme}&density=${density}`,
      );
      const lift = page.getByRole('radio', { name: 'Lift' });
      await lift.press('Space');
      await lift.click();
      expect(await page.locator('output').textContent()).toBe('2');
      await page.getByRole('button', { name: 'Move rows' }).press('Enter');
      const result = await page
        .getByRole('listbox', { name: 'Overlap fixture' })
        .evaluate((list) => {
          const node = (key: string) =>
            list.querySelector<HTMLElement>(`[data-row-key="${key}"]`)!;
          const earlier = node('earlier');
          const later = node('later');
          const displaced = node('displaced');
          // Put all three at the same visible slot, independent of wall-clock timing.
          const animation = later.getAnimations()[0]!;
          const rect = earlier.getBoundingClientRect();
          let lower = 0;
          let upper = 1000;
          for (let i = 0; i < 20; i++) {
            const at = (lower + upper) / 2;
            animation.currentTime = at;
            const laterRect = later.getBoundingClientRect();
            if (laterRect.top < rect.top) lower = at;
            else upper = at;
          }
          displaced.getAnimations()[0]!.currentTime = 999;
          const stack = document
            .elementsFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            )
            .flatMap((element) => {
              const key = (element as HTMLElement).dataset.rowKey;
              return key ? [key] : [];
            });
          return {
            stack,
            background: getComputedStyle(later).backgroundColor,
            changed: [earlier.dataset.rowMotion, later.dataset.rowMotion],
            displaced: displaced.dataset.rowMotion,
            order: [
              ...list.querySelectorAll<HTMLElement>('[data-row-key]'),
            ].map((row) => row.dataset.rowKey),
          };
        });
      expect(result).toEqual({
        stack: ['later', 'earlier', 'displaced'],
        order: ['earlier', 'displaced', 'later'],
        background: previewBackground(theme === 'light' ? 'light' : 'dark'),
        changed: ['foreground', 'foreground'],
        displaced: 'displaced',
      });
    } finally {
      await page.close();
    }
  },
);

test('the comparison scrolls at narrow widths and OS reduced motion wins', async () => {
  const page = await newPage({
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
    await poll(() =>
      accent.evaluate((element) => element === document.activeElement),
    ).toBe(true);

    const reduce = page.getByRole('checkbox', { name: /Reduced motion/ });
    expect(await reduce.isChecked()).toBe(true);
    expect(await reduce.isDisabled()).toBe(true);
    const pulse = () =>
      page
        .locator('.ac-ui-skeleton-line')
        .evaluateAll((elements) => [
          ...new Set(
            elements.map((element) => getComputedStyle(element).animationName),
          ),
        ]);
    expect(await pulse()).toEqual(['none']);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await poll(() => reduce.isEnabled()).toBe(true);
    await poll(pulse).toEqual(['ac-ui-pulse']);
    await reduce.press('Space');
    await poll(pulse).toEqual(['none']);
  } finally {
    await page.close();
  }
});

const specimen = (preview: Locator, id: string) =>
  preview.locator('[data-specimen="' + id + '"]');
const matrix = [
  ['light', 'compact'],
  ['light', 'regular'],
  ['dark', 'compact'],
  ['dark', 'regular'],
] as const;
const previews = ['light', 'dark'] as const;
const previewFor = (page: Page, theme: string) =>
  page.locator('[data-preview="' + theme + '"]');
const portalFor = (page: Page, theme: string) =>
  page.locator('[data-overlay-scope="' + theme + '"]');
const buttonIn = (preview: Locator, id: string) =>
  specimen(preview, id).getByRole('button');
const isFocused = (target: Locator) =>
  target.evaluate((el) => el === document.activeElement);

test('Tab reveals the selected-row focus ring beyond the comparison edge', async () => {
  const page = await newPage({ viewport: { width: 680, height: 800 } });
  try {
    await page.goto(url);
    const preview = previewFor(page, 'dark');
    const scroller = page.getByRole('region', {
      name: 'Light and dark comparison',
    });
    for (const density of ['compact', 'regular']) {
      await page.getByLabel('Density').selectOption(density);
      const previous = buttonIn(preview, 'row-focus');
      const target = buttonIn(preview, 'row-selected-focus');
      await previous.focus();
      await scroller.evaluate((el) => {
        el.scrollLeft = 0;
      });
      expect(
        await target.evaluate(
          (el) => el.getBoundingClientRect().right > innerWidth,
        ),
      ).toBe(true);
      await page.keyboard.press('Tab');
      await expectFocus(target);
      await expectOutline(target);
      expect(
        await target.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const scroller = el.closest('.ui-lab-scroll')!;
          const clip = scroller.getBoundingClientRect();
          const left = clip.left + scroller.clientLeft;
          const right = left + scroller.clientWidth;
          const css = getComputedStyle(el);
          const ring =
            parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
          return [
            box.left - ring >= Math.max(left, 0) - 1,
            box.right + ring <= Math.min(right, innerWidth) + 1,
            box.top - ring >= -1,
            box.bottom + ring <= innerHeight + 1,
          ];
        }),
      ).toEqual([true, true, true, true]);
    }
  } finally {
    await page.close();
  }
});
async function expectFocus(target: Locator) {
  await poll(() => isFocused(target)).toBe(true);
}
async function tabTo(page: Page, target: Locator) {
  // Center the target so stepping back one stop doesn't scroll and dismiss
  // a Radix tooltip independently of the keyboard focus being tested.
  await target.evaluate(async (el) => {
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await target.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expectFocus(target);
}
async function expectOutline(target: Locator) {
  expect(
    await target.evaluate((el) => {
      const css = getComputedStyle(el);
      return [
        css.outlineStyle,
        css.outlineWidth,
        css.outlineOffset,
        css.outlineColor,
      ];
    }),
  ).toEqual([
    'solid',
    '2px',
    '2px',
    await target.evaluate((el) => {
      const reference = document.createElement('span');
      reference.style.color = 'var(--color-ring)';
      el.parentElement!.append(reference);
      const ring = getComputedStyle(reference).color;
      reference.remove();
      return ring;
    }),
  ]);
}
const closedTooltip = (page: Page) =>
  page.getByRole('tooltip').waitFor({ state: 'hidden' });
async function checkTip(
  page: Page,
  portal: Locator,
  target: Locator,
  label: string,
) {
  await page.mouse.move(0, 0);
  if (await page.getByRole('tooltip').count())
    await page.keyboard.press('Escape');
  await closedTooltip(page);
  expect(await target.ariaSnapshot()).toContain('button "' + label + '"');
  const tip = portal.getByRole('tooltip');
  await target.hover();
  await tip.waitFor();
  expect(await tip.locator(':scope > span').first().textContent()).toBe(label);
  await page.keyboard.press('Escape');
  await closedTooltip(page);
  await page.mouse.move(0, 0);
  await tabTo(page, target);
  await tip.waitFor();
  expect(await tip.locator(':scope > span').first().textContent()).toBe(label);
  await page.keyboard.press('Escape');
  await closedTooltip(page);
  await expectFocus(target);
}

test.each(matrix)(
  '%s / %s: required specimens and real control states',
  async (theme, density) => {
    const page = await newPage({
      viewport: { width: 1280, height: 800 },
    });
    try {
      await page.goto(url);
      await page.getByLabel('Density').selectOption(density);
      const preview = previewFor(page, theme);
      const portal = portalFor(page, theme);
      const ids = await preview
        .locator('[data-specimen]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('data-specimen')),
        );
      expect(ids.sort(), theme).toEqual([...requiredSpecimens].sort());
      expect(
        await preview.evaluate((el) => [
          getComputedStyle(el).colorScheme,
          getComputedStyle(el).getPropertyValue('--ui-control-size'),
        ]),
      ).toEqual([theme, density === 'compact' ? '28px' : '32px']);
      const activations = preview.locator('[data-activations]');
      const colors = shippedTheme(theme).colors;
      const box = (target: Locator) =>
        target.evaluate((el) => {
          const css = getComputedStyle(el);
          const { width, height } = el.getBoundingClientRect();
          return [
            width,
            height,
            css.backgroundColor,
            css.borderColor,
            css.borderRadius,
          ];
        });
      let count = 0;
      for (const kind of actions)
        for (const variant of variants)
          for (const state of actionStates) {
            const id = [kind, variant, state].join('-');
            const target = buttonIn(preview, id);
            expect(await target.getAttribute('data-variant'), id).toBe(variant);
            const blocked = state === 'disabled' || state === 'busy';
            expect(await target.isDisabled(), id).toBe(blocked);
            expect(await target.getAttribute('aria-busy')).toBe(
              state === 'busy' ? 'true' : null,
            );
            if (state === 'busy') {
              expect(await box(target)).toEqual(
                await box(
                  buttonIn(preview, [kind, variant, 'default'].join('-')),
                ),
              );
            }
            if (variant === 'ghost' && blocked) {
              expect((await box(target)).slice(2, 4)).toEqual([
                'rgba(0, 0, 0, 0)',
                'rgba(0, 0, 0, 0)',
              ]);
            }
            if (variant === 'primary' && state === 'disabled') {
              const inkAndFill = () =>
                target.evaluate((el) => {
                  const css = getComputedStyle(el);
                  return [
                    css.color,
                    css.backgroundColor,
                    css.borderColor,
                    css.transform,
                  ];
                });
              const neutral = [
                schemeColor(colors['text-muted']),
                schemeColor(colors['bg-sunken']),
                schemeColor(colors['border-control']),
                'none',
              ];
              expect(await inkAndFill()).toEqual(neutral);
              expect(
                ratio(colors['text-muted'], colors['bg-sunken']),
              ).toBeGreaterThanOrEqual(4.5);
              if (theme === 'light' && density === 'compact') {
                await target.hover();
                await page.mouse.down();
                expect(await inkAndFill()).toEqual(neutral);
                await page.mouse.up();
              }
            }
            if (kind === 'icon') {
              expect(await target.getAttribute('aria-keyshortcuts')).toBeNull();
              await checkTip(
                page,
                portal,
                target,
                'Add sample, ' + variant + ' ' + state,
              );
            }
            if (state === 'hover' || state === 'press') {
              await page.mouse.move(0, 0);
              const resting = await box(target);
              await target.hover();
              expect(await target.evaluate((el) => el.matches(':hover'))).toBe(
                true,
              );
              const hover =
                variant === 'primary'
                  ? 'accent-hover'
                  : variant === 'danger'
                    ? 'danger-hover'
                    : 'bg-deep';
              const hovered = await box(target);
              expect(hovered[2]).toBe(schemeColor(colors[hover]));
              expect(hovered[2]).not.toBe(resting[2]);
              expect(hovered.slice(0, 2)).toEqual(resting.slice(0, 2));
              expect(
                await target.evaluate((el) => {
                  const css = getComputedStyle(el);
                  return [
                    css.borderStyle,
                    css.textDecorationLine,
                    css.fontWeight,
                  ];
                }),
              ).toEqual(['solid', 'none', '500']);
            }
            if (state === 'press') {
              await page.mouse.down();
              expect(
                await target.evaluate((el) => [
                  el.matches(':active'),
                  getComputedStyle(el).transform,
                ]),
              ).toEqual([true, 'matrix(1, 0, 0, 1, 0, 1)']);
              await page.mouse.up();
              count++;
            }
            if (state === 'focus') {
              await tabTo(page, target);
              await expectOutline(target);
            }
            if (state !== 'disabled' || kind === 'icon') {
              await target.press('Space');
              if (!blocked) count++;
            }
            if (blocked) {
              await target.scrollIntoViewIfNeeded();
              const box = (await target.boundingBox())!;
              await page.mouse.click(
                box.x + box.width / 2,
                box.y + box.height / 2,
              );
            }
            await poll(() => activations.textContent(), { message: id }).toBe(
              'Sample activations: ' + count,
            );
            await page.mouse.move(0, 0);
            await page.keyboard.press('Escape');
            await closedTooltip(page);
          }

      expect(
        await preview
          .locator('[data-specimen="shell-in-place"]')
          .evaluate((root) => {
            const list = root.querySelector<HTMLElement>('.ac-ui-list-pane')!;
            const slot = list.querySelector<HTMLElement>(
              '.ac-ui-row-summary-slot',
            )!;
            const row = slot.closest('[role="option"]')!;
            const measure = (width: number) => {
              list.style.inlineSize = width + 'px';
              return [
                row.getBoundingClientRect().height,
                getComputedStyle(slot).display === 'none',
              ];
            };
            const heights = [measure(459), measure(460)];
            list.style.removeProperty('inline-size');
            return heights;
          }),
      ).toEqual([
        [density === 'compact' ? 32 : 40, true],
        [density === 'compact' ? 32 : 40, false],
      ]);

      for (const state of iconToggles) {
        const target = buttonIn(preview, 'icon-toggle-' + state);
        await checkTip(page, portal, target, 'Pin sample, ' + state);
        const pressed = state !== 'off';
        expect(await target.getAttribute('aria-pressed')).toBe(String(pressed));
        if (state === 'pressed-focus') {
          await expectOutline(target);
          expect(
            await target.evaluate((el) => getComputedStyle(el).boxShadow),
          ).toContain('inset');
        }
        if (state === 'disabled-pressed') {
          expect(await target.isDisabled()).toBe(true);
          expect(
            await target.evaluate((el) => getComputedStyle(el).boxShadow),
          ).toBe('none');
          expect((await box(target))[2]).toBe(schemeColor(colors['bg-sunken']));
        }
        await page.keyboard.press('Space');
        expect(await target.getAttribute('aria-pressed')).toBe(
          String(state === 'disabled-pressed' || !pressed),
        );
        await expectFocus(target);
      }

      const busyDemo = specimen(preview, 'button-become-busy');
      const begin = busyDemo.getByRole('button', { name: 'Begin sample' });
      await tabTo(page, begin);
      const beforeBusy = await box(begin);
      await page.keyboard.press('Enter');
      expect(await begin.getAttribute('aria-busy')).toBe('true');
      expect(await box(begin)).toEqual(beforeBusy);
      await expectFocus(begin);
      await page.keyboard.press('Tab');
      await expectFocus(busyDemo.getByRole('button', { name: 'Reset sample' }));
      await page.keyboard.press('Space');
      expect(await begin.getAttribute('aria-busy')).toBeNull();

      for (const kind of fields)
        for (const state of fieldStates) {
          const example = specimen(preview, kind + '-' + state);
          const input = example.getByLabel(
            kind === 'text' ? 'Project name' : 'Access phrase',
            { exact: true },
          );
          expect(await input.getAttribute('type')).toBe(
            kind === 'secret' ? 'password' : 'text',
          );
          expect(await input.isDisabled()).toBe(state === 'disabled');
          if (state === 'filled')
            expect(
              await input.evaluate(
                (el) => (el as HTMLInputElement).value.length > 0,
              ),
            ).toBe(true);
          if (state === 'placeholder')
            expect(await input.getAttribute('placeholder')).toBe(
              'Example only',
            );
          if (state === 'focus') {
            await tabTo(page, input);
            await expectOutline(input);
          }
          if (state === 'invalid' || state === 'help') {
            const invalid = state === 'invalid';
            expect(await input.getAttribute('aria-invalid')).toBe(
              invalid ? 'true' : null,
            );
            expect(
              await input.evaluate(
                (el) =>
                  document.getElementById(
                    el.getAttribute('aria-describedby') ?? '',
                  )?.textContent,
              ),
            ).toBe(
              invalid
                ? 'This field is required.'
                : 'Use an invented value for this demo.',
            );
          }
          if (kind === 'secret') {
            expect(await input.getAttribute('autocomplete')).toBe('off');
            expect(await input.getAttribute('spellcheck')).toBe('false');
            if (state === 'filled')
              expect(await input.getAttribute('value')).toBeNull();
            const reveal = example.getByRole('button');
            await checkTip(page, portal, reveal, 'Show secret');
            await page.keyboard.press('Space');
            expect(await input.getAttribute('type')).toBe(
              state === 'disabled' ? 'password' : 'text',
            );
            await expectFocus(reveal);
            if (state !== 'disabled') {
              const preservesValue = () =>
                input.evaluate(
                  (el) => (el as HTMLInputElement).value === 'demo-sentinel',
                );
              if (state === 'filled') expect(await preservesValue()).toBe(true);
              await checkTip(page, portal, reveal, 'Hide secret');
              await page.keyboard.press('Enter');
              expect(await input.getAttribute('type')).toBe('password');
              if (state === 'filled') expect(await preservesValue()).toBe(true);
              await expectFocus(reveal);
            }
          }
        }

      for (const kind of choices)
        for (const state of choiceStates) {
          const example = specimen(preview, kind + '-' + state);
          const group = kind === 'radio' || kind === 'segment';
          const segmented = kind === 'segment';
          const selected =
            state === 'on' ||
            state === 'selected-focus' ||
            state === 'disabled';
          const target = group
            ? example.getByRole('radio', {
                name: selected ? 'Cedar' : 'Birch',
                exact: true,
              })
            : example.getByRole(kind === 'switch' ? 'switch' : 'checkbox');
          expect(await target.getAttribute('aria-checked')).toBe(
            group ? 'true' : String(selected),
          );
          expect(await target.isDisabled()).toBe(state === 'disabled');
          if (segmented) {
            const segments = example.getByRole('radiogroup', {
              name: 'segment ' + state,
            });
            expect(
              await segments.getByRole('radio', { checked: true }).count(),
            ).toBe(1);
            expect(
              await segments
                .getByRole('radio', { name: 'Juniper' })
                .isDisabled(),
            ).toBe(true);
            expect(await target.getAttribute('data-state')).toBe('on');
            expect(
              await segments.evaluate((el) => {
                const css = getComputedStyle(el);
                return [css.borderTopWidth, css.borderRadius, css.columnGap];
              }),
            ).toEqual(['1px', '4px', 'normal']);
            expect(await segments.locator('svg').count()).toBe(0);
            expect(
              await segments
                .getByRole('radio', { name: 'Cedar' })
                .evaluate((el) => {
                  const css = getComputedStyle(el);
                  return [
                    css.borderTopWidth,
                    css.borderInlineStartWidth,
                    css.justifyContent,
                  ];
                }),
            ).toEqual(['0px', '1px', 'center']);
          } else {
            expect(
              await target.evaluate((el) => {
                const css = getComputedStyle(el);
                return [
                  css.borderTopWidth,
                  css.paddingInlineStart,
                  css.backgroundColor,
                ];
              }),
            ).toEqual(['0px', '0px', 'rgba(0, 0, 0, 0)']);
            const mark = target.locator(
              '.ac-ui-' + (kind === 'switch' ? 'switch-track' : kind + '-mark'),
            );
            expect(
              await mark.evaluate((el) => getComputedStyle(el).borderTopWidth),
            ).toBe('1px');
            if (state === 'disabled') {
              expect(
                await mark.evaluate(
                  (el) => getComputedStyle(el).backgroundColor,
                ),
              ).toBe(schemeColor(colors['bg-sunken']));
            }
          }
          if (state === 'disabled') continue;
          await tabTo(page, target);
          await expectOutline(target);
          if (segmented && selected) {
            expect(
              await target.evaluate((el) => {
                const css = getComputedStyle(el);
                return [css.fontWeight, css.color];
              }),
            ).toEqual(['500', schemeColor(colors.text)]);
            expect(
              await target.evaluate(
                (el) => getComputedStyle(el).backgroundColor,
              ),
            ).toBe(schemeColor(shippedTheme(theme).colors['accent-tint']));
          }
          if (group) {
            const other = example.getByRole('radio', {
              name: selected ? 'Birch' : 'Cedar',
              exact: true,
            });
            if (segmented) {
              // Toggle Group arrows move focus without committing. From
              // Cedar, Right skips disabled Juniper and wraps to Birch.
              await page.keyboard.press('ArrowRight');
              await expectFocus(other);
              expect(await target.getAttribute('aria-checked')).toBe('true');
              expect(await other.getAttribute('aria-checked')).toBe('false');
              await page.keyboard.press(selected ? 'Space' : 'Enter');
              expect(await other.getAttribute('aria-checked')).toBe('true');
              expect(await other.getAttribute('data-state')).toBe('on');
              await page.keyboard.press('Space');
              expect(await other.getAttribute('aria-checked')).toBe('true');
              await expectFocus(other);
            } else {
              const key = selected ? 'ArrowLeft' : 'ArrowRight';
              // Radio Group selects on arrow-driven focus.
              await page.keyboard.down(key);
              try {
                await expectFocus(other);
                await poll(() => other.getAttribute('aria-checked')).toBe(
                  'true',
                );
              } finally {
                await page.keyboard.up(key);
              }
            }
            expect(await target.getAttribute('aria-checked')).toBe('false');
          } else {
            await page.keyboard.press('Space');
            expect(await target.getAttribute('aria-checked')).toBe(
              String(!selected),
            );
            await expectFocus(target);
          }
        }

      for (const state of [
        'read',
        'unread',
        'selected',
        'focus',
        'selected-focus',
      ]) {
        const row = buttonIn(preview, 'row-' + state);
        const selected = state.includes('selected');
        expect(await row.getAttribute('aria-pressed')).toBe(String(selected));
        expect(await row.getAttribute('data-unread')).toBe(
          state === 'read' ? null : 'true',
        );
        if (state === 'read') {
          expect((await box(row))[2]).toBe('rgba(0, 0, 0, 0)');
          expect(
            await row.evaluate(
              (el) =>
                getComputedStyle(el.closest('.ui-lab-list')!).backgroundColor,
            ),
          ).toBe(schemeColor(colors.bg));
          await row.hover();
          expect((await box(row))[2]).toBe(schemeColor(colors['bg-sunken']));
          await page.mouse.move(0, 0);
        }
        if (state.includes('focus')) {
          await tabTo(page, row);
          await expectOutline(row);
          if (selected) {
            const css = await row.evaluate((el) => [
              getComputedStyle(el).boxShadow,
              getComputedStyle(el).borderRadius,
            ]);
            expect(css).toEqual([
              schemeColor(shippedTheme(theme).colors.accent) +
                ' 0px 0px 0px 2px inset',
              '6px',
            ]);
          }
          await page.keyboard.press('Enter');
          expect(await row.getAttribute('aria-pressed')).toBe(
            String(!selected),
          );
        }
      }

      for (const [id, attribute] of [
        ['nav-current', 'aria-current'],
        ['chip-active', 'aria-pressed'],
      ] as const) {
        const target = buttonIn(preview, id);
        await tabTo(page, target);
        await expectOutline(target);
        expect(await target.locator('svg').count()).toBe(0);
        expect(
          await target.evaluate((el) => getComputedStyle(el).fontWeight),
        ).toBe('600');
        if (id === 'nav-current') {
          expect(
            await target.evaluate((el) => {
              const css = getComputedStyle(el);
              const item = el.getBoundingClientRect();
              return [
                item.left -
                  el.closest('[data-preview]')!.getBoundingClientRect().left,
                el.firstElementChild!.getBoundingClientRect().left - item.left,
                item.right - el.lastElementChild!.getBoundingClientRect().right,
                css.borderRadius,
                css.justifyContent,
                css.height,
              ];
            }),
          ).toEqual([
            8,
            8,
            8,
            '6px',
            'space-between',
            density === 'compact' ? '32px' : '40px',
          ]);
        }
        expect(await target.getAttribute(attribute)).toBe(
          id === 'nav-current' ? 'page' : 'true',
        );
        expect(
          await target.evaluate((el) => [
            getComputedStyle(el).backgroundColor,
            getComputedStyle(el).boxShadow,
          ]),
        ).toEqual([
          schemeColor(shippedTheme(theme).colors['accent-tint']),
          'none',
        ]);
        await page.keyboard.press('Space');
        expect(
          await target.evaluate((el) => getComputedStyle(el).fontWeight),
        ).toBe('500');
      }
      for (const tone of badgeTones)
        for (const dot of [true, false]) {
          const badge = specimen(
            preview,
            'badge-' + tone + (dot ? '-dot' : '-plain'),
          ).locator('.ac-ui-badge');
          expect(await badge.getAttribute('data-tone')).toBe(tone);
          expect(await badge.locator('.ac-ui-dot').count()).toBe(Number(dot));
          if (tone === 'plain') {
            expect(
              await badge.evaluate((el) => {
                const css = getComputedStyle(el);
                return [
                  css.backgroundColor,
                  css.borderTopWidth,
                  css.borderTopColor,
                  getComputedStyle(el.parentElement!).backgroundColor,
                ];
              }),
            ).toEqual([
              'rgba(0, 0, 0, 0)',
              '1px',
              schemeColor(colors['border-control']),
              schemeColor(colors['bg-sunken']),
            ]);
          }
        }
      const section = specimen(preview, 'section-label').getByRole('heading');
      expect(await section.textContent()).toBe('Recent samples');
      expect(
        await section.evaluate((el) => {
          const css = getComputedStyle(el);
          return [css.fontSize, css.fontWeight, css.textTransform];
        }),
      ).toEqual(['11px', '600', 'uppercase']);
      for (const [kind, radius] of [
        ['card', '6px'],
        ['panel', '8px'],
      ] as const) {
        const surface = specimen(preview, kind).locator('.ac-ui-' + kind);
        expect(
          await surface.evaluate((el) => {
            const css = getComputedStyle(el);
            return [css.borderRadius, css.borderTopWidth, css.backgroundColor];
          }),
        ).toEqual([
          radius,
          '0px',
          schemeColor(shippedTheme(theme).colors['bg-sunken']),
        ]);
      }
      expect(
        await specimen(preview, 'tag').locator('.ac-ui-tag').textContent(),
      ).toBe('Garden');
      const value = specimen(preview, 'select-value').locator('.ac-ui-tag');
      expect(await value.textContent()).toBe('Ready');
      expect(await value.locator('.ac-ui-dot').count()).toBe(1);
      for (const tone of ['warn', 'danger']) {
        const banner = specimen(preview, 'banner-' + tone).locator(
          '.ac-ui-banner',
        );
        expect(await banner.getAttribute('data-tone')).toBe(tone);
        expect(await banner.locator('svg').count()).toBe(1);
      }
      for (const kind of ['empty', 'error']) {
        const pane = specimen(preview, 'state-' + kind).locator('.ac-ui-state');
        expect(await pane.locator('svg').count()).toBe(1);
        expect(await pane.locator('strong').textContent()).toBe(
          kind === 'empty' ? 'No samples yet' : 'Could not load samples',
        );
        expect(await pane.getByRole('button').count()).toBe(
          kind === 'empty' ? 0 : 1,
        );
        expect(await pane.locator('.ac-ui-row, .ac-ui-panel').count()).toBe(0);
        if (kind === 'error') {
          await tabTo(page, pane.getByRole('button'));
          await page.keyboard.press('Enter');
          expect(
            await specimen(preview, 'state-error')
              .getByRole('status')
              .textContent(),
          ).toBe('Demo retries: 1');
        }
      }
      for (const kind of ['row', 'preview']) {
        const skeleton = specimen(preview, 'skeleton-' + kind).getByRole(
          'status',
        );
        expect(
          await skeleton.locator('button, input, a, [tabindex]').count(),
        ).toBe(0);
        expect(await skeleton.locator('.ac-ui-skeleton-line').count()).toBe(
          kind === 'row' ? 2 : 3,
        );
      }
      for (const id of ['undo', 'undo-next']) {
        const example = specimen(preview, id);
        const undo = example.getByRole('button', { name: /^Undo/ });
        expect(await undo.locator('kbd').count()).toBe(
          id === 'undo-next' ? 2 : 0,
        );
        await tabTo(page, undo);
        await page.keyboard.press('Enter');
        expect(await example.getByRole('status').textContent()).toBe(
          'Demo action undone.',
        );
        await expectFocus(
          example.getByRole('button', { name: 'Reset undo example' }),
        );
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        expect(await example.getByRole('status').textContent()).toBe(
          'Undo expired.',
        );
        expect(await undo.count()).toBe(0);
      }
      const saved = specimen(preview, 'form-saved');
      const input = saved.getByRole('textbox');
      await tabTo(page, input);
      await page.keyboard.type('s');
      expect(await saved.getByRole('status').textContent()).toBe('');
      await page.keyboard.press('Tab');
      expect(await saved.getByRole('status').textContent()).toBe('Saved');
      expect(await isFocused(input)).toBe(false);
      for (const [kind, spoken, caps] of [
        ['key', 'E', 1],
        ['combination', 'Command plus K', 2],
        ['sequence', 'G then J', 2],
        ['alternatives', 'J or Down arrow', 2],
        ['binding', 'Command plus G then J or Down arrow', 4],
      ]) {
        expect(
          await specimen(preview, 'keys-' + kind)
            .locator('.ac-ui-sr')
            .textContent(),
        ).toBe(spoken);
        expect(
          await specimen(preview, 'keys-' + kind)
            .locator('.ac-ui-key-part[aria-hidden="true"]')
            .count(),
        ).toBe(caps);
      }
      const shortcuts = specimen(preview, 'shortcut-rows');
      expect(
        await shortcuts.getByRole('heading', { level: 3 }).textContent(),
      ).toBe('Sample navigation');
      const search = shortcuts.getByRole('textbox', {
        name: 'Search sample shortcuts',
      });
      expect(await search.getAttribute('type')).toBe('text');
      const changed = shortcuts.locator(
        '.ac-ui-shortcut-row[data-changed="true"]',
      );
      expect(
        await changed.getByText('Changed · Fixed: Down arrow').count(),
      ).toBe(1);
      expect(
        await changed.getByRole('button', { name: 'Reset' }).isEnabled(),
      ).toBe(true);
      expect(await changed.getByRole('status').textContent()).toBe('Saving…');
      expect(
        await shortcuts
          .getByRole('button', { name: 'Not assigned' })
          .isDisabled(),
      ).toBe(true);
      expect(
        await shortcuts.getByText('Reserved', { exact: true }).count(),
      ).toBe(1);
    } finally {
      await page.close();
    }
  },
  90_000,
);

async function assertOverlayStyle(
  surface: Locator,
  theme: 'light' | 'dark',
  density: string,
  inverted = false,
) {
  const tokens = shippedTheme(theme, 'red').colors;
  const values = await surface.evaluate((el) => {
    const css = getComputedStyle(el);
    const reference = document.createElement('span');
    reference.style.boxShadow = 'var(--overlay-shadow)';
    el.append(reference);
    const shadow = getComputedStyle(reference).boxShadow;
    reference.remove();
    return {
      scheme: css.colorScheme,
      measure: css.getPropertyValue('--ui-control-size'),
      accent: css.getPropertyValue('--color-accent'),
      background: css.backgroundColor,
      foreground: css.color,
      edge: css.borderTopWidth,
      shadow: css.boxShadow,
      expectedShadow: shadow,
      descendants: Array.from(el.querySelectorAll('*'), (child) => [
        getComputedStyle(child).backgroundColor,
        getComputedStyle(child).color,
      ]),
    };
  });
  expect(values.scheme).toBe(theme);
  expect(values.measure).toBe(density === 'compact' ? '28px' : '32px');
  expect(values.accent).toBe(tokens.accent);
  expect(values.edge).toBe(theme === 'light' ? '1px' : '0px');
  expect(values.shadow).not.toBe('none');
  expect(values.shadow).toBe(values.expectedShadow);
  expect(values.background).toBe(
    schemeColor(tokens[inverted ? 'text' : 'overlay-bg']),
  );
  expect(values.foreground).toBe(schemeColor(tokens[inverted ? 'bg' : 'text']));
  if (inverted) {
    expect(values.descendants.length).toBeGreaterThan(1);
    expect(
      values.descendants.every(
        ([bg, fg]) => bg === 'rgba(0, 0, 0, 0)' && fg === values.foreground,
      ),
    ).toBe(true);
  }
}

test.each(matrix)(
  '%s / %s: open overlays, keyboard, scoped colors and axe',
  async (scheme, density) => {
    const page = await newPage({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
    });
    try {
      await page.goto(toastTestUrl());
      await page.addScriptTag({ path: axe });
      await page.getByLabel('Density').selectOption(density);
      await page.getByRole('button', { name: /Accent: mauve/i }).press('Enter');
      await page
        .getByRole('radio', { name: 'red', exact: true })
        .press('Space');
      await page.keyboard.press('Escape');
      await page
        .getByRole('dialog', { name: 'Preview accent' })
        .waitFor({ state: 'hidden' });
      for (const theme of previews) {
        const preview = previewFor(page, theme);
        const portal = portalFor(page, theme);
        for (const [
          id,
          [role, triggerName, surfaceRole, surfaceName],
        ] of Object.entries(overlays)) {
          const trigger = specimen(preview, id).getByRole(role, {
            name: triggerName,
            exact: id !== 'context-menu',
          });
          const overlay = portal.getByRole(surfaceRole, {
            name: surfaceRole === 'tooltip' ? /^Sample tooltip/ : surfaceName,
          });
          if (id === 'icon-menu')
            await checkTip(page, portal, trigger, triggerName);
          else await tabTo(page, trigger);
          if (id === 'context-menu') {
            await page.keyboard.press('Enter');
            expect(await trigger.getAttribute('aria-pressed')).toBe('true');
            await trigger.click();
            expect(await trigger.getAttribute('aria-pressed')).toBe('false');
            expect(await overlay.count()).toBe(0);
          }
          if (id !== 'tooltip')
            await page.keyboard.press(
              id === 'context-menu' ? 'Shift+F10' : 'Enter',
            );
          await overlay.waitFor();
          await assertOverlayStyle(overlay, theme, density, id === 'tooltip');
          const context = [scheme, density, theme, id].join('/');
          if (id === 'icon-menu') {
            expect(
              await specimen(preview, id)
                .locator('button')
                .getAttribute('aria-expanded'),
            ).toBe('true');
            const action = overlay.getByRole('menuitem', {
              name: /^Pin sample/,
            });
            const disabled = overlay.getByRole('menuitem', {
              name: 'Archive sample',
            });
            expect(await action.locator('svg').count()).toBe(1);
            expect(await action.locator('kbd').count()).toBe(1);
            expect(await overlay.getByRole('separator').count()).toBe(1);
            expect(await disabled.isDisabled()).toBe(true);
            expect(
              await disabled.evaluate((el) => {
                const css = getComputedStyle(el);
                return [css.color, css.textDecorationLine];
              }),
            ).toEqual([
              schemeColor(shippedTheme(theme, 'red').colors['text-muted']),
              'none',
            ]);
            await expectFocus(action);
            await audit(page, context + '/open', overlay);
            await page.keyboard.press('Enter');
            await overlay.waitFor({ state: 'hidden' });
            await expectFocus(trigger);
            expect(await trigger.getAttribute('aria-expanded')).toBe('false');
            expect(
              await specimen(preview, id).getByRole('status').textContent(),
            ).toBe('Sample pinned.');
            await page.keyboard.press('Escape');
            await closedTooltip(page);
          } else if (['menu', 'select', 'context-menu'].includes(id)) {
            const itemRole = id === 'select' ? 'option' : 'menuitemradio';
            const current = overlay.getByRole(itemRole, { name: /^Birch/ });
            const other = overlay.getByRole(itemRole, { name: /^Cedar/ });
            const disabled = overlay.getByRole(itemRole, { name: /^Juniper/ });
            const selected = id === 'select' ? 'aria-selected' : 'aria-checked';
            expect(await current.getAttribute(selected)).toBe('true');
            expect(await disabled.isDisabled()).toBe(true);
            expect(await overlay.locator('kbd').count()).toBe(5);
            if (id !== 'select') await page.keyboard.press('Home');
            await expectFocus(current);
            await page.keyboard.press('ArrowDown');
            await expectFocus(other);
            expect(await other.getAttribute('data-highlighted')).toBe('');
            expect(await current.getAttribute(selected)).toBe('true');
            await audit(page, context + '/highlighted and current', overlay);
            await page.keyboard.press('ArrowDown');
            expect(await isFocused(disabled)).toBe(false);
            await page.keyboard.press('b');
            await expectFocus(current);
            await page.keyboard.press('ArrowDown');
            await expectFocus(other);
            await page.keyboard.press('Enter');
            await overlay.waitFor({ state: 'hidden' });
            await expectFocus(trigger);
            if (id === 'select')
              expect(await trigger.textContent()).toBe('Cedar');
            else
              expect(
                await specimen(preview, id).getByText('Current: cedar').count(),
              ).toBe(1);
            if (id === 'context-menu') {
              await trigger.click({ button: 'right' });
              await overlay.waitFor();
              await page.keyboard.press('Escape');
              await overlay.waitFor({ state: 'hidden' });
              await expectFocus(trigger);
              await page.keyboard.press('ContextMenu');
              await overlay.waitFor();
              await page.keyboard.press('Escape');
              await overlay.waitFor({ state: 'hidden' });
            }
          } else {
            await audit(page, context + '/open', overlay);
            if (id === 'dialog') {
              const field = overlay.getByRole('textbox', {
                name: 'Project name',
              });
              expect(await field.getAttribute('aria-invalid')).toBe('true');
              expect(
                await field.evaluate((el) => {
                  const error = document.getElementById(
                    el.getAttribute('aria-describedby')!,
                  )!;
                  return [
                    getComputedStyle(el).borderTopColor,
                    getComputedStyle(error).color,
                  ];
                }),
              ).toEqual(
                Array(2).fill(
                  schemeColor(shippedTheme(theme, 'red').colors['danger-text']),
                ),
              );
              const nestedTrigger = overlay.getByRole('button', {
                name: 'Open nested popover',
              });
              const close = overlay.getByRole('button', {
                name: 'Close dialog',
              });
              await expectFocus(nestedTrigger);
              await page.keyboard.press('Shift+Tab');
              await expectFocus(close);
              await page.keyboard.press('Tab');
              await expectFocus(nestedTrigger);
              expect(
                await portal.locator('.ac-ui-scrim').evaluate((el) => {
                  const proof = document.createElement('span');
                  proof.style.backgroundColor = 'var(--color-scrim)';
                  el.append(proof);
                  const matching =
                    getComputedStyle(el).backgroundColor ===
                    getComputedStyle(proof).backgroundColor;
                  proof.remove();
                  return matching;
                }),
              ).toBe(true);
              await page.keyboard.press('Enter');
              const nested = overlay.getByRole('dialog', {
                name: 'Nested details',
              });
              await nested.waitFor();
              await expectFocus(
                nested.getByRole('button', { name: 'Inspect nested sample' }),
              );
              await assertOverlayStyle(nested, theme, density);
              await audit(page, context + '/nested popover', nested);
              await page.keyboard.press('Escape');
              await nested.waitFor({ state: 'hidden' });
              await expectFocus(nestedTrigger);
              expect(await overlay.isVisible()).toBe(true);
            }
            await page.keyboard.press('Escape');
            await overlay.waitFor({ state: 'hidden' });
            await expectFocus(trigger);
            if (id === 'popover') {
              await page.keyboard.press('Enter');
              await overlay.waitFor();
              await page.keyboard.press('Tab');
              await overlay.waitFor({ state: 'hidden' });
              await expectFocus(buttonIn(preview, 'hover-popover'));
            }
          }
        }

        const toast = portal.locator('.ac-ui-toast');
        const show = buttonIn(preview, 'toast');
        await tabTo(page, show);
        await page.keyboard.press('Enter');
        await toast.waitFor();
        await expectFocus(show);
        await portal
          .getByRole('status')
          .filter({ hasText: 'Sample saved.' })
          .waitFor();
        await assertOverlayStyle(toast, theme, density);
        await audit(
          page,
          [scheme, density, theme, 'toast/open'].join('/'),
          toast,
        );
        expect(await toast.isVisible()).toBe(true);
        await page.keyboard.press('Escape');
        await toast.waitFor({ state: 'detached' });
        await expectFocus(show);
      }
    } finally {
      await page.close();
    }
  },
  90_000,
);

async function centeredToast(preview: Locator, toast: Locator) {
  const area = await preview
    .locator('[data-preview-content]')
    .evaluate((el) => {
      const pane = el.getBoundingClientRect();
      const clip = el.closest('.ui-lab-scroll')!;
      const region = clip.getBoundingClientRect();
      const x = region.left + clip.clientLeft;
      const y = region.top + clip.clientTop;
      return {
        left: Math.max(pane.left, x, 0),
        right: Math.min(pane.right, x + clip.clientWidth, innerWidth),
        top: Math.max(pane.top, y, 0),
        bottom: Math.min(pane.bottom, y + clip.clientHeight, innerHeight),
      };
    });
  const rect = await toast.boundingBox();
  if (!rect) return false;
  return (
    Math.abs(rect.x + rect.width / 2 - (area.left + area.right) / 2) <= 1 &&
    Math.abs(area.bottom - (rect.y + rect.height) - 8) <= 1 &&
    rect.x >= area.left - 0.5 &&
    rect.x + rect.width <= area.right + 0.5 &&
    rect.y >= area.top
  );
}

test.each([1280, 680])(
  'toast geometry tracks the clipped preview at %ipx',
  async (width) => {
    const page = await newPage({ viewport: { width, height: 800 } });
    try {
      await page.goto(toastTestUrl());
      const scroller = page.getByRole('region', {
        name: 'Light and dark comparison',
      });
      const allToasts = page.locator('.ac-ui-toast');
      for (const theme of previews) {
        const preview = previewFor(page, theme);
        const show = buttonIn(preview, 'toast');
        const toast = portalFor(page, theme).locator('.ac-ui-toast');
        await show.focus();
        if (width === 680)
          await scroller.evaluate((el) => {
            el.scrollLeft = 24;
          });
        await page.keyboard.press('Enter');
        await toast.waitFor();
        await expectFocus(show);
        expect(await allToasts.count()).toBe(1);
        expect(
          await toast.evaluate((el) => getComputedStyle(el).colorScheme),
        ).toBe(theme);
        await poll(() => centeredToast(preview, toast)).toBe(true);
        const before = (await toast.boundingBox())!;
        await page.setViewportSize({ width, height: 740 });
        await poll(() => centeredToast(preview, toast)).toBe(true);
        expect((await toast.boundingBox())?.y).toBeLessThan(before.y);
        await page.setViewportSize({ width, height: 800 });
        if (width === 680) {
          await scroller.evaluate((el) => {
            el.scrollLeft += 12;
          });
          await poll(() => centeredToast(preview, toast)).toBe(true);
        }
      }
      expect(await allToasts.isVisible()).toBe(true);
      await page.setViewportSize({ width: 320, height: 800 });
      await scroller.evaluate((el) => {
        el.scrollLeft = 0;
      });
      await allToasts.waitFor({ state: 'detached' });
    } finally {
      await page.close();
    }
  },
  30_000,
);

test.each([1280, 900, 680, 360])(
  'both preview alignment edges at %ipx',
  async (width) => {
    const page = await newPage({ viewport: { width, height: 800 } });
    try {
      await page.goto(url);
      for (const density of ['compact', 'regular']) {
        await page.getByLabel('Density').selectOption(density);
        for (const theme of previews) {
          const preview = previewFor(page, theme);
          expect(
            await preview.evaluate((el) => {
              const origin = el.getBoundingClientRect().left;
              return [
                '.ui-lab-gallery > h3',
                '[data-specimen="form-base"] label',
                '.ac-ui-row',
                '.ac-ui-card',
              ].map((selector) =>
                Math.round(
                  el.querySelector(selector)!.getBoundingClientRect().left -
                    origin,
                ),
              );
            }),
          ).toEqual([16, 16, 8, 8]);
          expect(
            await preview.evaluate((el) => {
              const fields = Array.from(
                el.querySelectorAll(
                  '[data-specimen^="form-"] label, [data-specimen^="form-"] input',
                ),
              );
              return (
                new Set(
                  fields
                    .filter((node) => node.tagName === 'LABEL')
                    .map((node) => node.getBoundingClientRect().left),
                ).size === 1 &&
                new Set(
                  fields
                    .filter((node) => node.tagName === 'INPUT')
                    .map((node) => node.getBoundingClientRect().left),
                ).size === 1
              );
            }),
          ).toBe(true);
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth === innerWidth,
          ),
        ).toBe(true);
      }
    } finally {
      await page.close();
    }
  },
);

test('live view preview pins and settings use the shared layout and overlay', async () => {
  const page = await newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  try {
    await page.goto(toastTestUrl());
    await page.addScriptTag({ path: axe });
    for (const density of ['compact', 'regular']) {
      await page.getByLabel('Density').selectOption(density);
      for (const theme of previews) {
        const specimen = previewFor(page, theme).locator(
          '[data-specimen="live-view"]',
        );
        const details = specimen.getByRole('button', {
          name: 'Details',
          exact: true,
        });
        const facts = specimen.locator('[data-header-row]');
        const factOrder = () =>
          facts.evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute('data-header-row')),
          );
        expect(await factOrder()).toEqual([
          'title',
          'topAsk',
          'state',
          'details',
        ]);
        await details.click();
        expect(await factOrder()).toEqual([
          'title',
          'topAsk',
          'state',
          'details',
          'participants',
          'summary',
        ]);
        const edges = await details.evaluate((button) => {
          const opening = button.closest('.ac-ui-conversation-opening')!;
          const title = opening.querySelector('[data-header-row="title"]')!;
          const action = opening.querySelector(
            '.ac-ui-preview-heading button',
          )!;
          const range = document.createRange();
          range.selectNodeContents(title);
          const line = range.getClientRects()[0]!;
          const control = action.getBoundingClientRect();
          return {
            inline:
              button.querySelector('svg')!.getBoundingClientRect().left -
              line.left,
            block:
              line.top + line.height / 2 - control.top - control.height / 2,
          };
        });
        expect(Math.abs(edges.inline)).toBeLessThanOrEqual(1);
        expect(Math.abs(edges.block)).toBeLessThanOrEqual(1);
        const { width, lines, text } = await specimen
          .locator(
            '[data-header-row="participants"] .ac-ui-conversation-fact-label',
          )
          .filter({ hasText: /^Participants:\s*$/ })
          .evaluate((label) => {
            // The label and its colon are separate text nodes, each with its
            // own rectangle. Boxes on one line share a top edge.
            const rects = Array.from(label.getClientRects());
            return {
              width: label.getBoundingClientRect().width,
              lines: new Set(rects.map((rect) => rect.top)).size,
              text: rects.reduce((sum, rect) => sum + rect.width, 0),
            };
          });
        expect(lines).toBe(1);
        expect(text).toBeLessThanOrEqual(width + 1);
        const done = specimen.getByRole('button', { name: 'Done' });
        await done.hover();
        const portal = portalFor(page, theme);
        const tooltip = portal.getByRole('tooltip');
        await tooltip.waitFor();
        await audit(page, theme + ' live preview tooltip', tooltip);
        await page.keyboard.press('Escape');
        await tooltip.waitFor({ state: 'hidden' });
        await specimen
          .getByRole('button', { name: 'Sample view settings' })
          .click();
        const menu = portal.getByRole('dialog', {
          name: 'View settings',
        });
        await menu.waitFor();
        expect((await menu.boundingBox())?.width).toBeCloseTo(360, 0);
        await audit(page, theme + ' view settings', menu);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        const feedback = specimen.locator('.ac-ui-feedback-overlay');
        expect(await feedback.count()).toBe(2);
        expect(
          await feedback.getByText('Paper lanterns', { exact: true }).count(),
        ).toBe(1);
        expect(await feedback.getByRole('status').textContent()).toContain(
          'Could not mute.',
        );
        await poll(() =>
          feedback.evaluateAll((markers) =>
            Math.max(
              ...markers.map((marker) => {
                const slot = document
                  .getElementById(marker.getAttribute('data-feedback-slot')!)!
                  .getBoundingClientRect();
                const bounds = marker.getBoundingClientRect();
                const action = marker
                  .querySelector('button')!
                  .getBoundingClientRect();
                return Math.max(
                  slot.top - bounds.top,
                  bounds.bottom - slot.bottom,
                  slot.top - action.top,
                  action.bottom - slot.bottom,
                );
              }),
            ),
          ),
        ).toBeLessThanOrEqual(0.5);
        await specimen
          .getByRole('button', { name: 'Show live-view toast' })
          .click();
        const toast = portal.locator('.ac-ui-toast');
        await toast.filter({ hasText: 'Muted: Winter planting' }).waitFor();
        await audit(page, theme + ' live view toast', toast);
        // The toast itself must accept input, even though its viewport is transparent to it.
        expect(await toast.isVisible()).toBe(true);
        await toast.getByRole('button', { name: /Undo/ }).click();
        await toast.waitFor({ state: 'detached' });
        await details.click();
        expect(await details.getAttribute('aria-expanded')).toBe('false');
      }
    }
  } finally {
    await page.close();
  }
}, 30_000);

test('shell specimens exercise listbox focus, both separators, stacked panes and decorative loading', async () => {
  const page = await newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.goto(url);
    for (const scheme of ['light', 'dark'] as const) {
      const preview = page.locator(`[data-preview="${scheme}"]`);
      for (const mode of ['overlay', 'peek']) {
        const column = preview.locator(
          `[data-specimen="shell-${mode}"] nav[data-mode="${mode}"]`,
        );
        expect(
          await column.evaluate((nav) => getComputedStyle(nav).backgroundColor),
          `${scheme} ${mode}`,
        ).toBe(schemeColor(shippedTheme(scheme).colors['overlay-bg']));
      }
      const beside = preview.locator('[data-specimen="shell-in-place"]');
      const current = beside.getByRole('option', { selected: true });
      expect(
        await current.evaluate((row) => getComputedStyle(row).boxShadow),
      ).toContain('2px inset');
      expect(
        await current.evaluate((row) => getComputedStyle(row).outlineStyle),
      ).toBe('none');
      await tabTo(page, beside.getByRole('listbox'));
      expect(
        await current.evaluate((el) => {
          const css = getComputedStyle(el);
          return [css.outlineStyle, css.outlineWidth, css.outlineOffset];
        }),
      ).toEqual(['solid', '2px', '-2px']);
      await page.keyboard.press('ArrowDown');
      expect(
        await beside.getByRole('option', { selected: true }).textContent(),
      ).toBe('Paper lanterns');
      expect(
        await beside
          .getByRole('region', { name: /^Sample preview,/ })
          .textContent(),
      ).toBe('Paper lanterns');

      for (const [name, min, max, initial] of [
        ['views', 200, 260, 210],
        ['preview', 96, 164, 138],
      ] as const) {
        const divider = beside.getByRole('separator', {
          name: `Resize sample ${name}`,
        });
        await tabTo(page, divider);
        expect(
          await divider.evaluate(
            (node) => getComputedStyle(node, '::after').width,
          ),
        ).toBe('2px');
        await page.keyboard.press('End');
        expect(await divider.getAttribute('aria-valuenow')).toBe(String(max));
        await page.keyboard.press('Home');
        expect(await divider.getAttribute('aria-valuenow')).toBe(String(min));
        await page.keyboard.press('Enter');
        expect(await divider.getAttribute('aria-valuenow')).toBe(
          String(initial),
        );
      }

      const stacked = preview.locator('[data-specimen="shell-stacked"]');
      expect(await stacked.getByRole('separator').count()).toBe(0);
      const list = stacked.getByRole('listbox');
      const listRect = await list.boundingBox();
      const below = await stacked
        .getByRole('region', { name: /^Sample preview,/ })
        .boundingBox();
      expect(below!.y).toBeGreaterThan(listRect!.y + listRect!.height);
      await tabTo(page, list);
      expect(await list.getAttribute('aria-activedescendant')).toBeNull();
      expect(
        await list.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).toBe('solid');

      const loading = preview.locator('[data-specimen="shell-loading"]');
      expect(await loading.getByRole('status').count()).toBe(1);
      expect(
        await loading.locator('[data-kind][aria-hidden="true"]').count(),
      ).toBe(3);
    }
  } finally {
    await page.close();
  }
});

test('the full-size compact shell matches the pane-relative alignment reference', async () => {
  const page = await newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.goto(url);
    // The reference stays compact independently of the comparison's density.
    await page.getByLabel('Density').selectOption('regular');
    await page
      .locator('summary')
      .filter({ hasText: 'Full-size shell (1280 × 800)' })
      .click();
    const specimen = page.locator('[data-specimen="shell-reference"]');
    const selected = specimen.getByRole('option', { selected: true });
    expect(await selected.locator('strong').textContent()).toBe('Night garden');
    const actual = await specimen.evaluate((root) => {
      const rect = (selector: string) =>
        root.querySelector(selector)!.getBoundingClientRect();
      const centerX = ({ left, width }: DOMRect) => left + width / 2;
      const centerY = ({ top, height }: DOMRect) => top + height / 2;
      const shell = rect('.ac-ui-shell');
      const content = rect('.ac-ui-shell-content');
      const nav = rect('nav');
      const firstNav = rect('nav button');
      const firstRow = rect('[role="option"]');
      const preview = rect('.ac-ui-preview-pane');
      const heading = root.querySelector<HTMLElement>('header h3')!;
      const title = heading.getBoundingClientRect();
      const style = getComputedStyle(heading);
      return {
        size: [shell.width, shell.height],
        titleInset: title.left - content.left,
        navIconInset: rect('nav button svg').left - nav.left,
        sectionLabelInset: rect('nav h3').left - nav.left,
        previewTitleInset:
          rect('.ac-ui-preview-pane [data-header-row="title"]').left -
          preview.left,
        navFillInset: firstNav.left - nav.left,
        rowFillInset: firstRow.left - content.left,
        rowTitleInset: rect('[role="option"] strong').left - content.left,
        paneTops: [firstNav.top, firstRow.top, preview.top].map(
          (top) => top - shell.top,
        ),
        previewRightMargin: content.right - preview.right,
        searchCenterDelta: centerX(rect('[type="search"]')) - centerX(content),
        titleCenterDelta: centerY(title) - centerY(rect('header button')),
        titleStyle: [
          style.fontSize,
          style.fontWeight,
          style.marginBlockStart,
          style.marginBlockEnd,
        ],
        titleTruncated: heading.scrollWidth > heading.clientWidth,
      };
    });
    const { searchCenterDelta, titleCenterDelta, ...boxes } = actual;
    expect(boxes).toEqual({
      size: [1280, 800],
      titleInset: 16,
      navIconInset: 16,
      sectionLabelInset: 16,
      previewTitleInset: 16,
      navFillInset: 8,
      rowFillInset: 8,
      rowTitleInset: 30,
      paneTops: [48, 48, 48],
      previewRightMargin: 8,
      titleStyle: ['13px', '600', '0px', '0px'],
      titleTruncated: false,
    });
    // Grid tracks are rounded to subpixels by the browser.
    expect(Math.abs(searchCenterDelta)).toBeLessThan(0.02);
    // The title and the smaller count share a baseline.
    expect(Math.abs(titleCenterDelta)).toBeLessThanOrEqual(1);
    await exerciseReferencePanes(page, specimen);
  } finally {
    await page.close();
  }
});

async function exerciseReferencePanes(page: Page, specimen: Locator) {
  const list = specimen.locator('.ac-ui-list-pane');
  const preview = specimen.locator('.ac-ui-preview-pane');
  const roomy = list.getByRole('option', { name: /^Night garden/ });
  const crowded = list.getByRole('option', {
    name: /Review the rollout checklist/,
  });
  const roomySlot = roomy.locator('.ac-ui-row-summary-slot');
  const crampedSlot = crowded.locator('.ac-ui-row-summary-slot');
  const summary = 'Waiting for the release owner to sign off.';
  const panes = specimen.locator('.ac-ui-panes');
  const listPlusPreview =
    (await list.boundingBox())!.width + (await preview.boundingBox())!.width;
  const setPreview = (width: number) =>
    panes.evaluate(
      (node, width) =>
        node.style.setProperty('--ac-preview-width', width + 'px'),
      width,
    );
  const measureCrowded = () =>
    crowded.evaluate((row) => {
      const slot = row.querySelector<HTMLElement>('.ac-ui-row-summary-slot')!;
      const probe = document.createElement('i');
      probe.style.cssText = 'position:absolute;font:inherit;inline-size:8ch';
      slot.append(probe);
      const dimensions = {
        height: row.getBoundingClientRect().height,
        width: slot.getBoundingClientRect().width,
        minimum: probe.getBoundingClientRect().width,
      };
      probe.remove();
      return dimensions;
    });
  await specimen
    .locator('header')
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  for (const width of [459, 460, 461]) {
    await setPreview(listPlusPreview - width);
    expect((await list.boundingBox())!.width).toBe(width);
    expect(await roomySlot.isVisible()).toBe(width >= 460);
    expect(await roomySlot.locator('span').isVisible()).toBe(width >= 460);
  }
  await setPreview(listPlusPreview - 470);
  const before = await measureCrowded();
  expect((await list.boundingBox())!.width).toBe(470);
  expect(before.width).toBeLessThan(before.minimum);
  expect(await crampedSlot.locator('span').isVisible()).toBe(false);
  expect(await crowded.ariaSnapshot()).not.toContain(summary);
  expect(await roomy.ariaSnapshot()).toContain(
    'Picking lighting for the garden',
  );
  expect(await crowded.ariaSnapshot()).toMatch(
    /Unread:.*Review the rollout checklist.*Release engineering.*Quarterly planning.*Sign-off requested.*Dec 2/,
  );
  for (const [basis, visible] of [
    ['calc(8ch - 1px)', false],
    ['8ch', true],
  ] as const) {
    await roomySlot.evaluate((slot, basis) => {
      slot.style.flex = '0 0 ' + basis;
    }, basis);
    expect(await roomySlot.locator('span').isVisible()).toBe(visible);
  }
  await roomySlot.evaluate((slot) => slot.style.removeProperty('flex'));
  await setPreview(399);
  expect((await preview.boundingBox())!.width).toBe(399);
  const atPreviewCutoff = await measureCrowded();
  expect(atPreviewCutoff.width).toBeLessThan(atPreviewCutoff.minimum);
  expect(await crampedSlot.locator('span').isVisible()).toBe(false);
  expect(await crowded.ariaSnapshot()).not.toContain(summary);
  expect(atPreviewCutoff.height).toBe(before.height);

  await setPreview(shellGeometry.paneMin);
  expect((await preview.boundingBox())!.width).toBe(shellGeometry.paneMin);
  const widened = await measureCrowded();
  expect(widened.width).toBeGreaterThanOrEqual(widened.minimum);
  expect(await crampedSlot.locator('span').isVisible()).toBe(true);
  expect(await crowded.ariaSnapshot()).toContain(summary);
  expect(widened.height).toBe(before.height);
  await crowded.click();
  const inlineDone = preview.getByRole('button', { name: 'Done', exact: true });
  const more = preview.getByRole('button', { name: 'More actions' });
  const moreNode = await more.elementHandle();
  await setPreview(400);
  expect((await preview.boundingBox())!.width).toBe(400);
  await inlineDone.focus();
  expect(await inlineDone.isVisible()).toBe(true);
  await setPreview(399);
  expect((await preview.boundingBox())!.width).toBe(399);
  await inlineDone.waitFor({ state: 'detached' });
  await expectFocus(more);
  expect(await page.getByRole('tooltip').count()).toBe(0);
  expect(await preview.getByRole('button').count()).toBe(1);
  expect(await preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
  expect(
    await preview
      .getByRole('heading', {
        name: 'Review the rollout checklist before the next deployment window',
        exact: true,
      })
      .isVisible(),
  ).toBe(true);
  await more.press('Enter');
  const menu = page.getByRole('menu', { name: 'More actions' });
  await menu.waitFor();
  await page.keyboard.press('Home');
  const option = menu.getByRole('menuitemcheckbox', { name: /^Done/ });
  await expectFocus(option);
  await setPreview(401);
  // The modal menu hides background controls from accessibility queries.
  expect((await preview.boundingBox())!.width).toBe(401);
  await preview.locator('button[aria-label="Done"]').waitFor();
  await expectFocus(option);
  expect(await menu.isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await expectFocus(more);
  expect(
    await more.evaluate((node, original) => node === original, moreNode),
  ).toBe(true);

  const toolbarMore = specimen.getByRole('button', { name: 'Sample more' });
  await toolbarMore.press('Enter');
  await page.getByRole('menuitem', { name: 'View settings' }).click();
  const panel = page.getByRole('dialog', { name: 'View settings' });
  await panel.getByRole('button', { name: /^Properties/ }).click();
  const properties = page.getByRole('dialog', { name: 'Properties' });
  const draft = properties.getByRole('textbox', { name: 'Search properties' });
  await draft.fill('keep this draft');
  const panelNode = await properties.elementHandle();
  const inputNode = await draft.elementHandle();
  const toggle = specimen.getByRole('button', {
    name: 'Toggle sample preview pane',
  });
  for (const visible of [true, false, true]) {
    // Drive fixture state, not keyboard dispatch or outside interaction.
    const shown = (await preview.count()) > 0;
    if (visible !== shown)
      await toggle.evaluate((node) => (node as HTMLButtonElement).click());
    await poll(async () => {
      const bounds = visible
        ? (await list.boundingBox())!
        : (await toolbarMore.boundingBox())!;
      const box = (await properties.boundingBox())!;
      return visible
        ? box.x >= bounds.x &&
            box.y >= bounds.y &&
            box.x + box.width <= bounds.x + bounds.width &&
            box.y + box.height <= bounds.y + bounds.height
        : box.y >= bounds.y + bounds.height && box.x + box.width <= 1280;
    }).toBe(true);
    expect(await properties.getAttribute('data-pane-bounded')).toBe(
      visible ? 'true' : null,
    );
    expect(
      await properties.evaluate(
        (node, original) => node === original,
        panelNode,
      ),
    ).toBe(true);
    expect(
      await draft.evaluate(
        (node, original) =>
          node === original && node === document.activeElement,
        inputNode,
      ),
    ).toBe(true);
    expect(await draft.inputValue()).toBe('keep this draft');
  }
  await page.keyboard.press('Escape');
  await properties.waitFor({ state: 'hidden' });
  await expectFocus(toolbarMore);
  expect(await page.getByRole('tooltip').count()).toBe(0);
}

test.each(matrix)(
  '%s / %s: first-run specimen exposes real navigation, validation and save states',
  async (scheme, density) => {
    const page = await newPage({
      viewport: { width: 1280, height: 1000 },
    });
    try {
      await page.goto(url);
      await page.getByLabel('Density').selectOption(density);
      const setup = specimen(previewFor(page, scheme), 'first-run');
      await setup.locator('summary').press('Enter');
      const nav = setup.getByRole('navigation', { name: 'Get started steps' });
      const step = (name: string) =>
        nav.getByRole('button', { name, exact: true });
      const action = (name: string) =>
        setup.getByRole('button', { name, exact: true });
      const heading = (name: string) =>
        setup.getByRole('heading', { name, exact: true });
      expect(await nav.locator('.ac-ui-tag').count()).toBe(0);
      expect(await step('Welcome').getAttribute('aria-current')).toBe('page');
      await step('Welcome').press('ArrowDown');
      await expectFocus(step('Choose a source'));
      await expectOutline(step('Choose a source'));
      await page.keyboard.press('Enter');
      await expectFocus(heading('Get started › Choose a source'));

      const slack = setup.getByRole('radio', { name: 'Slack' });
      expect(await slack.getAttribute('aria-checked')).toBe('false');
      await slack.press('Space');
      expect(await slack.getAttribute('aria-checked')).toBe('true');
      await action('Continue').press('Enter');
      await expectFocus(heading('Get started › Connect Slack'));
      expect(await nav.locator('.ac-ui-tag').allTextContents()).toEqual([
        'Slack',
        'Slack',
      ]);
      expect(await nav.getByRole('img', { name: 'Completed' }).count()).toBe(2);
      expect(
        await nav.getByRole('button', { name: /^VIPs\s*Skipped$/ }).count(),
      ).toBe(1);
      expect(
        await setup.getByLabel('User OAuth Token').getAttribute('type'),
      ).toBe('password');
      await action('Continue').press('Enter');
      await expectFocus(heading('Get started › Important channels'));
      await setup
        .getByRole('status')
        .filter({ hasText: 'Suggestions will appear as history loads.' })
        .waitFor();
      await setup
        .getByRole('combobox', { name: 'Add important channel' })
        .fill('platform');
      await action('Skip').press('Enter');
      await expectFocus(heading('Get started › Set up AI'));
      expect(await action('Turn on AI').count()).toBe(0);
      await action('Connect a provider…').press('Enter');
      expect(await action('Turn on AI').isDisabled()).toBe(true);
      await setup.getByRole('combobox', { name: 'Use for everything' }).click();
      await page.getByRole('option', { name: 'Swift 2' }).click();
      await action('Turn on AI').press('Enter');
      await expectFocus(heading('Get started › Manager'));

      await step('Topics you own').press('Enter');
      await action('Failed save example').press('Enter');
      await setup
        .getByRole('status')
        .filter({ hasText: /^Could not save$/ })
        .waitFor();
      await action('Retry save').press('Enter');
      await setup
        .getByRole('status')
        .filter({ hasText: /^Saved$/ })
        .waitFor();
      await action('Finish').press('Enter');
      await expectFocus(heading('Settings › Profile'));
    } finally {
      await page.close();
    }
  },
  15_000,
);

test('Settings specimen reserves field edges through save feedback and opens a scoped confirmation', async () => {
  const page = await newPage({
    viewport: { width: 1280, height: 1000 },
    reducedMotion: 'reduce',
  });
  try {
    await page.goto(url);
    await page.addScriptTag({ path: axe });
    for (const scheme of ['light', 'dark']) {
      const settings = specimen(previewFor(page, scheme), 'settings');
      await settings.locator('summary').click();
      const field = settings.getByRole('combobox', { name: 'Theme mode' });
      const edges = () =>
        field.evaluate((node) => {
          const root = node
            .closest('.ac-ui-settings-content')!
            .getBoundingClientRect();
          const rect = node.getBoundingClientRect();
          return [
            rect.left - root.left,
            rect.right - root.left,
            rect.top - root.top,
          ];
        });
      const original = await edges();
      for (const [action, label] of [
        ['Pending example', 'Saving…'],
        ['Saved example', 'Saved'],
        ['Failed example', 'Could not save'],
        ['Retry save', 'Saving…'],
      ] as const) {
        await settings
          .getByRole('button', { name: action, exact: true })
          .click();
        await settings.getByText(label, { exact: true }).waitFor();
        expect(await edges()).toEqual(original);
      }
      await settings.getByRole('button', { name: 'AI', exact: true }).click();
      const model = settings.getByRole('combobox', { name: 'Example model' });
      await model.click();
      await model.pressSequentially('zzz');
      const choices = page.locator('.ac-ui-typeahead');
      await choices.getByText('No matches.').waitFor();
      await page.keyboard.press('Escape');
      expect(await model.inputValue()).toBe('');
      // Choose one, so that Tab selects its name. Typing then replaces it.
      await choices.waitFor({ state: 'detached' });
      await model.press('ArrowDown');
      const chosen = 'Model 3 · Example subscription';
      await choices.getByText(chosen, { exact: true }).click();
      expect(await model.inputValue()).toBe(chosen);
      const tabTo = async () => {
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await poll(() =>
          model.evaluate((node: HTMLInputElement) => [
            node.value,
            node === document.activeElement,
            node.selectionStart,
            node.selectionEnd,
          ]),
        ).toEqual([chosen, true, 0, chosen.length]);
      };
      const cdp = await page.context().newCDPSession(page);
      for (const [edit, left] of [
        [() => page.keyboard.type('model 7'), 'model 7'],
        // The same letter as the name it replaces starts with.
        [() => page.keyboard.type(chosen[0]!), chosen[0]!],
        [() => page.keyboard.press('Backspace'), ''],
        [() => page.keyboard.insertText('pasted'), 'pasted'],
        [
          async () => {
            for (const text of ['k', 'ka', 'か'])
              await cdp.send('Input.imeSetComposition', {
                text,
                selectionStart: text.length,
                selectionEnd: text.length,
              });
            await cdp.send('Input.insertText', { text: 'か' });
          },
          'か',
        ],
        [
          async () => {
            await page.keyboard.press('End');
            await page.keyboard.type('new');
          },
          'new',
        ],
      ] as const) {
        await tabTo();
        await edit();
        await poll(() => model.inputValue()).toBe(left);
      }
      await page.keyboard.press('Escape');
      await cdp.detach();
      const [entry, heading] = await settings
        .getByRole('list', { name: 'Example providers' })
        .evaluate((node) => {
          const left = (text: string) => {
            const range = document.createRange();
            range.selectNodeContents(
              [...node.querySelectorAll('*')].find(
                (element) =>
                  !element.children.length &&
                  element.textContent!.startsWith(text),
              ) ?? node,
            );
            return range.getBoundingClientRect().left;
          };
          return [left('Models: '), left('Example subscription')];
        });
      expect(Math.abs(entry! - heading!)).toBeLessThanOrEqual(1);
      const profile = settings
        .getByRole('list', { name: 'Example profiles' })
        .getByRole('listitem');
      await profile
        .getByRole('button', { name: 'Fast example' })
        .press('Enter');
      expect(
        await settings
          .getByRole('textbox', { name: 'Example name' })
          .evaluate((node) => node === document.activeElement),
      ).toBe(true);
      await settings
        .getByRole('button', { name: 'Sources', exact: true })
        .click();
      await settings.getByRole('button', { name: 'Mark done locally' }).click();
      const disconnect = settings.getByRole('button', {
        name: 'Disconnect sample',
        exact: true,
      });
      await disconnect.click();
      const dialog = settings.getByRole('dialog', {
        name: 'Disconnect sample?',
      });
      await dialog.waitFor();
      await audit(page, scheme, dialog);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await poll(() =>
        disconnect.evaluate((node) => document.activeElement === node),
      ).toBe(true);
    }
  } finally {
    await page.close();
  }
});
