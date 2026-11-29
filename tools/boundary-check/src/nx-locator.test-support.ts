import { createRequire } from 'node:module';
import type { ProjectGraph } from 'nx/src/config/project-graph.js';
import { readFileMapCache } from 'nx/src/project-graph/nx-deps-cache.js';
import {
  createProjectGraphAsync,
  readCachedProjectGraph,
} from 'nx/src/project-graph/project-graph.js';
import {
  createProjectRootMappings,
  findProjectForPath,
} from 'nx/src/project-graph/utils/find-project-for-path.js';

type Locator = {
  findProjectFromImport(
    specifier: string,
    workspaceRelativePath: string,
  ): string | null;
};

export async function loadNx() {
  const graph = await createProjectGraphAsync();
  // The rule reads the written graph, and skips its checks if that cache is unavailable.
  const lintGraph = readCachedProjectGraph();
  const fileMap = readFileMapCache()?.fileMap.projectFileMap;
  if (!fileMap) throw new Error('Nx did not write its project file map');

  const require = createRequire(import.meta.url);
  const requireFromPlugin = createRequire(require.resolve('@nx/eslint-plugin'));
  // Require the exact @nx/js instance used by this version of the ESLint plugin.
  const { TargetProjectLocator } = requireFromPlugin('@nx/js/internal') as {
    TargetProjectLocator: new (
      nodes: ProjectGraph['nodes'],
      externalNodes: ProjectGraph['externalNodes'],
    ) => Locator;
  };
  const locator = new TargetProjectLocator(
    lintGraph.nodes,
    lintGraph.externalNodes,
  );
  const roots = createProjectRootMappings(lintGraph.nodes);

  return {
    graph,
    lintGraph,
    owner: (file: string) => findProjectForPath(file, roots),
    resolve: (specifier: string, file: string) => {
      const name = locator.findProjectFromImport(specifier, file);
      return name === null ? undefined : lintGraph.nodes[name];
    },
    fileDependencies: (project: string, file: string) =>
      fileMap[project]?.find((entry) => entry.file === file)?.deps ?? [],
  };
}
