import { build, resolveConfig } from 'vite';
import { expect, test, vi } from 'vitest';

test('the dev-only gate is absent from the normal Vitest entry', () => {
  expect(import.meta.env.ACCOMPLICE_MAC_DEV).toBeFalsy();
});

test('the Mac Vite gate is on only for the explicitly enabled server, not packaged assets', async () => {
  const flag = 'import.meta.env.ACCOMPLICE_MAC_DEV';
  const gate = async (
    command: 'serve' | 'build',
    mode: string,
    isPreview = false,
  ) => {
    const resolved = await resolveConfig(
      { mode },
      command,
      mode,
      undefined,
      isPreview,
    );
    return resolved.define?.[flag];
  };
  try {
    vi.stubEnv('ACCOMPLICE_MAC_DEV', '1');
    expect(await gate('serve', 'development')).toBe('true');
    expect(await gate('serve', 'production', true)).toBe('false');
    expect(await gate('build', 'production')).toBe('false');
    vi.stubEnv('NODE_ENV', 'development');
    expect(await gate('build', 'development')).toBe('false');
    vi.stubEnv('ACCOMPLICE_MAC_DEV', '0');
    expect(await gate('serve', 'development')).toBe('false');
  } finally {
    vi.unstubAllEnvs();
  }
});

test.each(['production', 'development'])(
  '%s web build bundles local fonts but no lab modules, assets, or shortcut',
  async (mode) => {
    vi.stubEnv('ACCOMPLICE_MAC_DEV', '1');
    vi.stubEnv('NODE_ENV', mode);
    try {
      const built = await build({
        mode,
        build: { write: false },
        logLevel: 'error',
      });
      for (const bundle of Array.isArray(built) ? built : [built]) {
        if (!('output' in bundle))
          throw new Error('Expected Mac web build output');
        const outputs = bundle.output;
        expect(
          outputs
            .filter((item) => item.fileName.endsWith('.html'))
            .map((item) => item.fileName),
        ).toEqual(['index.html']);
        const assets = outputs.filter((output) => output.type === 'asset');
        const css = assets
          .filter(({ fileName }) => fileName.endsWith('.css'))
          .map(({ source }) => Buffer.from(source).toString())
          .join('\n');
        const urls = [...css.matchAll(/url\(\s*['"]?([^'"\s)]+)/g)].map(
          ([, url]) => url,
        );
        for (const prefix of ['InterVariable-', 'FiraCode-']) {
          const font = assets.find(
            ({ fileName }) =>
              fileName.startsWith(`assets/${prefix}`) &&
              fileName.endsWith('.woff2'),
          );
          if (!font) throw new Error(`Missing bundled ${prefix} WOFF2`);
          expect(Buffer.from(font.source).subarray(0, 4).toString()).toBe(
            'wOF2',
          );
          expect(urls).toContain(`/${font.fileName}`);
        }
        for (const item of outputs) {
          if (item.type === 'chunk') {
            expect(
              Object.keys(item.modules).some((id) =>
                /(?:\/packages\/ui\/src\/lab\/|\/apps\/mac\/src\/dev\/lab-host)/.test(
                  id,
                ),
              ),
            ).toBe(false);
            expect(item.code).not.toContain('Preview accent');
            expect(item.code).not.toContain('Could not open the design lab');
          } else if (typeof item.source === 'string') {
            expect(item.source).not.toContain('ui-lab-');
          }
        }
      }
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
