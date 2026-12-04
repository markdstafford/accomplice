import { viewDefinition } from '@accomplice/contract';
import { operationsFor, valueSchema } from '@accomplice/properties';
import { canGroup } from './grouping.js';
import type { Catalog } from './catalog.js';

export const definitionSchema = (kinds: ReadonlyMap<string, Catalog>) =>
  viewDefinition.superRefine((view, ctx) => {
    const report = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const catalog = kinds.get(view.itemKind);
    if (!catalog) return report(['itemKind'], 'Unknown view scope');
    const checkUnique = (keys: string[], path: string) => {
      if (new Set(keys).size !== keys.length)
        report([path], 'Duplicate property');
    };
    for (const key of ['rowProperties', 'pinnedPreviewProperties'] as const) {
      checkUnique(view[key], key);
      for (const property of view[key])
        if (!catalog.has(property)) report([key], 'Unknown property');
    }
    checkUnique(
      view.sort.map(({ property }) => property),
      'sort',
    );
    for (const [i, { property }] of view.sort.entries()) {
      const def = catalog.get(property);
      if (!def || !operationsFor(def).sort)
        report(['sort', i], 'Property cannot sort');
    }
    if (view.group) {
      const def = catalog.get(view.group);
      if (!def || !canGroup(def)) report(['group'], 'Property cannot group');
    }
    const conditions = view.filter?.conditions ?? [];
    checkUnique(
      conditions.map(({ property }) => property),
      'filter',
    );
    conditions.forEach(({ property, operator, operands }, i) => {
      const path = ['filter', 'conditions', i];
      const def = catalog.get(property);
      if (!def || !operationsFor(def).filter)
        return report(path, 'Property cannot filter');
      const many =
        def.kind === 'labels' || (def.kind === 'reference' && def.multiple);
      const range = def.kind === 'date' || def.kind === 'number';
      const valid =
        operator === 'empty' || operator === 'notEmpty'
          ? operands.length === 0
          : operator === 'between'
            ? range &&
              operands.length === 2 &&
              Number(operands[0]) <= Number(operands[1])
            : operands.length === 1 &&
              (many
                ? operator === 'contains' || operator === 'notContains'
                : operator === 'is' ||
                  operator === 'isNot' ||
                  (range && (operator === 'before' || operator === 'after')));
      if (
        !valid ||
        operands.some(
          (v) => !valueSchema(def).safeParse(many ? [v] : v).success,
        )
      )
        report(path, 'Invalid operands for property');
    });
  });
export type DefinitionSchema = ReturnType<typeof definitionSchema>;
