export const packageName = '@accomplice/properties';

export {
  Properties,
  materialSnapshotAccessible,
  readStoredProperty,
  readStoredProperties,
  readLastKnownMaterials,
  readStoredViewProperty,
  readSparseViewProperties,
} from './properties.js';
export type {
  PropertyValue,
  Provenance,
  ValueChangedHandler,
} from './properties.js';
export {
  propertyKey,
  propertyJobType,
  normalizePropertyDefinition,
  valueSchema,
  operationsFor,
  usableFor,
  groupMemberships,
  groupMembershipSteps,
} from './definitions.js';
export type {
  ItemRef,
  PropertyDefinition,
  PropertyDefinitionInput,
  PropertyPayload,
  PublishedValue,
  ValueState,
  Operation,
  Operations,
  GroupMembership,
} from './definitions.js';
export {
  PropertyAccessError,
  attentionCoverage,
  attentionMessagesRead,
  modelRecipeFingerprint,
  recipeUnchanged,
  materialEvidenceCurrent,
  materialSourceHeld,
  captureExternal as readMaterialEvidence,
} from './evidence.js';
export type {
  MaterialEvidence,
  Support,
  SourceDetails,
  RuleDetails,
  ModelDetails,
  ModelRecipeRoute,
  ConversationModelDetails,
  ConversationCoverage,
  OutcomeModelDetails,
  AsksModelDetails,
  AttentionCoverage,
  UserDetails,
} from './evidence.js';
export type { ComputerRegistration, ComputeReadContext } from './computers.js';
export type { ReferenceNameProvider } from './search.js';
export { propertyTuningDefaults } from './tuning.js';
export type { PropertyTuning } from './tuning.js';

export { readPersonalUserText } from './user-text.js';
