import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { expect, test } from 'vitest';

test('copies authored selection across messages, lists, code and quotes', async () => {
  const origin = 'http://127.0.0.1:43128';
  const entry = 'src/live/markdown-preview.test-support.html';
  const destination = 'https://example.test/handbook';
  const bundles = await build({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    logLevel: 'silent',
    build: {
      write: false,
      rollupOptions: {
        input: fileURLToPath(
          new URL('./markdown-preview.test-support.html', import.meta.url),
        ),
      },
    },
  });
  const assets = new Map<string, string | Buffer>();
  for (const bundle of Array.isArray(bundles) ? bundles : [bundles]) {
    if (!('output' in bundle)) throw new Error('Expected a Vite bundle');
    for (const file of bundle.output) {
      const source = file.type === 'chunk' ? file.code : file.source;
      assets.set(
        '/' + file.fileName,
        typeof source === 'string' ? source : Buffer.from(source),
      );
    }
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 360, height: 700 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const unexpected: string[] = [];
    page.on('request', (request) => {
      if (
        !request.url().startsWith(origin + '/') ||
        ['image', 'media'].includes(request.resourceType())
      )
        unexpected.push(request.resourceType());
    });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const body = assets.get(url.pathname);
      if (url.origin !== origin || !body) return route.fulfill({ status: 404 });
      const ext = url.pathname.split('.').at(-1);
      return route.fulfill({
        body,
        contentType:
          ext === 'html'
            ? 'text/html'
            : ext === 'css'
              ? 'text/css'
              : ext === 'woff2'
                ? 'font/woff2'
                : 'text/javascript',
      });
    });
    for (const theme of ['light', 'dark'])
      for (const density of ['compact', 'regular']) {
        await page.goto(`${origin}/${entry}?theme=${theme}&density=${density}`);
        const link = page.getByRole('link', {
          name: `Read the handbook — ${destination}`,
        });
        await link.waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const pane = page.getByRole('region', { name: 'Preview', exact: true });
        expect(await pane.getByRole('heading').allTextContents()).toEqual([
          'Rehearsal conversation',
        ]);
        expect(
          await pane.evaluate(
            (element) =>
              element.scrollWidth === element.clientWidth &&
              element.getBoundingClientRect().width <= 360,
          ),
        ).toBe(true);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(360);
        for (const name of ['Scrollable table', 'Scrollable code']) {
          const box = pane.getByRole('region', { name });
          await box.waitFor();
          expect(
            await box.evaluate((node) => node.scrollWidth > node.clientWidth),
          ).toBe(true);
          await box.focus();
          const before = await box.evaluate((node) => node.scrollLeft);
          await page.keyboard.press('ArrowRight');
          await expect
            .poll(() => box.evaluate((node) => node.scrollLeft))
            .toBeGreaterThan(before);
          expect(
            await box.evaluate((node) => node.scrollHeight > node.clientHeight),
          ).toBe(true);
        }
        expect(
          await pane.getByRole('columnheader', { name: 'Build' }).count(),
        ).toBe(1);
        const finished = pane.getByRole('checkbox', {
          name: 'Completed check',
        });
        const nested = pane.getByRole('checkbox', {
          name: 'Independent check',
        });
        expect(await finished.isChecked()).toBe(true);
        expect(await finished.isDisabled()).toBe(true);
        expect(await nested.isChecked()).toBe(false);
        expect(await nested.isDisabled()).toBe(true);
        expect(
          await nested.evaluate((node) =>
            node.closest('.ac-ui-markdown-task-done'),
          ),
        ).toBeNull();
        const wording = pane.locator('.ac-ui-markdown-task-done');
        expect(await wording.textContent()).toBe('Completed check');
        expect(
          await wording.evaluate((node) => {
            const checkbox = node.parentElement!.querySelector('input')!;
            return (
              node.getBoundingClientRect().left -
              checkbox.getBoundingClientRect().right
            );
          }),
        ).toBeGreaterThan(0);
        expect(
          await link.evaluate(
            (node) => getComputedStyle(node).textDecorationLine,
          ),
        ).toContain('underline');
        expect(
          await pane
            .locator('blockquote')
            .evaluate((node) => getComputedStyle(node).paddingInlineStart),
        ).toBe('12px');
        const sample = pane.locator('blockquote code');
        expect(
          await sample.evaluate((node) => getComputedStyle(node).fontFamily),
        ).toMatch(/mono|Fira/i);
        for (const code of [sample, link.locator('code')]) {
          const [fill, surface] = await code.evaluate((node) => {
            const transparent = 'rgba(0, 0, 0, 0)';
            const fill = getComputedStyle(node).backgroundColor;
            let parent = node.parentElement!;
            while (getComputedStyle(parent).backgroundColor === transparent)
              parent = parent.parentElement!;
            return [fill, getComputedStyle(parent).backgroundColor];
          });
          expect(fill).not.toBe('rgba(0, 0, 0, 0)');
          expect(fill).not.toBe(surface);
        }
        const emoji = pane.locator('.ac-ui-markdown-emoji');
        expect(await emoji.allTextContents()).toEqual(['🎉', ':parrot:']);
        expect(
          await emoji
            .first()
            .evaluate((node) => getComputedStyle(node).fontSize),
        ).toBe('16px');
        const [shortcode, prose] = await emoji
          .last()
          .evaluate((node) => [
            getComputedStyle(node).fontSize,
            getComputedStyle(node.parentElement!).fontSize,
          ]);
        expect(shortcode).toBe(prose);
        expect(
          await pane
            .getByRole('link', { name: /Alt: rehearsal sketch/ })
            .count(),
        ).toBe(1);
        await page.addScriptTag({
          path: createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
        });
        const violations = await page.evaluate(async () =>
          (
            await (
              window as unknown as { axe: typeof import('axe-core') }
            ).axe.run()
          ).violations.map(({ id, nodes }) => [
            id,
            nodes.map(({ target }) => target),
          ]),
        );
        expect(violations, `${theme}/${density}`).toEqual([]);

        await link.click();
        expect(await page.getByLabel('Opener calls').textContent()).toBe('1');
        await page.evaluate(() =>
          (document.activeElement as HTMLElement).blur(),
        );
        await link.focus();
        const tooltip = page.getByRole('tooltip');
        await tooltip.waitFor();
        expect(await tooltip.textContent()).toBe(destination);
        await page.keyboard.press('Enter');
        expect(await page.getByLabel('Opener calls').textContent()).toBe('2');

        await page.evaluate(async () => {
          await navigator.clipboard.writeText('No authored text copied yet.');
          const start = document.querySelector('.ac-ui-markdown-body p')!;
          const messages = document.querySelectorAll('.ac-ui-markdown-body');
          const last = messages[messages.length - 1]!.lastElementChild!;
          const range = document.createRange();
          range.setStartBefore(start);
          range.setEndAfter(last);
          const selection = getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
        });
        await page.keyboard.press('ControlOrMeta+c');
        const copied = await page.evaluate(() =>
          navigator.clipboard.readText(),
        );
        const selected = copied.replace(/\u00a0/g, ' ');
        expect(selected).toMatch(
          /Intro 🎉 and :parrot:[\s\S]*First step[\s\S]*Second step[\s\S]*Completed check[\s\S]*Independent check[\s\S]*Quoted first[\s\S]*Read the handbook[\s\S]*Last authored line\./,
        );
        expect(selected).toContain(
          'Quoted first\nQuoted second with verbatim.',
        );
        expect(selected).toContain('\n  indented code\n    deeper code\n');
        expect(copied).not.toMatch(
          /\[x\]|\[ \]|☐|☑|~~|https:\/\/example\.test|Not the destination/,
        );
      }
    expect(unexpected).toEqual([]);
  } finally {
    await browser.close();
  }
});
