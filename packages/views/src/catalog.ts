import {
  operationsFor,
  type PropertyDefinition,
  type PropertyDefinitionInput,
} from '@accomplice/properties';
import {
  attentionImportance,
  attentionValue,
  type BuiltinViewKey,
  type ViewDefinition,
} from '@accomplice/contract';

import { canGroup } from './grouping.js';

const base = {
  itemKind: 'conversation',
  origin: 'rule',
  scope: 'personal',
  correctable: false,
} as const;
const adapters = [
  { ...base, name: 'topAsk', kind: 'text' },
  { ...base, name: 'whyHeadline', kind: 'text' },
  { ...base, name: 'breakthrough', kind: 'text' },
  { ...base, name: 'hasActivitySinceOpened', kind: 'flag' },
  { ...base, name: 'waitedSince', kind: 'date' },
  { ...base, name: 'activeChoice', kind: 'choice', choices: ['done', 'mute'] },
  {
    ...base,
    name: 'attention',
    kind: 'choice',
    choices: [...attentionValue.options].reverse(),
  },
  {
    ...base,
    name: 'importance',
    kind: 'choice',
    choices: attentionImportance.options,
  },
] as const satisfies readonly PropertyDefinitionInput[];

const labels: Record<string, string> = {
  title: 'Title',
  summary: 'Summary',
  state: 'State',
  outcome: 'Outcome',
  progress: 'Progress',
  topAsk: 'Top ask',
  whyHeadline: 'Why',
  mover: 'Mover',
  places: 'Places',
  participants: 'Participants',
  topics: 'Topics',
  startedAt: 'Started',
  lastActivityAt: 'Last activity',
  messageCount: 'Message count',
  lifecycleState: 'Lifecycle state',
  outcomeStatus: 'Outcome status',
  attention: 'Attention',
  importance: 'Importance',
  activeChoice: 'Active choice',
  breakthrough: 'Breakthrough',
  hasActivitySinceOpened: 'Has activity since opened',
  waitedSince: 'Waited since',
};
export type Catalog = ReadonlyMap<string, PropertyDefinition>;
export function conversationCatalog(
  find: (name: string) => PropertyDefinition | undefined,
): Catalog {
  const result = new Map<string, PropertyDefinition>();
  for (const name of Object.keys(labels)) {
    const adapter = adapters.find((def) => def.name === name);
    const def = adapter
      ? { ...adapter, staleUsableForViewOps: adapter.kind !== 'text' }
      : find(name);
    if (def) result.set(name, def);
  }
  return result;
}
export const capabilities = (catalog: Catalog) =>
  Array.from(catalog, ([property, def]) => ({
    property,
    label: labels[property] ?? property,
    kind: def.kind,
    sortable: !!operationsFor(def).sort,
    groupable: canGroup(def),
    ...(def.kind === 'choice' ? { choices: [...def.choices] } : {}),
  }));
export const builtinKeys = ['todo', 'catch-up', 'all'] as const;
const importance = { property: 'importance', direction: 'desc' } as const;
const recent = { property: 'lastActivityAt', direction: 'desc' } as const;
const core = ['title', 'state', 'attention'];
export function builtinDefinition(
  ownerId: string,
  key: BuiltinViewKey,
): ViewDefinition {
  const base = {
    id: ownerId + '-' + key,
    ownerId,
    itemKind: 'conversation',
    pinned: false,
    shipped: true,
    sort: [recent],
    rowProperties: [...core, 'lastActivityAt'],
    pinnedPreviewProperties: ['state'],
    previewFold: 1,
  } satisfies Omit<ViewDefinition, 'name'>;
  if (key === 'all') return { ...base, name: 'All' };
  if (key === 'catch-up')
    return {
      ...base,
      name: 'Catch up',
      sort: [importance, recent],
      rowProperties: [...core, 'importance', 'lastActivityAt'],
      filter: {
        match: 'allOf',
        conditions: [
          { property: 'attention', operator: 'is', operands: ['watch'] },
          {
            property: 'hasActivitySinceOpened',
            operator: 'is',
            operands: [true],
          },
        ],
      },
    };
  return {
    ...base,
    name: 'To do',
    itemKind: 'eligible',
    sort: [importance, { property: 'waitedSince', direction: 'asc' }],
    rowProperties: [...core, 'importance', 'topAsk', 'waitedSince'],
    pinnedPreviewProperties: ['topAsk', 'state'],
    previewFold: 2,
    filter: {
      match: 'allOf',
      conditions: [
        { property: 'attention', operator: 'is', operands: ['input'] },
      ],
    },
  };
}
