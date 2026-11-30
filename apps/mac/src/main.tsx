import { createRoot } from 'react-dom/client';
import { nativeHttpFetch } from './connection/native-http.js';
import { App } from './index.js';
import './styles.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Accomplice root element is missing');
}

createRoot(root).render(<App fetch={nativeHttpFetch} />);
