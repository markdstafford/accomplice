import { reportMacShadow } from './mac-shadow.mjs';
import { appendFileSync } from 'node:fs';
import { commit, mergeBase } from './comparison.mjs';
import { packageSelected } from './groups.mjs';
import { root } from './verify.mjs';

const env = process.env;
const output = (values) => {
  for (const [name, value] of Object.entries(values)) {
    console.log(name + ': ' + value);
    appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n');
  }
};

try {
  const event = env.GITHUB_EVENT_NAME;
  if (process.argv[2] === 'fallback') {
    if (event === 'pull_request') {
      output({
        base: mergeBase(
          root,
          commit(root, env.PR_BASE),
          commit(root, env.PR_HEAD),
        ),
      });
    } else if (event === 'push' && !/^0+$/.test(env.PUSH_BEFORE)) {
      output({ base: commit(root, env.PUSH_BEFORE) });
    } else {
      output({ bootstrap: 'true' });
    }
  } else if (process.argv[2] === 'publish') {
    const head = commit(root, 'HEAD');
    if (env.BOOTSTRAP === 'true' && event !== 'pull_request') {
      output({
        head,
        mode: 'bootstrap',
        packaging: packageSelected(root, { full: true, event }),
      });
    } else {
      const base = commit(root, env.NX_BASE);
      if (commit(root, env.NX_HEAD) !== head)
        throw new Error('expected clean CI check commit at HEAD');
      mergeBase(root, base, head);
      const packageBase =
        event === 'pull_request'
          ? mergeBase(root, commit(root, env.PR_BASE), head)
          : undefined;
      const comparison = { head, base, packageBase, event };
      const packaging = packageSelected(root, comparison);
      output({
        head,
        base,
        mode: 'affected',
        ...(packageBase ? { package_base: packageBase } : {}),
        packaging,
      });
      reportMacShadow(root, comparison, packaging);
    }
  } else {
    throw new Error('expected fallback or publish');
  }
} catch (error) {
  console.error('CI comparison: ' + error.message);
  process.exitCode = 1;
}
