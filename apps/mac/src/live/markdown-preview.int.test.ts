import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { expect, test } from 'vitest';

test('preserves authored selection and checks timeline geometry and destinations', async () => {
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
        // The click's own scroll can arrive after the focus and close its tooltip.
        // Moving the pointer first gives that scroll time to arrive.
        await page.mouse.move(0, 0);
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
    await page.setViewportSize({ width: 900, height: 800 });
    for (const theme of ['light', 'dark']) {
      await page.goto(`${origin}/${entry}?timeline&theme=${theme}`);
      const pane = page.getByRole('region', { name: 'Timeline', exact: true });
      const follow = pane.locator('#message-case-1');
      await follow.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.addScriptTag({
        path: createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
      });
      expect(
        await pane.locator('.ac-ui-timeline-place a').allTextContents(),
      ).toEqual(['#release', 'Release rehearsal', '#release']);
      const avatar = pane.locator('.ac-ui-timeline-avatar');
      const slots = await avatar.evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLElement).dataset.slot),
      );
      expect(slots[0]).toBe(slots[3]);
      expect(slots[0]).not.toBe(slots[2]);
      const measure = () =>
        follow.evaluate((item) => {
          const box = item.getBoundingClientRect();
          const column = item
            .closest('.ac-ui-timeline')!
            .getBoundingClientRect();
          const text = item.querySelector('.ac-ui-timeline-body p')!;
          const range = document.createRange();
          range.setStart(text.firstChild!, 0);
          range.setEnd(text.firstChild!, 1);
          const line = range.getBoundingClientRect();
          const clock = item
            .querySelector('.ac-ui-timeline-clock')!
            .getBoundingClientRect();
          const bodyWidth = item
            .querySelector('.ac-ui-timeline-body')!
            .getBoundingClientRect().width;
          const bylineWidth = item
            .querySelector('.ac-ui-timeline-byline')!
            .getBoundingClientRect().width;
          return {
            height: box.height,
            firstLine: [line.x - column.x, line.y - box.y],
            next: item.nextElementSibling!.getBoundingClientRect().y - box.y,
            clock: [clock.x - column.x, clock.y - box.y, clock.width],
            bodyWidth,
            bylineWidth,
            gaps: [
              box.y -
                item.previousElementSibling!.getBoundingClientRect().bottom,
              item.nextElementSibling!.getBoundingClientRect().y - box.bottom,
            ],
          };
        });
      const clock = follow.locator('.ac-ui-timeline-clock');
      const control = clock.locator('time');
      const opacity = () =>
        clock.evaluate((node) => getComputedStyle(node).opacity);
      for (const [width, avatars] of [
        [575, true],
        [576, true],
        [575, false],
      ] as const) {
        await page.addStyleTag({
          content: `#timeline-column { inline-size: ${width}px; }`,
        });
        if (!avatars)
          await page.getByRole('button', { name: 'Toggle avatars' }).click();
        expect(
          await pane
            .locator('.ac-ui-timeline')
            .evaluate((node) => node.getBoundingClientRect().width),
        ).toBe(width);
        await page.mouse.move(850, 0);
        await page.evaluate(() =>
          (document.activeElement as HTMLElement).blur(),
        );
        const before = await measure();
        expect(before.gaps).toEqual([4, 12]);
        const quiet = await pane.evaluate((root) => {
          const lead = (n: number) => root.querySelector('#message-case-' + n)!;
          const part = (item: Element, name: string) =>
            item.querySelector('.ac-ui-timeline-' + name)!;
          const long = lead(5);
          const named = getComputedStyle(part(long, 'person'));
          const plain = getComputedStyle(part(lead(6), 'author'));
          const box = (item: Element, name: string) =>
            part(item, name).getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(part(long, 'body').querySelector('p')!);
          return {
            chrome: [
              named.borderTopWidth,
              named.backgroundColor,
              named.paddingLeft,
            ],
            sameFont: named.font === plain.font && named.color === plain.color,
            underlines: [
              ...root.querySelectorAll(
                '.ac-ui-timeline-clock a, .ac-ui-timeline-place a',
              ),
            ].filter((a) => getComputedStyle(a).textDecorationLine !== 'none')
              .length,
            clear: box(long, 'person').right <= box(long, 'clock').x,
            nameLines:
              box(long, 'person').height / box(lead(0), 'person').height,
            textDrop: text.getBoundingClientRect().y - box(long, 'person').y,
            leadGap: box(lead(0), 'clock').x - box(lead(0), 'person').right,
          };
        });
        expect(quiet).toMatchObject({
          chrome: ['0px', 'rgba(0, 0, 0, 0)', '0px'],
          sameFont: true,
          underlines: 0,
          nameLines: 1,
        });
        expect(quiet.clear).toBe(true);
        if (width === 576) {
          expect(Math.abs(quiet.textDrop)).toBeLessThan(4);
        } else expect(quiet.leadGap).toBeCloseTo(8, 0);
        expect(await opacity()).toBe('0');
        expect(await clock.locator('.ac-ui-timeline-full').isVisible()).toBe(
          !avatars,
        );
        const [textX] = before.firstLine;
        const [clockX] = before.clock;
        if (width === 576) {
          expect(before.bylineWidth).toBe(168);
          expect(textX).toBeGreaterThanOrEqual(168);
          expect(clockX).toBeLessThan(168);
        } else if (avatars) {
          expect(clockX).toBeLessThan(textX!);
        } else {
          expect(before.bylineWidth).toBe(64);
          expect(before.bodyWidth).toBe(575 - 64 - 4);
          expect(textX).toBe(0);
          expect(clockX).toBeGreaterThan(500);
          // Tab from the lead original into the plain, visually hidden time.
          await pane.locator('#message-case-0 .ac-ui-timeline-clock a').focus();
          await page.keyboard.press('Tab');
          expect(
            await control.evaluate((node) => node === document.activeElement),
          ).toBe(true);
        }
        expect(await control.getAttribute('tabindex')).toBe('0');
        expect(await control.textContent()).toMatch(/Ari, 9:03\sAM/);
        await control.focus();
        expect(await opacity()).toBe('1');
        expect(await measure()).toEqual(before);
        await control.blur();
        await follow.hover();
        expect(await opacity()).toBe('1');
        expect(await measure()).toEqual(before);
        await page.getByRole('button', { name: 'Toggle always' }).click();
        await page.mouse.move(850, 0);
        expect(await opacity()).toBe('1');
        expect(await measure()).toEqual(before);
        await page.getByRole('button', { name: 'Toggle always' }).click();
        expect(
          await page.evaluate(async () =>
            (
              await (
                window as unknown as { axe: typeof import('axe-core') }
              ).axe.run()
            ).violations.map(({ id }) => id),
          ),
        ).toEqual([]);
      }

      // Neither the rule nor its source icon is a destination.
      await pane.locator('.ac-ui-timeline-place svg').first().click();
      expect(await page.getByLabel('Timeline dispatches').textContent()).toBe(
        '[]',
      );
      await pane.getByRole('link', { name: 'Slack: #release' }).first().click();
      await pane
        .getByRole('link', { name: 'GitHub: Release rehearsal' })
        .click();
      await pane.locator('#message-case-0 .ac-ui-timeline-clock a').click();
      await pane.locator('#message-case-3 .ac-ui-timeline-clock a').click();
      await pane.getByRole('link', { name: 'Slack: #release' }).last().click();
      expect(
        JSON.parse(
          (await page.getByLabel('Timeline dispatches').textContent())!,
        ),
      ).toEqual([
        'slack-place:https://app.slack.com/archives/CREHEARSAL',
        'github-place:https://example.test/rehearsal',
        'slack-original:https://app.slack.com/archives/CREHEARSAL/p1234567890',
        'github-original:https://example.test/rehearsal/comments/1',
        'slack-place:https://app.slack.com/archives/CREHEARSAL',
      ]);
    }
    expect(unexpected).toEqual([]);
  } finally {
    await browser.close();
  }
});
