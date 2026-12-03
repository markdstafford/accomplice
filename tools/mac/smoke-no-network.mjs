// Preloaded by the packaged smoke only; Node passes --import to its workers.
globalThis.fetch = () => {
  process.stderr.write('Packaged fixture attempted a network request\n');
  process.exit(87);
};
