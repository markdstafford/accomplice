export const packageName = '@accomplice/sdk';

import { createTransport, type ClientOptions } from './rest.js';
import { openViewStream, type OpenViewStreamOptions } from './stream.js';

export {
  ApiError,
  InvalidReplyError,
  TransportError,
  type ClientOptions,
  type RestClient,
} from './rest.js';
export {
  itemReadIsCurrent,
  viewCheckpointIncludes,
  ViewProjectionMismatch,
} from './stream.js';
export type {
  OpenViewStreamOptions,
  ViewStreamHandle,
  ViewStreamState,
} from './stream.js';

export function createClient(options: ClientOptions) {
  const transport = createTransport(options);
  const rest = transport.rest();
  return {
    ...rest,
    openViewStream: (stream: OpenViewStreamOptions) =>
      openViewStream(transport, rest, stream),
  };
}
