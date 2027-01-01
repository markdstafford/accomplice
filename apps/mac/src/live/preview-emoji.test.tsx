// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import {
  marker,
  type EmojiDescriptor,
  type ItemPreview,
} from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import { MarkdownEmojiPicture } from '@accomplice/ui';
import { pictureBatches, usePreviewEmoji } from './preview-emoji.js';

test('packs serial byte requests with one bounded witness per entry', () => {
  const entries = Array.from({ length: 12 }, (_, i) => ({
    messageId: 'm-' + i,
    emojiId: 'e',
    version: 1 + i,
    shortcode: ':shipit:',
    encodedBytes: i < 4 ? 256 * 1024 : 1,
    animated: i < 4,
  }));
  expect([...pictureBatches(entries)].map((batch) => batch.length)).toEqual([
    2, 2, 8,
  ]);
});

test('commits an empty slot immediately, waits for both variants, deduplicates, and cancels a late decode on loss', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const decode = vi.fn(() => Promise.resolve());
  const revoke = vi.fn(),
    create = vi.fn(() => 'blob:' + create.mock.calls.length);
  const NativeURL = URL;
  vi.stubGlobal(
    'URL',
    Object.assign(class extends NativeURL {}, {
      createObjectURL: create,
      revokeObjectURL: revoke,
    }),
  );
  vi.stubGlobal(
    'Image',
    class {
      src = '';
      decode = decode;
      removeAttribute() {
        this.src = '';
      }
    },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const descriptor: EmojiDescriptor = {
    messageId: 'm-1',
    emojiId: 'e',
    shortcode: ':shipit:',
    version: 1,
    encodedBytes: 8,
    animated: true,
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, args) => {
    const entries = JSON.parse(String(args?.body)).entries as EmojiDescriptor[];
    return new Response(
      JSON.stringify({
        pictures: entries.map((entry) => ({
          ...entry,
          mediaType: 'image/gif',
          originalBase64: 'YQ==',
          stillBase64: 'Yg==',
        })),
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  const session = {
    id: 1,
    client: createClient({
      baseUrl: 'http://127.0.0.1:43128',
      secret: 'fixture',
      fetch,
    }),
  };
  const base: ItemPreview = {
    itemRef: { kind: 'conversation', id: 'row' },
    marker: marker.parse('test'),
    title: 'Fixture',
    place: null,
    pins: [],
    places: [],
    messages: [],
    asks: null,
    attention: null,
    links: [],
  };
  const getPreview = (version: number) => ({
    ...base,
    emoji: [
      { ...descriptor, version },
      { ...descriptor, messageId: 'm-2', version },
    ],
  });
  function Fixture({
    preview,
    allowed,
  }: {
    preview: ItemPreview;
    allowed: boolean;
  }) {
    const artwork = usePreviewEmoji({
      preview,
      session,
      view: 'local-all',
      allowed,
      current: () => allowed,
    });
    return (
      <>
        {['m-1', 'm-2'].map((message) => (
          <MarkdownEmojiPicture
            key={message}
            shortcode=":shipit:"
            slot={artwork(message, 'e', ':shipit:') ?? { status: 'text' }}
          />
        ))}
      </>
    );
  }

  function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const first = gate(),
    still = gate();
  decode
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => still.promise);
  const late = gate();
  try {
    act(() => root.render(<Fixture preview={getPreview(1)} allowed />));
    expect(host.querySelectorAll('[data-box]')).toHaveLength(2);
    expect(host.querySelectorAll('img')).toHaveLength(0);
    await act(async () => {
      first.resolve();
    });
    expect(host.querySelectorAll('img')).toHaveLength(0);
    await act(async () => {
      still.resolve();
    });
    expect(host.querySelectorAll('img')).toHaveLength(4);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(2);

    decode.mockImplementationOnce(() => late.promise);
    const incoming = getPreview(2);
    await act(async () => {
      root.render(<Fixture preview={incoming} allowed />);
    });
    expect(host.querySelectorAll('[data-box]')).toHaveLength(2);
    expect(host.querySelectorAll('img')).toHaveLength(0);
    act(() => root.render(<Fixture preview={incoming} allowed={false} />));
    expect(host.querySelectorAll('[data-box]')).toHaveLength(0);
    await act(async () => {
      late.resolve();
    });
    expect(host.querySelectorAll('img')).toHaveLength(0);
    expect(revoke).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
