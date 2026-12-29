import { sql } from 'drizzle-orm';
import {
  assertBrowsePlacements,
  browsePlacementCandidates,
  conversationVisibilityWitnesses,
  currentConversationBinding,
  proveBrowsePlacement,
  UnprovedBrowseProjection,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  browseInputKey,
  browseInputPage,
  browseInputRevision,
  readLogHead,
  type BrowseInputLookup,
  type ReadDatabase,
} from '@accomplice/store';
import { viewIds, viewMembers } from '@accomplice/views';
import { UnsafeProjection, type CheckBudget } from './live/providers.js';

type Counts = { total: number; unread: number };
type BuiltIn = (typeof viewIds)[number];
const builtIn = (key: string): key is BuiltIn =>
  viewIds.includes(key as BuiltIn);
const rowId = /^r-[A-Za-z0-9_-]{43}$/;

class Dependencies {
  readonly #forward = new Map<string, Set<string>>();
  readonly #reverse = new Map<string, Set<string>>();

  replace(address: string, keys: Set<string>) {
    const previous = this.#forward.get(address);
    if (previous)
      for (const key of previous) {
        const refs = this.#reverse.get(key)!;
        refs.delete(address);
        if (!refs.size) this.#reverse.delete(key);
      }
    if (!keys.size) {
      this.#forward.delete(address);
      return;
    }
    this.#forward.set(address, keys);
    for (const key of keys) {
      const refs = this.#reverse.get(key) ?? new Set();
      refs.add(address);
      this.#reverse.set(key, refs);
    }
  }

  clear() {
    this.#forward.clear();
    this.#reverse.clear();
  }

  affected(key: string) {
    return this.#reverse.get(key) ?? [];
  }
}

class Basis {
  readonly placement = new Dependencies();
  readonly visibility = new Dependencies();
  readonly pendingPlacement = new Set<string>();
  readonly pendingVisibility = new Set<string>();
  readonly pendingMembership = new Map<BuiltIn, Set<string>>();
  readonly contributions = new Map<BuiltIn, Map<string, boolean>>(
    viewIds.map((view) => [view, new Map()]),
  );
  readonly counts = new Map<BuiltIn, Counts>(
    viewIds.map((view) => [view, { total: 0, unread: 0 }]),
  );
  addressCursor = '';
  directoryCursor: [kind: string, id: string] = ['', ''];
  viewIndex = 0;
  journalPage: Generator | undefined;
  scannedPlacement = false;
  scannedDirectory = false;
  failedPlacement = false;
  failedDirectory = false;

  constructor(
    readonly database: string,
    readonly binding: string,
    public revision: bigint,
  ) {}

  membership(view: BuiltIn, itemId: string) {
    const pending = this.pendingMembership.get(view) ?? new Set();
    pending.add(itemId);
    this.pendingMembership.set(view, pending);
  }

  contribute(view: BuiltIn, itemId: string, unread: boolean | undefined) {
    const counts = this.counts.get(view)!;
    const members = this.contributions.get(view)!;
    const previous = members.get(itemId);
    if (previous !== undefined) {
      counts.total--;
      if (previous) counts.unread--;
    }
    if (unread === undefined) members.delete(itemId);
    else {
      members.set(itemId, unread);
      counts.total++;
      if (unread) counts.unread++;
    }
  }
}

type Work = 'placement' | 'directory';
export class BrowseProofPending extends Error {
  constructor(readonly work: Work) {
    super('Browse proof pending');
  }
}

/** One service-local proof. Staged state is never served while there is pending
 * work or a gap, and it contains only lookup keys and directory scalars. */
export class BrowseProofBasis {
  #basis: Basis | undefined;

  #sync(
    db: ReadDatabase,
    binding: ConversationBinding | undefined,
    check: CheckBudget,
  ): { basis?: Basis; current: boolean } {
    check();
    const revision = browseInputRevision(db);
    if (revision === undefined) {
      this.#basis = undefined;
      return { current: true };
    }
    const database = readLogHead(db).databaseId;
    const bindingKey =
      JSON.stringify(
        binding && [binding.sourceId, binding.viewer, binding.workspaceId],
      ) ?? '';
    let basis = this.#basis;
    if (
      !basis ||
      basis.database !== database ||
      basis.binding !== bindingKey ||
      (basis.failedPlacement && basis.revision !== revision)
    ) {
      basis = this.#basis = new Basis(database, bindingKey, revision);
    }
    if (basis.revision === revision) return { basis, current: true };
    if (basis.failedDirectory) this.#discardDirectory(basis);

    if (!basis.journalPage) {
      const changes = browseInputPage(db, basis.revision, revision);
      if (!changes || changes.some(({ kind }) => kind === 'global')) {
        basis = this.#basis = new Basis(database, bindingKey, revision);
        return { basis, current: true };
      }
      basis.journalPage = this.#apply(basis, changes, binding?.viewer);
    }
    for (let i = 0; i < 4; i++) {
      check();
      if (basis.journalPage.next().done) {
        basis.journalPage = undefined;
        break;
      }
    }
    return { basis, current: basis.revision === revision };
  }

  *#apply(
    basis: Basis,
    changes: NonNullable<ReturnType<typeof browseInputPage>>,
    viewer: string | undefined,
  ): Generator<void> {
    let work = 0;
    const seen = new Set<string>();
    for (const { kind, parts } of changes) {
      const key = browseInputKey(kind, ...parts);
      if (seen.has(key)) continue;
      seen.add(key);
      if (kind === 'membership') {
        const [view, itemKind, id] = parts as [string, string, string];
        if (builtIn(view)) {
          if (itemKind !== 'conversation' || !rowId.test(id)) {
            // A malformed member may have already been removed in the same
            // commit. Reprove the whole directory rather than cache a verdict.
            this.#discardDirectory(basis);
          } else basis.membership(view, id);
        }
      } else {
        for (const address of basis.placement.affected(key)) {
          basis.pendingPlacement.add(address);
          if (++work % 128 === 0) yield;
        }
        for (const address of basis.visibility.affected(key)) {
          basis.pendingVisibility.add(address);
          if (++work % 128 === 0) yield;
        }
        if (kind === 'row' && viewer !== undefined && parts[0] === viewer)
          basis.pendingPlacement.add(parts[1]!);
      }
    }
    basis.revision += BigInt(changes.length);
  }

  #discardDirectory(basis: Basis) {
    basis.scannedDirectory = false;
    basis.failedDirectory = false;
    basis.viewIndex = 0;
    basis.directoryCursor = ['', ''];
    basis.pendingVisibility.clear();
    basis.pendingMembership.clear();
    basis.visibility.clear();
    for (const view of viewIds) {
      basis.counts.set(view, { total: 0, unread: 0 });
      basis.contributions.get(view)!.clear();
    }
  }

  #place(
    db: ReadDatabase,
    basis: Basis,
    binding: ConversationBinding | undefined,
    check: CheckBudget,
    allowScan: boolean,
  ): boolean {
    if (basis.failedPlacement) throw new UnprovedBrowseProjection();
    if (!binding) return true;
    if (!basis.pendingPlacement.size && !basis.scannedPlacement) {
      if (!allowScan) return false;
      const page = browsePlacementCandidates(db, binding, basis.addressCursor);
      for (const { address, candidate } of page) {
        basis.addressCursor = address;
        if (candidate) basis.pendingPlacement.add(address);
      }
      if (!page.length) basis.scannedPlacement = true;
    }
    const max = allowScan ? 32 : 8;
    let checked = 0;
    for (const address of basis.pendingPlacement) {
      const keys = new Set<string>();
      const lookup: BrowseInputLookup = (kind, ...parts) => {
        if (kind !== 'row') keys.add(browseInputKey(kind, ...parts));
      };
      try {
        proveBrowsePlacement(db, binding, address, check, lookup);
      } catch (error) {
        if (error instanceof UnprovedBrowseProjection)
          basis.failedPlacement = true;
        throw error;
      }
      // Newly inserted/rewritten explanations have their own journal key;
      // no reverse edge is needed for empty/deleted candidates.
      basis.placement.replace(address, keys);
      basis.pendingPlacement.delete(address);
      if (++checked === max) break;
    }
    return basis.scannedPlacement && !basis.pendingPlacement.size;
  }

  #directory(
    db: ReadDatabase,
    basis: Basis,
    binding: ConversationBinding | undefined,
    check: CheckBudget,
    allowScan: boolean,
  ): boolean {
    if (basis.failedDirectory) throw new UnsafeProjection();
    let scanned = 0;
    for (const address of basis.pendingVisibility) {
      check();
      const id = 'r-' + address;
      for (const view of viewIds)
        if (basis.contributions.get(view)!.has(id)) basis.membership(view, id);
      basis.pendingVisibility.delete(address);
      // Work triggered by one widely used witness is handled in pages.
      if (++scanned === 32) break;
    }
    if (
      !basis.pendingMembership.size &&
      !basis.pendingVisibility.size &&
      !basis.scannedDirectory
    ) {
      if (!allowScan) return false;
      const view = viewIds[basis.viewIndex];
      if (!view) {
        basis.scannedDirectory = true;
        return true;
      }
      const [kind, id] = basis.directoryCursor;
      const page = db.all<{ kind: string; id: string }>(sql`
        SELECT item_kind AS kind, item_id AS id FROM view_membership
        WHERE view_id = ${view} AND (item_kind, item_id) > (${kind}, ${id})
        ORDER BY item_kind, item_id LIMIT 32
      `);
      if (page.length) {
        const last = page.at(-1)!;
        basis.directoryCursor = [last.kind, last.id];
      } else {
        basis.viewIndex++;
        basis.directoryCursor = ['', ''];
      }
      for (const ref of page) {
        if (ref.kind !== 'conversation' || !rowId.test(ref.id)) {
          basis.failedDirectory = true;
          throw new UnsafeProjection();
        }
        basis.membership(view, ref.id);
      }
    }

    const keys: [view: BuiltIn, id: string][] = [];
    const addresses = new Set<string>();
    select: for (const [view, pending] of basis.pendingMembership)
      for (const id of pending) {
        keys.push([view, id]);
        if (keys.length >= (allowScan ? 32 : 8)) break select;
      }
    if (!keys.length)
      return basis.scannedDirectory && !basis.pendingVisibility.size;
    check();
    const selected = db.all<{
      view: BuiltIn;
      id: string;
      unread: 0 | 1 | null;
    }>(sql`
      SELECT json_extract(input.value, '$[0]') AS view,
        json_extract(input.value, '$[1]') AS id, member.unread
      FROM json_each(${JSON.stringify(keys)}) AS input
      LEFT JOIN view_membership AS member
        ON member.view_id = json_extract(input.value, '$[0]')
        AND member.item_id = json_extract(input.value, '$[1]')
        AND member.item_kind = 'conversation'
    `);
    for (const { id, unread } of selected)
      if (unread !== null) addresses.add(id.slice(2));
    const witnesses =
      addresses.size && binding
        ? conversationVisibilityWitnesses(db, binding, [...addresses])
        : [];
    const byAddress = new Map(
      witnesses.map(({ address, witness }) => [address, witness]),
    );
    for (const { view, id, unread } of selected) {
      check();
      const address = id.slice(2);
      if (unread !== null) {
        const witness = byAddress.get(address);
        if (!witness || !binding) {
          basis.failedDirectory = true;
          throw new UnsafeProjection();
        }
        const [message, place] = JSON.parse(witness) as [string, string];
        basis.visibility.replace(
          address,
          new Set([
            browseInputKey('row', binding.viewer, address),
            browseInputKey('member', binding.viewer, address, message),
            browseInputKey('message', message),
            browseInputKey('grant', binding.sourceId, binding.viewer, place),
          ]),
        );
      }
      basis.contribute(view, id, unread === null ? undefined : !!unread);
      if (
        unread === null &&
        !viewIds.some((idView) => basis.contributions.get(idView)!.has(id))
      )
        basis.visibility.replace(address, new Set());
      const pending = basis.pendingMembership.get(view)!;
      pending.delete(id);
      if (!pending.size) basis.pendingMembership.delete(view);
    }
    return (
      basis.scannedDirectory &&
      !basis.pendingMembership.size &&
      !basis.pendingVisibility.size
    );
  }

  step(db: ReadDatabase, work: Work, check: CheckBudget, allowScan = true) {
    const binding = currentConversationBinding(db);
    const { basis, current } = this.#sync(db, binding, check);
    if (!basis) {
      // Incompatible stores never supply a reusable count or proof.
      if (binding) assertBrowsePlacements(db, binding, check);
      return true;
    }
    return (
      current &&
      this.#place(db, basis, binding, check, allowScan) &&
      (work === 'placement' ||
        this.#directory(db, basis, binding, check, allowScan))
    );
  }

  require(db: ReadDatabase, work: Work, check: CheckBudget, defer: boolean) {
    while (!this.step(db, work, check, !defer)) {
      if (defer) throw new BrowseProofPending(work);
    }
  }

  /** Only use immediately after a successful, same-scope directory proof. */
  count(
    db: ReadDatabase,
    view: BuiltIn,
    check: CheckBudget,
    visible: (id: string) => boolean,
  ): Counts {
    const cached = this.#basis?.counts.get(view);
    if (cached) return { ...cached };
    const refs = viewMembers(db, view);
    let unread = 0;
    for (const ref of refs) {
      check();
      if (!visible(ref.itemId) || ref.itemKind !== 'conversation')
        throw new UnsafeProjection();
      if (ref.unread) unread++;
    }
    return { total: refs.length, unread };
  }

  /** Only use immediately after a successful, same-scope directory proof. */
  groupMembership(view: string): ((id: string) => boolean) | undefined {
    if (!this.#basis || !builtIn(view)) return;
    const members = this.#basis.contributions.get(view)!;
    return (id) => members.has(id);
  }
}
