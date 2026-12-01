import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

import { isClientApp, workspace } from './project-tags.mjs';
const ui = resolve(workspace, 'packages/ui');
const macImports = new Set([
  '@accomplice/ui/base.css',
  '@accomplice/ui/mac-compat.css',
  '@accomplice/ui/theme.css',
  '@accomplice/ui/components.css',
]);
const isUnder = (root, file) => {
  const path = relative(root, file);
  return path === '' || (!path.startsWith('..') && !path.startsWith('/'));
};

function packageRoot(file) {
  const [kind, project] = relative(workspace, file).split('/');
  return ['apps', 'packages'].includes(kind) && project
    ? resolve(workspace, kind, project)
    : undefined;
}

const readImport = (params) =>
  /^(?:url\(\s*)?(['"])([^'"]+)\1/.exec(params)?.[2] ??
  /^url\(\s*([^\s)'"]+)\s*\)/.exec(params)?.[1];

// The same checker is used by Mac lint, repository policy checks, and fixtures.
export function checkStylesheet(source, file) {
  const path = resolve(workspace, file);
  const project = packageRoot(path);
  const importOnly = project === resolve(workspace, 'apps/mac');
  const issues = [];
  const tree = postcss.parse(source, { from: path });
  const report = (node, id, message) =>
    issues.push(`${file}:${node.source.start.line}: [${id}] ${message}`);
  for (const node of tree.nodes) {
    if (
      importOnly &&
      node.type !== 'comment' &&
      (node.type !== 'atrule' ||
        node.name.toLowerCase() !== 'import' ||
        node.nodes)
    ) {
      report(
        node,
        'mac-import-only',
        'Mac stylesheets may only import approved UI stylesheets.',
      );
    }
  }
  if (
    project === ui &&
    /^components(?:[/.]|$)/.test(relative(resolve(ui, 'styles'), path))
  ) {
    const roles =
      /^(?:bg(?:-sunken|-deep)?|overlay-bg|text(?:-muted)?|accent(?:-text|-hover|-tint(?:-strong)?)?|on-accent|(?:ok|warn|danger)-(?:text|tint)|danger-hover|border(?:-strong|-control)?|ring|scrim)$/;
    tree.walkDecls((node) => {
      const functions =
        /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color(?:-mix)?|light-dark)\s*\(/i;
      const references = Array.from(
        node.value.matchAll(/var\(\s*(--[\w-]+)/gi),
        ([, name]) => name,
      );
      const readsPalette = references.some(
        (name) =>
          /^--(?:palette-|catppuccin-)/i.test(name) ||
          (/^--color-/i.test(name) && !roles.test(name.slice(8))),
      );
      const cssValue = node.value.replace(/var\(\s*--[\w-]+\s*,?/gi, '(');
      const words =
        cssValue
          .replace(/['"][^'"]*['"]/g, '')
          .match(/(?<![\w-])[a-z][\w-]*/gi) ?? [];
      if (
        readsPalette ||
        functions.test(cssValue) ||
        (/(?:color|background|border|shadow|outline|fill|stroke)/i.test(
          node.prop,
        ) &&
          words.some(
            (word) =>
              !/^(?:none|transparent|currentcolor|inherit|initial|unset|solid|dashed|dotted|double|inset|auto|border|box|calc)$/i.test(
                word,
              ),
          ))
      )
        report(
          node,
          'ui-semantic-color',
          'Use a semantic design-system color.',
        );
    });
  }
  tree.walkAtRules(/^import$/i, (node) => {
    const specifier = readImport(node.params)?.replace(/[?#].*$/, '');
    if (!specifier || node.parent !== tree || node.nodes) {
      report(node, 'stylesheet-import', 'Use a top-level literal CSS import.');
      return;
    }
    const target =
      specifier.startsWith('.') || specifier.startsWith('/')
        ? resolve(dirname(path), specifier)
        : undefined;
    const targetProject = target && packageRoot(target);
    const uiImport =
      /^@accomplice\/ui(?:\/|$)/.test(specifier) ||
      (target && isUnder(ui, target));
    if (uiImport && project !== ui && !isClientApp(project)) {
      report(
        node,
        'ui-client-app-only',
        'Only client applications may import @accomplice/ui.',
      );
    }
    if (
      project === ui &&
      ((targetProject && targetProject !== ui) ||
        (/^@accomplice\//.test(specifier) && !uiImport))
    ) {
      report(
        node,
        'ui-no-workspace-dependencies',
        '@accomplice/ui may not import another workspace project.',
      );
    }
    if (
      importOnly &&
      (!macImports.has(specifier) ||
        node.params.replaceAll('"', "'") !== `'${specifier}'`)
    ) {
      report(
        node,
        'mac-import-only',
        'Mac stylesheets may only import approved UI stylesheets.',
      );
    }
  });
  return issues;
}

function* stylesheets(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = resolve(root, entry.name);
    if (
      entry.isDirectory() &&
      !['node_modules', 'dist', 'src-tauri', 'target', 'coverage'].includes(
        entry.name,
      )
    ) {
      yield* stylesheets(path);
    } else if (entry.isFile() && /\.css$/i.test(entry.name)) yield path;
  }
}

export function checkStylesheets(paths) {
  return paths.flatMap((dir) =>
    [...stylesheets(resolve(workspace, dir))].flatMap((path) =>
      checkStylesheet(readFileSync(path, 'utf8'), relative(workspace, path)),
    ),
  );
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const paths = process.argv.slice(2);
  const issues = checkStylesheets(paths.length ? paths : ['apps', 'packages']);
  if (issues.length) {
    console.error(issues.join('\n'));
    process.exitCode = 1;
  }
}
