import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OverlayScope, PreviewMessage, PreviewPane } from '@accomplice/ui';
import { ReadOnlyMarkdown } from './read-only-markdown.js';
import '../styles.css';

const query = new URLSearchParams(location.search);
document.documentElement.dataset.uiTheme = query.get('theme') ?? 'light';
document.documentElement.dataset.uiDensity = query.get('density') ?? 'compact';
const destination = 'https://example.test/handbook';
const long = 'unbroken'.repeat(24);
const messages = [
  '# Release notes\n\nIntro 🎉 and :parrot:\n\n1. First step\n2. Second step\n\n- [x] Completed check\n  - [ ] Independent check\n\n> Quoted first  \n> Quoted second with `verbatim`.\n\n~~~txt\n  indented code\n    deeper code\n' +
    long +
    '\n' +
    Array.from({ length: 24 }, (_, n) => 'code line ' + n).join('\n') +
    '\n~~~',
  `Table follows.\n\n| Build | Finding |\n| --- | --- |\n| Batch | ${long} |\n${Array.from({ length: 18 }, (_, n) => `| Check ${n} | Ready |\n`).join('')}\n[Read the \`handbook\`](${destination} "Not the destination")\n\n![Alt: rehearsal sketch](https://example.test/diagram)\n\nLast authored line.`,
];

function Fixture() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [dispatches, setDispatches] = useState(0);
  return (
    <OverlayScope target={target}>
      <div ref={setTarget}>
        <h1>Markdown preview fixture</h1>
        <PreviewPane aria-label="Preview">
          <h2>Rehearsal conversation</h2>
          {messages.map((markdown, index) => (
            <PreviewMessage
              key={index}
              at={index}
              author={index ? 'Rory' : 'Avery'}
            >
              <ReadOnlyMarkdown
                source={{ kind: 'reader-projection', markdown }}
                openExternal={(url) => {
                  if (url === destination) setDispatches((value) => value + 1);
                }}
              />
            </PreviewMessage>
          ))}
        </PreviewPane>
        <output aria-label="Opener calls">{dispatches}</output>
      </div>
    </OverlayScope>
  );
}

createRoot(document.querySelector('#root')!).render(<Fixture />);
