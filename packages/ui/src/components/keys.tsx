import type { LucideIcon } from 'lucide-react';

export function Icon({ icon: Glyph }: { icon: LucideIcon }) {
  return (
    <Glyph
      size={14}
      strokeWidth={1.75}
      color="currentColor"
      aria-hidden="true"
      focusable="false"
    />
  );
}

export type KeyHint =
  | Readonly<{
      kind: 'key' | 'combination' | 'sequence' | 'alternatives';
      keys: readonly [string, ...string[]];
    }>
  | Readonly<{
      kind: 'binding';
      branches: readonly (readonly (readonly string[])[])[];
    }>;

const spoken: Readonly<Record<string, string>> = {
  '⌘': 'Command',
  '⇧': 'Shift',
  '⌥': 'Option',
  '⌃': 'Control',
  '↓': 'Down arrow',
  '↑': 'Up arrow',
  '←': 'Left arrow',
  '→': 'Right arrow',
  '⏎': 'Return',
  '⎋': 'Escape',
  '!': 'Exclamation mark',
  '"': 'Double quote',
  '#': 'Number sign',
  $: 'Dollar sign',
  '%': 'Percent sign',
  '&': 'Ampersand',
  "'": 'Apostrophe',
  '(': 'Left parenthesis',
  ')': 'Right parenthesis',
  '*': 'Asterisk',
  '+': 'Plus',
  ',': 'Comma',
  '-': 'Hyphen',
  '.': 'Period',
  '/': 'Slash',
  ':': 'Colon',
  ';': 'Semicolon',
  '<': 'Less-than sign',
  '=': 'Equals sign',
  '>': 'Greater-than sign',
  '?': 'Question mark',
  '@': 'At sign',
  '[': 'Left bracket',
  '\\': 'Backslash',
  ']': 'Right bracket',
  '^': 'Caret',
  _: 'Underscore',
  '`': 'Backtick',
  '{': 'Left brace',
  '|': 'Vertical bar',
  '}': 'Right brace',
  '~': 'Tilde',
};

export function KeyCap({ children }: { children: string }) {
  return (
    <kbd className="ac-ui-key">
      <span className="ac-ui-sr">{spoken[children] ?? children}</span>
      <span
        className="ac-ui-key-glyph"
        aria-hidden="true"
        data-glyph={children}
      />
    </kbd>
  );
}

export function Keys({ hint, id }: { hint: KeyHint; id?: string | undefined }) {
  const parts = keyParts(hint);
  return (
    <span className="ac-ui-keys" id={id}>
      <span className="ac-ui-sr">{spokenKeys(hint)}</span>
      {parts.map(({ key, joiner }, index) => (
        <span className="ac-ui-key-part" aria-hidden="true" key={index}>
          {joiner && <span className="ac-ui-key-glyph" data-glyph={joiner} />}
          <kbd className="ac-ui-key ac-ui-key-glyph" data-glyph={key} />
        </span>
      ))}
    </span>
  );
}

function keyParts(hint: KeyHint) {
  if (hint.kind === 'binding')
    return hint.branches.flatMap((branch, alternative) =>
      branch.flatMap((stroke, step) =>
        stroke.map((key, held) => ({
          key,
          joiner: held ? '' : step ? 'then' : alternative ? 'or' : '',
        })),
      ),
    );
  const joiner =
    hint.kind === 'sequence'
      ? 'then'
      : hint.kind === 'alternatives'
        ? 'or'
        : '';
  return hint.keys.map((key, index) => ({ key, joiner: index ? joiner : '' }));
}

export function spokenKeys(hint: KeyHint) {
  return keyParts(hint)
    .map(
      ({ key, joiner }, index) =>
        (index ? ' ' + (joiner || 'plus') + ' ' : '') + (spoken[key] ?? key),
    )
    .join('');
}
