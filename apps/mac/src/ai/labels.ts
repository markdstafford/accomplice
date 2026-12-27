import type {
  AiCheckKind,
  AiConfiguration,
  AiTask,
  RouteOutput,
} from '@accomplice/contract';

export type Connection = RouteOutput<'listAiConnections'>['items'][number];
export type Profile = RouteOutput<'createAiProfile'>;
export type Endpoint = RouteOutput<'listAiEndpoints'>['items'][number];
export type Credential = RouteOutput<'createAiCredential'>;
export type Step = AiConfiguration['checks'][number];
type Readiness = RouteOutput<'listAiReadiness'>['items'][number];

/** The rows of Routing. One row sets every step of the checks it names. */
export const checkRows: readonly { name: string; checks: AiCheckKind[] }[] = [
  { name: 'Grouping', checks: ['grouping'] },
  { name: 'Details', checks: ['details'] },
  { name: 'Summary', checks: ['summary'] },
  { name: 'Outcome', checks: ['outcome'] },
  { name: 'Topics', checks: ['topics'] },
  {
    name: 'Attention',
    checks: ['new-requests', 'answered-requests', 'attention'],
  },
];
/** Usage is counted by the names that calls have always been saved under. */
export const taskLabels: Record<AiTask, string> = {
  'grouping-judge': 'Grouping judge',
  'conversation-properties': 'Conversation properties',
  'conversation-summary': 'Conversation summary',
  'outcome-evidence': 'Outcome evidence',
  'topic-assignment': 'Topic assignment',
  attention: 'Attention',
  embedding: 'Embedding',
};
export const reasonLabels: Record<NonNullable<Readiness['reason']>, string> = {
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
export const stateLabels: Record<Readiness['status'], string> = {
  ready: 'Ready',
  'needs-setup': 'Needs setup',
  off: 'AI is off.',
  invalid: 'Invalid',
  'pending-download': 'Pending download',
};
export const subscriptionKind = 'Claude subscription';
/** An account tells two subscriptions apart. A name the owner chose does not. */
export const providerName = (connection: Connection | undefined) =>
  !connection
    ? undefined
    : connection.endpointId === null
      ? (connection.account ?? subscriptionKind)
      : connection.label;
export const connectionOf = (
  { target }: Pick<Profile['current'], 'target'>,
  connections: readonly Connection[],
) =>
  'connectionId' in target
    ? connections.find(({ id }) => id === target.connectionId)
    : undefined;
