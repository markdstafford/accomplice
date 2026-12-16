import { createRoot } from 'react-dom/client';
import { App } from '../app.js';
import { createSettingsFixture } from './fixture.test-support.js';
import '../styles.css';

const query = new URLSearchParams(location.search);
const controls = window as typeof window & {
  finishSave?: (success: boolean) => void;
};
const {
  native,
  fetch,
  openNativeSettings,
  openNativeShortcuts,
  fixtureReads,
  topicReads,
  viewFixture,
} = createSettingsFixture(
  query,
  query.has('holdSaves')
    ? () =>
        new Promise<boolean>((finish) => {
          controls.finishSave = (success) => {
            delete controls.finishSave;
            finish(success);
          };
        })
    : undefined,
);
Object.assign(window, {
  openNativeSettings,
  openNativeShortcuts,
  fixtureReads,
  topicReads,
  viewFixture,
});

createRoot(document.getElementById('root')!).render(
  <App native={native} fetch={fetch} />,
);
