import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { App } from './index.js';

test('renders the placeholder heading', () => {
  expect(renderToStaticMarkup(<App />)).toBe('<h1>Accomplice</h1>');
});
