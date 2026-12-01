import { build } from 'vite';
import { expect, test } from 'vitest';

test('the standalone build includes and references both local WOFF2 fonts', async () => {
  const built = await build({ build: { write: false }, logLevel: 'error' });
  for (const bundle of Array.isArray(built) ? built : [built]) {
    if (!('output' in bundle)) throw new Error('Expected lab web build output');
    const assets = bundle.output.filter((output) => output.type === 'asset');
    const css = assets
      .filter(({ fileName }) => fileName.endsWith('.css'))
      .map(({ source }) => Buffer.from(source).toString('utf8'))
      .join('\n');
    const urls = [...css.matchAll(/url\(\s*['"]?([^'"\s)]+)/g)].map(
      ([, url]) => url,
    );
    for (const prefix of ['InterVariable-', 'FiraCode-']) {
      const fonts = assets.filter(
        ({ fileName }) =>
          fileName.startsWith(`assets/${prefix}`) &&
          fileName.endsWith('.woff2'),
      );
      expect(fonts.length, `missing bundled ${prefix} WOFF2`).toBeGreaterThan(
        0,
      );
      for (const font of fonts) {
        expect(Buffer.from(font.source).subarray(0, 4).toString()).toBe('wOF2');
        expect(urls).toContain(`/${font.fileName}`);
      }
    }
  }
});
