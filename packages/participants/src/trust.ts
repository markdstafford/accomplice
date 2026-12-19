export type ParticipantKind = 'person' | 'bot' | 'agent' | 'unknown';
export type IdentityKind =
  | 'source-account-link'
  | 'actor-key'
  | 'email-verified'
  | 'email-exclusive'
  | 'different-actor'
  | 'relay'
  | 'agent-kind';

export interface Authority {
  sourceId: string;
  kinds: readonly IdentityKind[];
  subjects: readonly ParticipantKind[];
}
export class Trust {
  readonly #authorities: ReadonlyMap<string, Authority>;
  constructor(authorities: readonly Authority[] = []) {
    this.#authorities = new Map(
      authorities.map((authority) => [authority.sourceId, authority]),
    );
  }
  get active() {
    return this.#authorities.size !== 0;
  }
  get sourceIds() {
    return [...this.#authorities.keys()];
  }
  admits(source: string, kind: IdentityKind, subject: ParticipantKind) {
    const rule = this.#authorities.get(source);
    return (
      subject !== 'unknown' &&
      !!rule &&
      rule.kinds.includes(kind) &&
      rule.subjects.includes(subject)
    );
  }
}
