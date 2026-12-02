import type { resolveProfile } from '../profile/resolve.js';
import type { PropertyValue } from '@accomplice/properties';
import type { AttentionEvidence, AskKind } from '@accomplice/contract';

export type ContributorKind = 'person' | 'bot' | 'agent';
export interface Contributor {
  id: string;
  kind: ContributorKind | null;
  own: boolean;
}
export interface SignalPlace {
  id: string;
  kind: 'channel' | 'private-channel' | 'dm' | 'group-dm';
  addressedToViewer: boolean;
  important: boolean;
}
type RecordReference = Extract<
  AttentionEvidence,
  { kind: 'message' | 'activity' }
>;
export interface SignalMessage {
  id: string;
  actor: Contributor | null;
  mentionedViewer: boolean;
  own?: boolean;
  knownAuthor?: boolean;
  place: SignalPlace | null;
  text: string | null;
}
export interface SignalActivity {
  id: string;
  actor: Contributor | null;
  addedViewer: boolean;
}
export interface SignalAsk {
  id: string;
  kind: AskKind;
  requester: Contributor;
  since: number;
  need: string;
  introduction: RecordReference | null;
}
export interface SignalTopic {
  id: string;
  name: string;
  description: string;
  relationship: 'owner' | 'contributor' | 'follower' | null;
  weight: 'low' | 'medium' | 'high';
}
export interface ItemSignals {
  self: string | null;
  profile?: ReturnType<typeof resolveProfile>;
  upstream?: Readonly<Record<string, PropertyValue>>;
  manager: string | null;
  messages: readonly SignalMessage[];
  activities: readonly SignalActivity[];
  places: readonly SignalPlace[];
  asks: readonly SignalAsk[] | null;
  topics: readonly SignalTopic[] | null;
  topicsComplete?: boolean | undefined;
  checking: boolean;
  revisions: { asks: number; topics: number; actors: number };
}
