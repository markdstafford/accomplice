import type { AiTask, RouteOutput } from '@accomplice/contract';
type Route = RouteOutput<'updateAiRoute'>;
export const taskLabels: Record<AiTask, string> = {
  'grouping-judge': 'Grouping judge',
  'conversation-properties': 'Conversation properties',
  'conversation-summary': 'Conversation summary',
  'outcome-evidence': 'Outcome evidence',
  'topic-assignment': 'Topic assignment',
  attention: 'Attention',
  embedding: 'Embedding',
};
export const reasonLabels: Record<NonNullable<Route['reason']>, string> = {
  'missing-credential': 'Add or select a provider key.',
  'credential-unavailable':
    'Could not check the key in Keychain. Unlock Keychain and try again.',
  'choose-model': 'Choose a model.',
  unchecked: 'Test the endpoint to validate this route.',
  unauthorized: 'The provider rejected the credential.',
  unreachable: 'Could not reach the provider. Check the address and try again.',
  'model-unavailable': 'The provider did not list this model.',
  'operation-unsupported': 'This target does not support the operation.',
  'invalid-settings': 'The model does not support these settings.',
  'runtime-unavailable':
    'The local embedding runtime is not available in this build.',
  'model-file-missing': 'The local model needs to be downloaded.',
};
export const stateLabels: Record<Route['status'], string> = {
  ready: 'Ready',
  'needs-setup': 'Needs setup',
  invalid: 'Invalid',
  'pending-download': 'Pending download',
};
export const labelModel = (model: string) =>
  model === 'owner-pending-fast-model' ||
  model === 'owner-pending-stronger-model'
    ? 'Choose a model'
    : model;
