export { quoteMarkdownBodies } from './assembly.js';
export {
  classifyDestination,
  internalLinkFallback,
  internalImageFallback,
  type DestinationClassification,
} from './destinations.js';
export { contentRemarkPlugins, parseMarkdown } from './dialect.js';
export { extractPlainText } from './plain-text.js';
export {
  admitGeneratedMarkdown,
  encodeGeneratedExcerpt,
  generatedAliases,
  generatedInlineIdentity,
} from './generated-references.js';
export {
  collectReferenceCandidates,
  createTrustedReference,
  referenceNode,
  referenceAddress,
  isInternalDestination,
  type DestinationContext,
  type MarkdownFailure,
  type MarkdownFailureKind,
  type ReferenceCandidate,
  type ReferenceEvidence,
  type ReferenceTarget,
  type TrustedReference,
  type TrustedReferenceResult,
} from './references.js';
export {
  validateGeneratedMarkdown,
  type GeneratedMarkdownOptions,
  type GeneratedMarkdownResult,
} from './validate.js';
export { writeMarkdown, type MarkdownWriteInput } from './write.js';
export {
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayBody,
  projectDisplayExcerpt,
  safeReferenceWording,
  type DisplayBody,
} from './read-projection.js';
export { projectModelBody, modelExcerpt } from './model-body.js';
export { clipExcerpt, countGraphemes, sameExcerptContent } from './excerpt.js';
