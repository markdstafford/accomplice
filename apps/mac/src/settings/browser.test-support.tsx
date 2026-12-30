import { createRoot } from 'react-dom/client';
import { App } from '../app.js';
import { createSettingsFixture } from './fixture.test-support.js';
import '../styles.css';

const query = new URLSearchParams(location.search);
const controls = window as typeof window & {
  finishSave?: (success: boolean) => void;
};
const {
  ai,
  native,
  fetch,
  openNativeSettings,
  openNativeShortcuts,
  fixtureReads,
  topicReads,
  updateFixture,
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
  finishSignIn: ai.finishSignIn,
  stopProvider: ai.stop,
  openNativeSettings,
  openNativeShortcuts,
  fixtureReads,
  topicReads,
  updateFixture,
  viewFixture,
});

/** `show=AI,Subscriptions` opens Settings there, for looking at one screen. */
async function show([first, ...rest]: string[]) {
  if (!first) return;
  const button = [...document.querySelectorAll('button')].find(
    // A setup step starts with its progress mark.
    ({ textContent, disabled }) =>
      !disabled && [textContent, textContent.slice(1)].includes(first),
  );
  button?.click();
  await new Promise((next) => setTimeout(next, 100));
  await show(button ? rest : [first, ...rest]);
}
async function showSettings(steps: string[]) {
  while (!document.querySelector('[aria-label="Settings sections"]')) {
    openNativeSettings();
    await new Promise((next) => setTimeout(next, 100));
  }
  await show(steps);
}
const steps = query.get('show')?.split(',');
if (steps) void (query.has('firstRun') ? show(steps) : showSettings(steps));

createRoot(document.getElementById('root')!).render(
  <App native={native} fetch={fetch} />,
);
