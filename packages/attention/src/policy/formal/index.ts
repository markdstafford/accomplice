import type { AttentionEvidence, AttentionPolicy } from '@accomplice/contract';
import type {
  Contributor,
  ItemSignals,
  SignalAsk,
} from '../../signals/types.js';
import type { Occurrence } from '../combine.js';

type Evidence = AttentionEvidence;
const message = (id: string): Evidence => ({ kind: 'message', id });
const activity = (id: string): Evidence => ({ kind: 'activity', id });
const place = (id: string): Evidence => ({ kind: 'place', id });
const participant = (
  id: string,
  label: Extract<Evidence, { kind: 'participant' }>['label'],
): Evidence => ({ kind: 'participant', id, label });
const automated = (
  actor: Contributor | null,
): actor is Contributor & { kind: 'bot' | 'agent' } =>
  actor?.kind === 'bot' || actor?.kind === 'agent';

const askPredicates = {
  'manager-asks': (s: ItemSignals, ask: SignalAsk) =>
    ask.requester.kind === 'person' && s.manager === ask.requester.id
      ? [participant(ask.requester.id, 'manager')]
      : [],
  'automated-request': (_s: ItemSignals, ask: SignalAsk) =>
    automated(ask.requester)
      ? [participant(ask.requester.id, ask.requester.kind)]
      : [],
};

const itemPredicates = {
  'owned-topic': (s: ItemSignals): Evidence[] =>
    (s.topics ?? []).flatMap((topic) =>
      topic.relationship === 'owner'
        ? [
            {
              kind: 'topic',
              id: topic.id,
              weight: topic.weight,
              relationship: topic.relationship,
            },
          ]
        : [],
    ),
  'manager-participates': (s: ItemSignals) =>
    s.manager === null
      ? []
      : [
          ...s.messages
            .filter(
              (m) => m.actor?.kind === 'person' && m.actor.id === s.manager,
            )
            .map((m) => message(m.id)),
          ...s.activities
            .filter(
              (a) =>
                a.addedViewer &&
                a.actor?.kind === 'person' &&
                a.actor.id === s.manager,
            )
            .map((a) => activity(a.id)),
        ].flatMap((entry) => [entry, participant(s.manager!, 'manager')]),
  'direct-mention': (s: ItemSignals) =>
    s.messages.flatMap((m) =>
      (m.knownAuthor ?? !!m.actor) &&
      !(m.own ?? m.actor?.own) &&
      m.mentionedViewer
        ? [message(m.id)]
        : [],
    ),
  'own-participation': (s: ItemSignals) =>
    s.messages.flatMap((m) =>
      (m.own ?? m.actor?.own)
        ? [message(m.id), ...(m.actor ? [participant(m.actor.id, 'self')] : [])]
        : [],
    ),
  'person-direct-message': (s: ItemSignals) =>
    s.messages.flatMap((m) =>
      m.actor?.kind === 'person' &&
      !m.actor.own &&
      m.place?.addressedToViewer &&
      (m.place.kind === 'dm' || m.place.kind === 'group-dm')
        ? [message(m.id), participant(m.actor.id, 'person'), place(m.place.id)]
        : [],
    ),
  'important-place': (s: ItemSignals) =>
    s.places.flatMap((p) =>
      p.important && (p.kind === 'channel' || p.kind === 'private-channel')
        ? [place(p.id)]
        : [],
    ),
  'automated-notification': (s: ItemSignals): Evidence[] => {
    if (
      s.asks === null ||
      s.asks.length ||
      s.topics === null ||
      s.topicsComplete === false ||
      s.topics.some((t) => t.relationship !== null)
    )
      return [];
    const contributors = [
      ...s.messages.map((m) => ({ reference: message(m.id), actor: m.actor })),
      ...s.activities.map((a) => ({
        reference: activity(a.id),
        actor: a.actor,
      })),
    ];
    if (
      !contributors.length ||
      contributors.some(({ actor }) => !automated(actor))
    )
      return [];
    return [
      ...contributors.flatMap(({ reference, actor }) =>
        automated(actor) ? [reference, participant(actor.id, actor.kind)] : [],
      ),
      ...(['asks', 'topics', 'actors'] as const).map((collection) => ({
        kind: 'collection' as const,
        collection,
        revision: s.revisions[collection],
      })),
    ];
  },
};

export function evaluateFormal(
  policy: AttentionPolicy,
  signals: ItemSignals,
): Occurrence[] {
  const matches: Occurrence[] = [];
  for (const rule of policy.rules) {
    if (rule.trigger.kind !== 'formal') continue;
    if (rule.scope === 'ask') {
      for (const ask of signals.asks ?? []) {
        const evidence = askPredicates[rule.trigger.predicate](signals, ask);
        if (evidence.length)
          matches.push({
            ruleId: rule.id,
            askId: ask.id,
            evidence: [
              { kind: 'ask', id: ask.id },
              ...(ask.introduction ? [ask.introduction] : []),
              ...evidence,
            ],
          });
      }
    } else {
      const evidence = itemPredicates[rule.trigger.predicate](signals);
      if (evidence.length)
        matches.push({ ruleId: rule.id, askId: null, evidence });
    }
  }
  return matches;
}
