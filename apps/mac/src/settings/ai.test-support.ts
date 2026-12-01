export const endpoint = {
  id: 'anthropic-default',
  name: 'Anthropic',
  protocol: 'anthropic-messages',
  baseAddress: 'https://api.anthropic.com',
  credentialId: null,
  allowInsecureLoopback: false,
  version: 1,
  check: { status: 'missing', reason: 'missing-credential', checkedAt: null },
};
export const language = {
  id: 'fast',
  kind: 'language',
  current: {
    id: 'fast:1',
    profileId: 'fast',
    revisionNumber: 1,
    name: 'Fast',
    createdAtMs: 0,
    model: 'claude-haiku-4-5-20251001',
    settings: {},
    target: {
      kind: 'remote',
      endpointId: endpoint.id,
      protocol: endpoint.protocol,
      baseAddress: endpoint.baseAddress,
      credentialId: null,
      allowInsecureLoopback: false,
    },
  },
  check: {
    status: 'needs-setup',
    reason: 'missing-credential',
    checkedAt: null,
    modelVerified: false,
  },
};
export const embedding = {
  id: 'local',
  kind: 'embedding',
  current: {
    id: 'local:1',
    profileId: 'local',
    revisionNumber: 1,
    name: 'Local',
    createdAtMs: 0,
    model: 'Qwen',
    target: {
      kind: 'local',
      runtime: 'node-llama-cpp',
      fileName: 'model.gguf',
      checksum: 'owner-pending-checksum',
    },
    settings: {
      dimension: 1024,
      unitRecipeId: 'unit:v1',
      topicRecipeId: 'topic:v1',
    },
  },
  check: {
    status: 'invalid',
    reason: 'runtime-unavailable',
    checkedAt: null,
    modelVerified: false,
  },
};
export const anotherSpace = {
  ...embedding,
  id: 'alternate',
  current: {
    ...embedding.current,
    id: 'alternate:1',
    profileId: 'alternate',
    name: 'Alternate',
    settings: { ...embedding.current.settings, dimension: 512 },
  },
};
