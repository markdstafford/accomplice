import { createRoot } from 'react-dom/client';
import { nativeHttpFetch } from './connection/native-http.js';
import { App } from './index.js';
import './styles.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Accomplice root element is missing');
}

createRoot(root, {
  // The per-message boundary has already supplied a fallback. Do not let
  // React log the underlying exception: parser failures can contain content.
  onCaughtError: () => {},
}).render(<App fetch={nativeHttpFetch} />);

if (import.meta.env.ACCOMPLICE_MAC_DEV) {
  let openingOrOpen = false;
  const reset = () => {
    openingOrOpen = false;
  };

  window.addEventListener('keydown', (event) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !event.metaKey ||
      !event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.key.toLowerCase() !== 'd'
    ) {
      return;
    }

    event.preventDefault();
    if (event.repeat || openingOrOpen) return;
    openingOrOpen = true;
    void import('./dev/lab-host.js')
      .then(({ mountDesignLab }) => mountDesignLab(root, reset))
      .catch((error: unknown) => {
        reset();
        console.error('Could not open the design lab', error);
      });
  });
}
