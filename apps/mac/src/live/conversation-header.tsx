import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  defaultPreviewDetails,
  type ItemPreview,
  type ViewPreset,
  type ViewMarker,
  type ViewProperty,
} from '@accomplice/contract';
import { ConversationHeader, type ConversationFact } from '@accomplice/ui';
import {
  usePreviewEmoji,
  type PreviewArtwork,
  type PreviewEmoji,
} from './preview-emoji.js';
import {
  ScrollAnchor,
  recoverPreviewAnchor,
  type PreviewAnchorMemory,
} from './scroll-anchor.js';

type Format = (
  pin: ViewProperty,
  property: ViewPreset['catalog'][number] | undefined,
) => string;

/** Read the saved order, never the order (or presence) of pins on the wire. */
export function headerFacts(
  preview: ItemPreview,
  preset: ViewPreset | undefined,
  format: Format,
) {
  const order = preset?.definition.pinnedPreviewProperties ?? [];
  const fold = preset?.definition.previewFold ?? order.length;
  const pins = new Map(preview.pins.map((pin) => [pin.property, pin]));
  const asks = preview.asks;
  const headline =
    asks?.state === 'set'
      ? asks.value.find(({ id }) => id === asks.headlineAskId)
      : undefined;
  let pendingShown = false;
  function fact(key: string): ConversationFact[] {
    if (key === 'title') return [];
    const pin = pins.get(key);
    const property = preset?.catalog.find((entry) => entry.property === key);
    const state = key === 'topAsk' ? asks?.state : pin?.state;
    if (state === 'pending') {
      if (pendingShown) return [];
      pendingShown = true;
      return [
        {
          key,
          value: "Accomplice hasn't finished reading this.",
          pending: true,
          ...(key === 'topAsk' && { ask: true }),
        },
      ];
    }
    if (key === 'topAsk')
      return headline && asks?.state === 'set'
        ? [
            {
              key,
              value: headline.text,
              stale: asks.stale,
              generated: true,
              ask: true,
            },
          ]
        : [];
    if (!pin || state !== 'set') return [];
    const value = format(pin, property);
    return value
      ? [
          {
            key,
            value,
            label: property?.label ?? key,
            stale: pin.state === 'set' && pin.stale,
          },
        ]
      : [];
  }
  const above = order.slice(0, fold).flatMap(fact);
  // State reads as a sentence above the line. Details keeps its label.
  const state = above.find(({ key }) => key === 'state');
  if (state && !state.pending) {
    delete state.label;
    if (state === above[0]) state.generated = true;
  }
  const details = [
    ...order.slice(fold),
    ...defaultPreviewDetails.filter((name) => !order.includes(name)),
  ].flatMap(fact);
  if (asks?.state === 'set') {
    const seen = new Set(
      order.includes('topAsk') && headline ? [headline.id] : [],
    );
    let first = true;
    for (const ask of asks.value) {
      if (seen.has(ask.id)) continue;
      seen.add(ask.id);
      details.push({
        key: 'also-asked:' + ask.id,
        value: ask.text,
        stale: asks.stale,
        ask: true,
        generated: true,
        ...(first && { label: 'Also asked' }),
      });
      first = false;
    }
  }
  return { above, details };
}

export function OpenConversation({
  scope,
  marker,
  memory,
  artwork,
  children,
  ...header
}: Omit<
  ComponentProps<typeof ConversationHeader>,
  'children' | 'expanded' | 'onExpandedChange'
> & {
  scope: string;
  marker: ViewMarker;
  memory: PreviewAnchorMemory;
  artwork?: PreviewArtwork | undefined;
  children: (emoji: PreviewEmoji) => ReactNode;
}) {
  // A fallback can reflow the timeline. Run the update above the snapshot
  // boundary so the anchor measures before the shortcode changes the DOM.
  const emoji = usePreviewEmoji(artwork);
  const [expanded, setExpanded] = useState(
    () => recoverPreviewAnchor(memory, scope, marker)?.detailsOpen ?? false,
  );
  const content = useRef<HTMLDivElement>(null);
  return (
    <ScrollAnchor
      scope={scope}
      port={() =>
        content.current?.closest<HTMLElement>('[data-preview-scrollport]') ??
        null
      }
      kind="preview"
      detailsOpen={expanded}
      marker={marker}
      previewMemory={memory}
    >
      <div ref={content}>
        <ConversationHeader
          {...header}
          expanded={expanded}
          onExpandedChange={setExpanded}
        >
          {children(emoji)}
        </ConversationHeader>
      </div>
    </ScrollAnchor>
  );
}
