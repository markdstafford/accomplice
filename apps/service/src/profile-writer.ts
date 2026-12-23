import {
  routes,
  validateReply,
  type ContractReply,
  type Profile,
} from '@accomplice/contract';
import {
  currentConversationBinding,
  currentConversationPlace,
} from '@accomplice/conversations';
import {
  listImportantPlaceIds,
  type AttentionJudgments,
} from '@accomplice/attention';
import type { Participants } from '@accomplice/participants';
import { slackAccessOpen } from '@accomplice/sources';
import type { Topics } from '@accomplice/topics';
import {
  executeAction,
  readLogHead,
  readViewReadFence,
  type ActionIdentity,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
  type ReceiptScopes,
} from '@accomplice/store';
import { errorReply } from './actions.js';
import { suggestProfile } from './profile-suggestions.js';

type PersonEdit = 'putProfileManager' | 'addProfileVip' | 'removeProfileVip';
type PlaceEdit = 'addImportantPlace' | 'removeImportantPlace';
export type ProfileRequest =
  | {
      route: 'listParticipants';
      after: string;
      limit: number;
      search?: string | undefined;
    }
  | { route: 'getProfile' | 'getProfileSuggestions' }
  | { route: 'getAccountParticipant'; accountId: string }
  | {
      route: PersonEdit;
      participantId: string;
      action: ActionIdentity;
      at: number;
    }
  | { route: PlaceEdit; placeId: string; action: ActionIdentity; at: number };
export type ProfileResponse = {
  reply: ContractReply;
  head: number;
  identityFence?: ReturnType<typeof readViewReadFence> & {
    sourceId: string;
    viewer: string;
  };
};

export class ProfileWriter {
  constructor(
    private readonly db: ApplicationDatabase,
    private readonly receipts: ReceiptScopes,
    private readonly people: Participants,
    private readonly topics: Pick<Topics, 'profileTopics'>,
    private readonly judgments: Pick<
      AttentionJudgments,
      'importantPlaceChanged'
    >,
    private readonly invalidate: (tx: DatabaseTransaction) => void,
    private readonly managerChanged: (
      tx: DatabaseTransaction,
      sourceId: string,
      viewer: string,
      previous: { manager: string | null; managerAccount: string | null },
    ) => void,
    private readonly observeSuggestions: (
      outcome: string,
      durationMs: number,
    ) => void,
  ) {}

  handle(request: ProfileRequest): ProfileResponse {
    if (request.route === 'getAccountParticipant')
      return this.db.readCommitted((db) => {
        const stamp = readViewReadFence(db);
        const binding = currentConversationBinding(db);
        if (binding && slackAccessOpen(db, binding.sourceId)) {
          const { sourceId, viewer } = binding;
          const body = this.people.identityForAccount(
            db,
            sourceId,
            viewer,
            request.accountId,
          );
          if (body)
            return {
              reply: { status: 200, body },
              head: stamp.head,
              identityFence: { ...stamp, sourceId, viewer },
            };
        }
        return { reply: errorReply('not_found'), head: stamp.head };
      });
    if (request.route === 'listParticipants')
      return this.db.readCommitted((db) => {
        const { participants, next } = currentConversationBinding(db)
          ? this.people.listVisible(db, request.after, request.limit, {
              search: request.search,
            })
          : { participants: [], next: null };
        return {
          reply: { status: 200, body: { participants, nextCursor: next } },
          head: readLogHead(db).head,
        };
      });
    if (!('action' in request)) {
      if (request.route === 'getProfile')
        return this.db.readCommitted((db) => ({
          reply: { status: 200, body: this.#read(db) },
          head: readLogHead(db).head,
        }));
      const started = performance.now();
      try {
        const result = this.db.readCommitted((db) => ({
          reply: { status: 200, body: suggestProfile(db, this.people) },
          head: readLogHead(db).head,
        }));
        this.observeSuggestions('read', performance.now() - started);
        return result;
      } catch (error) {
        this.observeSuggestions('failed', performance.now() - started);
        throw error;
      }
    }
    const reply =
      executeAction(
        this.db,
        request.action,
        () => request.at,
        (tx) => {
          const binding = currentConversationBinding(tx.db)!;
          if ('placeId' in request) {
            if (
              this.judgments.importantPlaceChanged(
                tx,
                binding,
                request.placeId,
                request.route === 'addImportantPlace',
              )
            )
              this.invalidate(tx);
          } else {
            const manager = request.route === 'putProfileManager';
            const previous = manager
              ? this.people.askProfile(tx.db, binding.sourceId, binding.viewer)
              : undefined;
            const changed = this.people.setProfileLabel(
              tx,
              request.participantId,
              manager ? 'manager' : 'vip',
              request.route !== 'removeProfileVip',
              request.at,
            );
            if (changed) this.invalidate(tx);
            if (previous && changed)
              this.managerChanged(
                tx,
                binding.sourceId,
                binding.viewer,
                previous,
              );
          }
          return { status: 204 };
        },
        (reply) => validateReply(routes[request.route], reply),
        this.receipts,
        true,
        ({ db }) => {
          const binding = currentConversationBinding(db);
          if (!binding) return errorReply('not_found');
          if ('placeId' in request) {
            const place = currentConversationPlace(
              db,
              binding,
              request.placeId,
              'opaque',
            );
            if (!place) return errorReply('not_found');
            if (place.kind !== 'channel' && place.kind !== 'private-channel')
              return errorReply('invalid_request');
          } else {
            const problem = this.people.profilePersonError(
              db,
              request.participantId,
            );
            if (problem) return errorReply(problem);
          }
          return undefined;
        },
      ) ?? errorReply('idempotency_key_reused');
    return { reply, head: this.db.readCommitted((db) => readLogHead(db).head) };
  }

  #read(db: ReadDatabase): Profile {
    const out: Profile = {
      manager: null,
      vips: [],
      team: [],
      importantChannels: [],
      topicsByRelationship: this.topics.profileTopics(db),
    };
    const binding = currentConversationBinding(db);
    if (!binding) return out;
    const manager = this.people.askProfile(
      db,
      binding.sourceId,
      binding.viewer,
    ).manager;
    for (const person of this.people
      .profilePeople(db)
      .sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const { id: participantId, name } = person;
      const value = { participantId, name, state: 'present' as const };
      if (person.kind !== 'person' || person.self) continue;
      const team = person.labels.find(({ label }) => label === 'team');
      if (team) out.team.push({ ...value, origin: team.origin });
      const vip = person.labels.find(({ label }) => label === 'vip');
      if (person.vipRemoved)
        out.vips.push({ ...value, origin: 'user', state: 'removed' });
      else if (vip) out.vips.push({ ...value, origin: vip.origin });
      const managerLabel = person.labels.find(
        ({ label }) => label === 'manager',
      );
      if (manager === participantId || (!out.manager && managerLabel))
        out.manager = {
          ...value,
          origin: person.managerChosen
            ? 'user'
            : (managerLabel?.origin ?? 'source'),
        };
    }
    for (const placeId of listImportantPlaceIds(db, binding.viewer)) {
      const place = currentConversationPlace(db, binding, placeId, 'opaque');
      if (
        place &&
        (place.kind === 'channel' || place.kind === 'private-channel')
      )
        out.importantChannels.push({
          placeId,
          sourceId: binding.sourceId,
          name: place.name ?? 'Slack channel',
          origin: 'user',
        });
    }
    return out;
  }
}
