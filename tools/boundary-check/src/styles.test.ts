import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const eslint = join(require.resolve('eslint/package.json'), '../bin/eslint.js');
const rule = 'accomplice-style/no-one-off';

test.each([
  ['color', '<div className="#abc" />'],
  ['color', '<svg fill="rgb(1 2 3)" />'],
  ['color', '<div className={`bg-${"#abc"}`} />'],
  ['arbitrary', '<div className="hover:w-[17px] [&>span]:block" />'],
  [
    'arbitrary',
    'const a = ["hover:","[color:red]"].join(""); <div className={a} />',
  ],
  ['inline', '<div style={{ color: "red" }} />'],
  ['inline', 'const props = { style: { color: "red" } }; <div {...props} />'],
  ['inline', 'document.body.style.color = "red";'],
  [
    'inline',
    'const style = document.body["style"]; style.setProperty("color", "red");',
  ],
  ['inline', 'Object.assign(document.body.style, { color: "red" });'],
  ['inline', 'document.body.setAttribute("sty" + "le", "color:red");'],
  [
    'pass',
    'const words = ["#abc", "w-[17px]"]; <div className={`bg-ui-bg text-ui-text`}>{words[0]}</div>',
  ],
])('Mac lint evaluates %s fixture: %s', (expected, source) => {
  const result = spawnSync(
    process.execPath,
    [
      eslint,
      '--stdin',
      '--stdin-filename',
      'src/style-policy-fixture.tsx',
      '--format',
      'json',
    ],
    {
      cwd: join(root, 'apps/mac'),
      input: source,
      encoding: 'utf8',
      env: { ...process.env, NX_DAEMON: 'false' },
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(expected === 'pass' ? 0 : 1);
  const [{ messages }] = JSON.parse(result.stdout);
  if (expected === 'pass') expect(messages).toEqual([]);
  else
    expect(messages).toContainEqual(
      expect.objectContaining({ ruleId: rule, messageId: expected }),
    );
});

test.each([
  [
    'raw color',
    'const c = "#aabbee"; export const sample = <span color={c} />;',
    1,
  ],
  ['palette variable', 'export const sample = "var(--palette-mauve)";', 1],
  [
    'palette import',
    'import "../tokens/shipped.ts"; export const sample = null;',
    1,
  ],
  ['semantic role', 'export const sample = "var(--color-accent-text)";', 0],
] as const)(
  'UI component lint evaluates %s through the ESLint config',
  (name, source, status) => {
    const result = spawnSync(
      process.execPath,
      [
        eslint,
        '--stdin',
        '--stdin-filename',
        'src/components/style-policy-fixture.tsx',
        '--format',
        'json',
      ],
      { cwd: join(root, 'packages/ui'), input: source, encoding: 'utf8' },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(status);
    const [{ messages }] = JSON.parse(result.stdout);
    if (status === 0) expect(messages).toEqual([]);
    else
      expect(messages).toContainEqual(
        expect.objectContaining({
          ruleId: name === 'palette import' ? 'no-restricted-imports' : rule,
        }),
      );
  },
);

test('the UI and Mac stylesheet targets and the client-app boundary use the real CSS checker', () => {
  const script = join(root, 'tools/style-policy/check-stylesheets.mjs');
  const production = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: 'utf8',
  });
  expect(production.status, production.stderr).toBe(0);

  const fixtures = [
    ['apps/mac/src/fixture.css', 'body {color: #abc;}', 'mac-import-only'],
    ['apps/mac/src/fixture.css', '@import "@accomplice/ui/base.css";', ''],
    [
      'apps/mac/src/fixture.css',
      '@import "@accomplice/ui/components.css";',
      '',
    ],
    [
      'packages/ui/styles/components.css',
      'a { color: #abc; }',
      'ui-semantic-color',
    ],
    [
      'packages/ui/styles/components.css',
      'a { border-color: var(--palette-mauve, currentColor); }',
      'ui-semantic-color',
    ],
    [
      'packages/ui/styles/components.css',
      'a { background: var(--color-latte-mauve); }',
      'ui-semantic-color',
    ],
    [
      'packages/ui/styles/components.css',
      'a { background: var(--color-bg); color: var(--color-text); }',
      '',
    ],
    [
      'apps/service/src/fixture.css',
      '@import url("@accomplice/ui/theme.css");',
      'ui-client-app-only',
    ],
    [
      'packages/store/src/fixture.css',
      '@import "../../ui/styles/base.css";',
      'ui-client-app-only',
    ],
    [
      'packages/ui/src/fixture.css',
      '@import "@accomplice/sdk/some.css";',
      'ui-no-workspace-dependencies',
    ],
  ];
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { checkStylesheet } from './tools/style-policy/check-stylesheets.mjs';
    console.log(JSON.stringify(${JSON.stringify(fixtures)}.map(([file, source]) => checkStylesheet(source, file))));
  `,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  const issues = JSON.parse(result.stdout);
  fixtures.forEach(([, , expected], index) => {
    if (expected)
      expect(issues[index]).toEqual([expect.stringContaining(`[${expected}]`)]);
    else expect(issues[index]).toEqual([]);
  });
});
