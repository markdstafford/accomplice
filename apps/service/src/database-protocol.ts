import type { JobEvent } from '@accomplice/jobs';
import type { JobFixture } from './job-fixture.js';
import type { ConfigRecord, ConfigResult } from '@accomplice/store';
import type { Composition } from './namespaces.js';

export interface DatabaseFacade {
  probe(): Promise<boolean>;
  list(namespace: string): Promise<ConfigResult<ConfigRecord[]>>;
  put(
    namespace: string,
    key: string,
    value: ConfigRecord['value'],
    updatedAtMs: number,
  ): Promise<ConfigResult<ConfigRecord>>;
}

export interface DatabaseStartup {
  filename: string;
  composition: Composition;
  jobFixture?: JobFixture;
}

export type Operation =
  | { op: 'probe' }
  | { op: 'list'; namespace: string }
  | {
      op: 'put';
      namespace: string;
      key: string;
      value: ConfigRecord['value'];
      updatedAtMs: number;
    };

export type Request = { id: number; operation: Operation } | { close: true };

export type Response =
  | { type: 'ready' }
  | { type: 'job_event'; event: JobEvent }
  | {
      type: 'startup_failed';
      stage: 'registry' | 'database' | 'migration' | 'recovery';
    }
  | { type: 'storage_unavailable'; id: number }
  | {
      type: 'result';
      id: number;
      value: boolean | ConfigResult<ConfigRecord[] | ConfigRecord>;
    };
