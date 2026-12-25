// Preloaded by the packaged smoke only; NODE_OPTIONS keeps it on the installed worker.
globalThis.fetch = () => {
  process.stderr.write('Packaged fixture attempted a network request\n');
  process.exit(87);
};
