export const packageName = '@accomplice/store';

export {
  ApplicationDatabase,
  openCommittedReader,
  assertSynchronousCallback,
  assertSynchronousResult,
} from './database.js';
export type {
  DatabaseTransaction,
  CommittedReader,
  ReadDatabase,
  Synchronous,
  WriteDatabase,
} from './database.js';
export type { ChangeEntry, ChangeRow } from './change-log.js';
export {
  ConfigurationStore,
  NamespaceRegistry,
  secretRef,
} from './configuration.js';
export type { ConfigRecord, ConfigResult, SecretRef } from './configuration.js';
export {
  KEYCHAIN_SERVICE,
  LOCAL_ACCESS_ITEM,
  KeychainSecretStore,
  MemorySecretStore,
} from './secrets.js';
export type { SecretStore } from './secrets.js';

export {
  executeAction,
  pruneActionReceipts,
  defaultReceiptRetentionMs,
  type ActionIdentity,
  type ReceiptScopes,
} from './actions.js';
export { scratchItems } from './schema/actions.js';
export {
  readLogHead,
  readLogRange,
  logRequiresResnapshot,
} from './change-log.js';

export {
  SecretMetadata,
  type SecretPreparation,
  type SecretLocation,
  type SecretGarbage,
} from './secret-metadata.js';
