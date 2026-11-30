// Regression tripwire for the emitted-worker test, not a download fixture.
const fetchNetwork = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === 'huggingface.co') {
    // ModelDownload catches transport failures. An unexpected attempt must
    // still fail the subprocess test's assertion that stderr is empty.
    process.stderr.write('Unexpected publisher request in an offline test\n');
    return Promise.reject(
      new Error('Publisher network is disabled in this test'),
    );
  }
  return fetchNetwork(input, init);
};
