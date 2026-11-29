export const packageName = '@accomplice/store';

export {
  ApplicationDatabase,
  assertSynchronousCallback,
  assertSynchronousResult,
} from './database.js';
export type {
  DatabaseTransaction,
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
