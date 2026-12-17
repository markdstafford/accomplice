import process from 'node:process';
import { serveClaudeWorker } from '../dist/claude-inspect.js';

const [, , mode, json] = process.argv;
const observation = JSON.parse(json);
const bare = { kind: 'identity-or-billing', handedOff: true };
const initDiagnostic = {
  reasonCode: 'invalid-init',
  stage: 'init',
  handoffObserved: true,
  observedStreamStarts: 0,
  initCheckCodes: ['model'],
};
const prepare = async () => ({
  observation,
  model: observation.models[0],
  close() {},
  async submit() {
    if (mode === 'lost') {
      process.disconnect();
      return new Promise(() => {});
    }
    if (mode === 'quota') return { kind: 'quota', handedOff: true };
    if (mode === 'init-absent') return bare;
    if (mode === 'init-throw-access')
      return {
        ...bare,
        get diagnostic() {
          throw new Error('invented-ipc-access-secret');
        },
      };
    if (mode.startsWith('init-'))
      return {
        ...bare,
        arbitraryProviderField: 'invented-ipc-extra-secret',
        diagnostic: {
          ...initDiagnostic,
          get initCheckCodes() {
            if (mode === 'init-throw-projection')
              throw new Error('invented-ipc-projection-secret');
            return mode === 'init-malformed'
              ? ['invented-ipc-code-secret']
              : initDiagnostic.initCheckCodes;
          },
        },
      };
    return {
      ...bare,
      arbitraryProviderField: 'invented-ipc-secret',
      diagnostic: {
        reasonCode: 'assistant-error',
        stage: 'assistant',
        handoffObserved: true,
        observedStreamStarts: 1,
      },
    };
  },
});

if (mode === 'forged-init') {
  // Bypass worker projection to exercise the common parent boundary.
  process.on('message', ({ action }) => {
    if (action === 'prepare')
      process.send({ observation, model: observation.models[0] });
    if (action === 'submit')
      process.send({
        ...bare,
        diagnostic: { ...initDiagnostic, initCheckCodes: undefined },
      });
  });
} else serveClaudeWorker(prepare);
