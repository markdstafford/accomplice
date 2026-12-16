import process from 'node:process';
import { serveClaudeWorker } from '../dist/claude-inspect.js';

const [, , mode, json] = process.argv;
const observation = JSON.parse(json);
serveClaudeWorker(async () => ({
  observation,
  model: observation.models[0],
  close() {},
  async submit() {
    if (mode === 'lost') {
      process.disconnect();
      return new Promise(() => {});
    }
    if (mode === 'quota') return { kind: 'quota', handedOff: true };
    return {
      kind: 'identity-or-billing',
      handedOff: true,
      arbitraryProviderField: 'invented-ipc-secret',
      diagnostic: {
        reasonCode: 'assistant-error',
        stage: 'assistant',
        handoffObserved: true,
        observedStreamStarts: 1,
        arbitraryProviderField: 'invented-ipc-secret',
      },
    };
  },
}));
