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

export type KeyHint = Readonly<{
  kind: 'key' | 'combination' | 'sequence' | 'alternatives';
  keys: readonly [string, ...string[]];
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
  const joiner =
    hint.kind === 'sequence'
      ? 'then'
      : hint.kind === 'alternatives'
        ? 'or'
        : '';
  return (
    <span className="ac-ui-keys" id={id}>
      <span className="ac-ui-sr">
        {hint.keys
          .map((key) => spoken[key] ?? key)
          .join(` ${joiner || 'plus'} `)}
      </span>
      {hint.keys.map((key, index) => (
        <span className="ac-ui-key-part" aria-hidden="true" key={index}>
          {index > 0 && joiner && (
            <span className="ac-ui-key-glyph" data-glyph={joiner} />
          )}
          <kbd className="ac-ui-key ac-ui-key-glyph" data-glyph={key} />
        </span>
      ))}
    </span>
  );
}
