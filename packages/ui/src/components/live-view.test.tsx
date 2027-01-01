import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { UndoMarker } from './buttons.tsx';
import { FeedbackSlot, FeedbackSurface, fittingChips } from './live-view.tsx';
import { TriageCompletion, TriagePanel } from './triage.tsx';
import { OverlayScope } from './overlays.tsx';

test('triage renders nine full circles with independent status text and two overflow counts', () => {
  const html = renderToStaticMarkup(
    <OverlayScope target={null}>
      <TriagePanel
        entries={Array.from({ length: 15 }, (_, i) => ({
          key: String(i),
          ...(i === 7 ? { outcome: 'done' as const, title: 'Synthetic' } : {}),
        }))}
        cursor={7}
        playback={{ style: 'calm' }}
        actions={null}
      >
        <h2>Synthetic</h2>
      </TriagePanel>
    </OverlayScope>,
  );
  expect(html.match(/class="ac-ui-triage-circle"/g)).toHaveLength(9);
  expect(html).toContain('Item 8 of 15: Done');
  expect(html).toContain('class="ac-ui-triage-progress" role="status">8 of 15');
  expect(html).not.toContain('ac-ui-preview-heading');
  expect(html).toContain('aria-current="step"');
  expect(html).toContain('aria-label="3 earlier">+3');
  expect(html).toContain('aria-label="3 later">+3');
});

test('completion offers one Back action in both tally states', () => {
  for (const undecided of [0, 2]) {
    const html = renderToStaticMarkup(
      <TriageCompletion
        name="Catch up"
        done={2}
        muted={1}
        undecided={undecided}
        back={() => {}}
      />,
    );
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('Back to Catch up');
    expect(html).toContain(
      undecided ? '2 left undecided' : 'Catch up is clear',
    );
    expect(html.includes('ac-ui-triage-clear')).toBe(undecided === 0);
  }
});

test('a result affecting two visible slots renders one accessible marker at the earliest slot', () => {
  const html = renderToStaticMarkup(
    <FeedbackSurface
      visibleSlots={['first', 'second']}
      feedback={[
        {
          id: 'synthetic-result',
          affectedSlots: ['second', 'first'],
          content: (
            <UndoMarker title="Release notes" action="Done" onUndo={() => {}} />
          ),
        },
      ]}
    >
      <div role="listbox" aria-label="Conversations">
        <FeedbackSlot id="first" />
        <FeedbackSlot id="second" />
      </div>
    </FeedbackSurface>,
  );
  expect(html.match(/class="ac-ui-feedback-overlay"/g)).toHaveLength(1);
  expect(html).toContain('data-feedback-slot="first"');
  expect(html).not.toContain('data-feedback-slot="second"');
  expect(html.indexOf('Undo')).toBeGreaterThan(
    html.indexOf('data-feedback-slot="first"'),
  );
});

test.each([
  ['all fit', [40, 60, 30, 80], 2, 260, [0, 1, 2, 3]],
  ['the current view stays first', [40, 60, 30, 80], 2, 180, [0, 2]],
  ['only the current view', [40, 60, 30, 80], 1, 160, [1]],
  ['none', [40, 60, 30, 80], 1, 100, []],
] as const)('chips by room: %s', (_, widths, current, room, shown) => {
  expect([...fittingChips(widths, current, 12, room)].sort()).toEqual(shown);
});
