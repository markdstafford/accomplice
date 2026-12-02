import type { AskProfile } from '../asks/inputs.js';
import type { SignalPlace, SignalTopic } from '../signals/types.js';

export interface Relationships extends AskProfile {
  team?: readonly string[];
  vips?: readonly string[];
  selfMaterial?: readonly string[];
}

export function resolveProfile(
  relationships: Relationships,
  topics: readonly SignalTopic[] | null,
  places: readonly SignalPlace[],
) {
  const related = (label: SignalTopic['relationship']) =>
    topics
      ?.filter(({ relationship }) => relationship === label)
      .map(({ id }) => id) ?? [];
  return {
    manager: relationships.manager,
    team: relationships.team ?? [],
    vips: relationships.vips ?? [],
    commitments: [] as readonly never[],
    ownedTopics: related('owner'),
    contributedTopics: related('contributor'),
    followedTopics: related('follower'),
    importantPlaces: places
      .filter(({ important }) => important)
      .map(({ id }) => id),
  };
}
