import {
  prepareMarkdown,
  serializeMarkdown,
  type MarkdownWriteInput,
} from './write.js';

/** Join fragments with an unquoted blank line; never share definitions or trust between bodies. */
export function quoteMarkdownBodies(
  inputs: readonly MarkdownWriteInput[],
): string[] {
  return inputs.map((input) => {
    const fragment = serializeMarkdown(prepareMarkdown(input, true));
    // Keep the code sample's line endings while quoting even its blank lines.
    return fragment
      .split(/(\r\n|\r|\n)/)
      .map((part, index) => (index % 2 ? part : part ? '> ' + part : '>'))
      .join('');
  });
}
