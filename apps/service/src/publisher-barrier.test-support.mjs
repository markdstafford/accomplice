// Emitted-worker integration preload: write a synthetic chunk, then pause
// until shutdown. No publisher, filesystem override, or valid model weights.
globalThis.fetch = async (input, { signal }) => {
  if (new URL(input).hostname !== 'huggingface.co')
    throw new Error('Unexpected model URL');
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([0, 1, 2]));
        signal.addEventListener(
          'abort',
          () => controller.error(signal.reason),
          { once: true },
        );
      },
    }),
    { headers: { etag: '"synthetic-partial"' } },
  );
};
