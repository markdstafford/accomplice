import {
  routes,
  validateReply,
  type ContractReply,
  type Profile,
} from '@accomplice/contract';
import {
  currentConversationBinding,
  currentConversationPlace,
  currentConversationPlaces,
} from '@accomplice/conversations';
import {
  listImportantPlaceIds,
  type AttentionJudgments,
} from '@accomplice/attention';
import type { Participants } from '@accomplice/participants';
import { slackAccessAt, slackLiveState } from '@accomplice/sources';
import type { Topics } from '@accomplice/topics';
import {
  executeAction,
  type ActionIdentity,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
  type ReceiptScopes,
} from '@accomplice/store';
import { errorReply } from './actions.js';
import { eq } from 'drizzle-orm';
import type { CoveredOffer } from './database-protocol.js';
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
type ProfileAction = Extract<ProfileRequest, { action: ActionIdentity }>;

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

  seal(
    db: ReadDatabase,
    request: ProfileRequest,
    outcome?: ContractReply,
  ): {
    reply: ContractReply;
    gate?: CoveredOffer['gate'];
  } {
    switch (request.route) {
      case 'getAccountParticipant': {
        const binding = currentConversationBinding(db);
        if (binding) {
          const { sourceId, viewer } = binding;
          const gate = db
            .select({
              held: slackLiveState.held,
              opening: slackLiveState.opening,
              confirmed: slackLiveState.confirmed,
              confirmedMono: slackLiveState.confirmedMono,
            })
            .from(slackLiveState)
            .where(eq(slackLiveState.sourceId, sourceId))
            .get();
          if (
            slackAccessAt(
              gate,
              Date.now(),
              Number(process.hrtime.bigint() / 1_000_000n),
            )
          ) {
            const body = this.people.identityForAccount(
              db,
              sourceId,
              viewer,
              request.accountId,
            );
            if (body)
              return { reply: { status: 200, body }, ...(gate && { gate }) };
          }
        }
        return { reply: errorReply('not_found') };
      }
      case 'listParticipants': {
        const { participants, next } = currentConversationBinding(db)
          ? this.people.listProfilePeople(
              db,
              request.after,
              request.limit,
              request.search,
            )
          : { participants: [], next: null };
        return {
          reply: { status: 200, body: { participants, nextCursor: next } },
        };
      }
      case 'getProfile':
        return { reply: { status: 200, body: this.#read(db) } };
      case 'getProfileSuggestions': {
        const started = performance.now();
        try {
          const body = suggestProfile(db, this.people);
          this.observeSuggestions('read', performance.now() - started);
          return { reply: { status: 200, body } };
        } catch (error) {
          this.observeSuggestions('failed', performance.now() - started);
          throw error;
        }
      }
      default:
        if (!outcome) throw new Error('Missing profile action outcome');
        return {
          reply:
            outcome.status === 204
              ? (this.#authorize(db, request) ?? outcome)
              : outcome,
        };
    }
  }

  perform(request: ProfileAction): ContractReply {
    return (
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
        ({ db }) => this.#authorize(db, request),
      ) ?? errorReply('idempotency_key_reused')
    );
  }

  #authorize(db: ReadDatabase, request: ProfileAction) {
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
      const problem = this.people.profilePersonError(db, request.participantId);
      if (problem) return errorReply(problem);
    }
    return undefined;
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
    const ids = listImportantPlaceIds(db, binding.viewer);
    const places = new Map<
      string,
      ReturnType<typeof currentConversationPlaces>[number]
    >();
    for (let i = 0; i < ids.length; i += 512)
      for (const place of currentConversationPlaces(
        db,
        binding,
        ids.slice(i, i + 512),
      ))
        places.set(place.id, place);
    for (const placeId of ids) {
      const place = places.get(placeId);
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
