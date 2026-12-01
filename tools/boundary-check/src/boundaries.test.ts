import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { beforeAll, expect, test } from 'vitest';
import { boundaryCases } from './index.js';
import { loadNx } from './nx-locator.test-support.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const nxRule = '@nx/enforce-module-boundaries';
const contractRule = 'no-restricted-imports';
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: join(root, 'eslint.config.mjs'),
});

let nx: Awaited<ReturnType<typeof loadNx>>;

beforeAll(async () => {
  nx = await loadNx();
  expect(nx.lintGraph.nodes).toEqual(nx.graph.nodes);
}, 30_000);

test.each(boundaryCases)(
  '%s / %s → packages/%s (%s)',
  async (source, fixture, target, outcome) => {
    const path = `${source}/src/__boundary_fixtures__/${fixture}.ts`;
    const fixturePath = `${path}.fixture`;
    const text = await readFile(join(root, fixturePath), 'utf8');
    const program = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      false,
    );

    const [statement] = program.statements;
    if (
      program.statements.length !== 1 ||
      !statement ||
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      throw new Error(`Expected one literal import in ${fixturePath}`);
    }

    const specifier = statement.moduleSpecifier.text;
    expect(specifier).toBe(`@accomplice/${target}`);

    const owner = nx.owner(path);
    if (!owner) throw new Error(`Nx does not own ${path}`);
    expect(nx.graph.nodes[owner]?.data.root).toBe(source);
    expect(nx.fileDependencies(owner, fixturePath)).toEqual([]);

    const [pkg, subpath] = target.split('/');
    const resolved = nx.resolve(specifier, path);
    expect(
      resolved?.data.root,
      `Nx must resolve ${specifier} from ${path}`,
    ).toBe(`packages/${pkg}`);
    const metadata = resolved?.data.metadata?.js;
    expect(metadata?.isInPackageManagerWorkspaces).toBe(true);
    expect(metadata?.packageName).toBe(`@accomplice/${pkg}`);
    const exports = metadata?.packageExports;
    expect(
      typeof exports === 'object' &&
        exports?.[subpath ? `./${subpath}` : '.'] != null,
    ).toBe(true);

    const filePath = join(root, path);
    expect(await eslint.isPathIgnored(filePath)).toBe(false);
    const config = await eslint.calculateConfigForFile(filePath);
    expect(config?.rules?.[nxRule]?.[0]).toBe(2);

    const results = await eslint.lintText(text, {
      filePath,
      warnIgnored: true,
    });
    expect(results).toHaveLength(1);
    const messages = results[0]!.messages;
    expect(
      messages.filter(({ fatal, ruleId }) => fatal || ruleId === null),
    ).toEqual([]);

    const errors = messages.filter(({ severity }) => severity === 2);
    if (outcome === 'nx-error') {
      expect(errors).toContainEqual(
        expect.objectContaining({ ruleId: nxRule, severity: 2 }),
      );
    } else if (outcome === 'contract-error') {
      expect(errors).toContainEqual(
        expect.objectContaining({ ruleId: contractRule, severity: 2 }),
      );
    } else {
      expect(errors).toEqual([]);
    }
  },
);

test('the real SDK edge points to the contract; the contract has no workspace dependencies', () => {
  const internalTargets = (project: string) =>
    nx.graph.dependencies[project]
      ?.filter(({ target }) => target in nx.graph.nodes)
      .map(({ target }) => target);
  expect(internalTargets('@accomplice/sdk')).toContain('@accomplice/contract');
  expect(internalTargets('@accomplice/contract')).toEqual([]);
  expect(internalTargets('@accomplice/ui')).toEqual([]);
  expect(internalTargets('@accomplice/mac')).toContain('@accomplice/ui');
});
