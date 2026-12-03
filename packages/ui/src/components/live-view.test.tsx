import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { UndoMarker } from './buttons.tsx';
import { FeedbackSlot, FeedbackSurface } from './live-view.tsx';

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
