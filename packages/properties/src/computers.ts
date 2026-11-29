import type { JobContext, Jobs } from '@accomplice/jobs';
import {
  assertSynchronousCallback,
  assertSynchronousResult,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';
import {
  itemIdSchema,
  propertyJobType,
  propertyKey,
  referenceTargets,
  validateValue,
  type ItemRef,
  type PropertyDefinition,
  type PublishedValue,
  type ValueState,
} from './definitions.js';
import {
  captureExternal,
  direct,
  isAccessible,
  modelDetails,
  propertyClock,
  PropertyAccessError,
  ReadSet,
  ruleDetails,
  versionMatches,
  type ModelDetails,
  type OriginDetails,
  type RuleDetails,
  type Support,
} from './evidence.js';
import type { Address } from './storage.js';
import type { ReadMaterial } from './search.js';
import type { PropertyTuning } from './tuning.js';

export interface ComputeReadContext {
  readMaterial: ReadMaterial;
  readProperty(itemRef: ItemRef, name: string): ValueState;
  call: JobContext['call'];
}
export interface ComputerRegistration {
  itemKind: string;
  name: string;
  compute(
    itemRef: ItemRef,
    signal: AbortSignal,
    context: ComputeReadContext,
  ):
    | (PublishedValue & { provenance: RuleDetails | ModelDetails })
    | Promise<PublishedValue & { provenance: RuleDetails | ModelDetails }>;
  priority?: number;
  priorityClass?: 'user-visible' | 'live';
}
interface Host {
  visibilityRef(item: ItemRef): string;
  readInput(
    db: ReadDatabase,
    item: ItemRef,
    name: string,
    inputs: ReadSet,
  ): ValueState;
  lastSequence(db: ReadDatabase, addr: Address): number | null;
  publish(
    tx: DatabaseTransaction,
    addr: Address,
    value: PublishedValue,
    details: OriginDetails,
    support: Support[],
    seq: number,
    stale: boolean,
  ): void;
}
const payload = z.strictObject({ itemId: itemIdSchema });

export class Computers {
  readonly #bindings = new Map<string, { priority: number }>();
  constructor(
    private readonly jobs: Jobs,
    private readonly host: Host,
    private readonly tuning: PropertyTuning,
  ) {}

  register(def: PropertyDefinition, registration: ComputerRegistration): void {
    const type = propertyJobType(def.itemKind, def.name);
    const {
      compute,
      priorityClass = 'user-visible',
      priority = this.jobs.tuning.minBasePriority,
    } = registration;
    if (
      !['model', 'rule'].includes(def.origin) ||
      typeof compute !== 'function' ||
      !Number.isSafeInteger(priority) ||
      priority < this.jobs.tuning.minBasePriority ||
      priority > this.jobs.tuning.maxBasePriority ||
      (priorityClass !== 'user-visible' &&
        !(def.origin === 'rule' && priorityClass === 'live')) ||
      this.#bindings.has(type)
    )
      throw new TypeError('Invalid or duplicate property computer');

    this.jobs.defineJobType({
      type,
      payload,
      priorityClass,
      keyFor: ({ itemId }) =>
        propertyKey({ itemKind: def.itemKind, itemId }, def.name),
      debounceMs: def.origin === 'model' ? this.tuning.modelDebounceMs : 0,
      maxWaitMs: def.origin === 'model' ? this.tuning.modelMaxWaitMs : 0,
      onLeaseExpired: 'reclaim',
      retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 1_000 },
      handler: (job, { itemId }) => {
        const item = Object.freeze({ itemKind: def.itemKind, itemId });
        return this.#run(
          job,
          { item, def, key: propertyKey(item, def.name) },
          compute,
        );
      },
    });
    this.#bindings.set(type, { priority });
  }

  enqueue(
    tx: DatabaseTransaction,
    addr: Address,
    priority?: number,
    required = false,
  ): number | undefined {
    const type = propertyJobType(addr.def.itemKind, addr.def.name);
    const binding = this.#bindings.get(type);
    if (!binding) {
      if (required) throw new TypeError('No computer for property');
      return;
    }
    if (
      priority !== undefined &&
      (!Number.isSafeInteger(priority) ||
        priority < this.jobs.tuning.minBasePriority ||
        priority > this.jobs.tuning.maxBasePriority)
    )
      throw new TypeError('Invalid property job priority');
    return this.jobs.enqueue(tx, {
      type,
      key: addr.key,
      payload: { itemId: addr.item.itemId },
      priority: Math.max(binding.priority, priority ?? binding.priority),
    });
  }

  async #run(
    job: JobContext,
    addr: Address,
    compute: ComputerRegistration['compute'],
  ): Promise<void> {
    try {
      await this.#computeAndPublish(job, addr, compute);
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
      job.commitIfCurrent(
        {
          accessIntact: () => false,
          notSuperseded: () => true,
          inputsUnchanged: () => true,
        },
        () => {},
      );
    }
  }

  async #computeAndPublish(
    job: JobContext,
    addr: Address,
    compute: ComputerRegistration['compute'],
  ): Promise<void> {
    const inputs = new ReadSet();
    const ownerRef = this.host.visibilityRef(addr.item);
    const targetEpoch = job.read((db) => {
      inputs.require(db, ownerRef);
      return propertyClock(db, addr.key).accessEpoch;
    });
    let live = true;
    const assertLive = () => {
      if (!live || job.signal.aborted)
        throw new Error('Property read context is closed');
    };
    let failure: { error: unknown } | undefined;
    const observed = <T>(fn: () => T): T => {
      assertLive();
      try {
        return fn();
      } catch (error) {
        failure ??= { error };
        throw error;
      }
    };
    const context: ComputeReadContext = Object.freeze<ComputeReadContext>({
      readMaterial: (ref, read) =>
        observed(() => {
          assertSynchronousCallback(read);
          return job.read((db) => {
            inputs.add(direct(captureExternal(db, ref)));
            const result = read(db);
            assertSynchronousResult(result);
            return result;
          });
        }),
      readProperty: (item, name) =>
        observed(() =>
          job.read((db) => this.host.readInput(db, item, name, inputs)),
        ),
      call: (destination, fn) => {
        assertLive();
        return job.call(destination, fn);
      },
    });
    let output;
    try {
      output = await compute(addr.item, job.signal, context);
    } finally {
      live = false;
    }
    if (failure) throw failure.error;
    if (!output || typeof output !== 'object')
      throw new TypeError('Invalid property computation');
    const { provenance, ...payload } = output;
    const value = validateValue(addr.def, payload);
    const details = (
      addr.def.origin === 'rule' ? ruleDetails : modelDetails
    ).safeParse(provenance);
    if (!details.success) throw new TypeError('Invalid property provenance');
    // Literal references that weren't read during generation still need current visibility evidence.
    job.read((db) => {
      for (const target of referenceTargets(addr.def, value))
        inputs.require(db, this.host.visibilityRef(target));
    });

    const support = inputs.snapshot();
    const seq = job.job.lastTriggerSeq;
    job.commitIfCurrent(
      {
        accessIntact: (db) =>
          propertyClock(db, addr.key).accessEpoch === targetEpoch &&
          support.every((edge) => isAccessible(db, edge)),
        notSuperseded: (db) => seq >= (this.host.lastSequence(db, addr) ?? 0),
        inputsUnchanged: (db) =>
          support.every(
            (edge) => edge.role !== 'direct' || versionMatches(db, edge),
          ),
      },
      (tx, { stale }) =>
        this.host.publish(tx, addr, value, details.data, support, seq, stale),
    );
  }
}
