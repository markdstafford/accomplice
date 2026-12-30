export const packageName = '@accomplice/store';

export {
  ApplicationDatabase,
  WriterGateContention,
  openCommittedReader,
  assertSynchronousCallback,
  assertSynchronousResult,
} from './database.js';
export {
  authorizeInstalledRelease,
  compareReleaseVersions,
  inspectInstalledRelease,
  oldestReleaseSchema,
  priorReleaseSchema,
  rejectInstalledFloor,
  StorageReleaseError,
} from './storage-release.js';

export { installedVectorExtensionPath } from './vector-extension.js';
export { readViewReadFence } from './view-read-fence.js';
export { decodeReadJson } from './view-read-json.js';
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
  readConfiguration,
  NamespaceRegistry,
  secretRef,
} from './configuration.js';
export type { ConfigRecord, ConfigResult, SecretRef } from './configuration.js';
export {
  KEYCHAIN_SERVICE,
  slackSecretPrefix,
  isPrivateSecretRef,
  LOCAL_ACCESS_ITEM,
  KeychainSecretStore,
  MemorySecretStore,
} from './secrets.js';
export type { SecretStore } from './secrets.js';

export {
  executeAction,
  lookupAction,
  type StoredAction,
  pruneActionReceipts,
  defaultReceiptRetentionMs,
  type ActionIdentity,
  type ReceiptScopes,
} from './actions.js';
export { scratchItems } from './schema/actions.js';
export {
  readLogHead,
  readLogEntry,
  readLogPage,
  readLogRange,
  logRequiresResnapshot,
} from './change-log.js';

export {
  SecretMetadata,
  type SecretPreparation,
  type SecretLocation,
  type SecretGarbage,
} from './secret-metadata.js';
export {
  previewContentChange,
  previewWordingChange,
  previewItemPurge,
  trackPreviewContentChanges,
} from './preview-content-changes.js';

export { previewEmojiChange } from './preview-emoji-changes.js';

export {
  browseInputRevision,
  browseInputPage,
  browseInputKey,
  type BrowseInputKind,
  type BrowseInputLookup,
} from './browse-inputs.js';
