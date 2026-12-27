import {
  activeBinding,
  type Connection,
  type SelectedModel,
} from '@accomplice/ai';
import type { ReadDatabase } from '@accomplice/store';

/** Everything an adapter may know about one call. */
export type SendTarget = Pick<SelectedModel, 'revision' | 'nativeSchema'> & {
  connection: Pick<Connection, 'id' | 'kind' | 'generation'> & {
    binding: number;
    /** The private sign-in and account of a signed-in connection. */
    login?: string;
    identity?: string;
  };
  endpoint?: SelectedModel['endpoint'];
  credential?: { id: string; version: number; secretRef: string };
};
export function sendTarget(
  db: ReadDatabase,
  { revision, connection, endpoint, credential, nativeSchema }: SelectedModel,
): SendTarget {
  const evidence = activeBinding(db, connection)!.evidence;
  return {
    revision,
    nativeSchema,
    connection: {
      id: connection.id,
      kind: connection.kind,
      binding: connection.activeBinding!,
      generation: connection.generation,
      ...('login' in evidence && {
        login: evidence.login,
        identity: evidence.identity,
      }),
    },
    ...(endpoint && { endpoint }),
    ...(credential && {
      credential: {
        id: credential.id,
        secretRef: credential.secretRef,
        version: credential.version,
      },
    }),
  };
}
