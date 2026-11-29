import { readFileSync } from 'node:fs';
import {
  Ajv2020,
  type AnySchema,
  type ValidateFunction,
} from 'ajv/dist/2020.js';

interface ReleasedResponse {
  content?: Record<string, { schema: AnySchema }>;
}
interface ReleasedOperation {
  responses: Record<string, ReleasedResponse>;
}
const baseline = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/contract/openapi/baseline/v1.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  paths: Record<string, Record<string, ReleasedOperation>>;
  components: object;
};

export class ReleasedContract {
  readonly #ajv = new Ajv2020({ strict: false }); // OpenAPI has sibling keywords outside JSON Schema.
  readonly #compiled = new Map<string, ValidateFunction>();
  readonly #successes = new Set<string>();

  validate(
    path: string,
    method: string,
    status: number,
    mediaType: string,
    body: unknown,
  ): void {
    const lower = method.toLowerCase();
    const route = `${method.toUpperCase()} ${path}`;
    const reply = baseline.paths[path]?.[lower]?.responses[status];
    if (!reply) throw new Error(`No released response for ${route} ${status}`);
    if (reply.content) {
      const schema = reply.content[mediaType]?.schema;
      if (schema === undefined)
        throw new Error(`Unexpected media type for ${route}`);
      const key = `${route} ${status} ${mediaType}`;
      let validator = this.#compiled.get(key);
      if (!validator) {
        // Keep the original OpenAPI pointer domain, including recursive $defs.
        validator = this.#ajv.compile({
          allOf: [schema],
          components: baseline.components,
        });
        this.#compiled.set(key, validator);
      }
      if (!validator(body))
        throw new Error(
          `Invalid released response for ${route} ${status}: ${this.#ajv.errorsText(validator.errors)}`,
        );
    } else if (body !== undefined || mediaType !== '') {
      throw new Error(`Unexpected body for ${route} ${status}`);
    }
    if (status >= 200 && status < 300) this.#successes.add(route);
  }

  missingSuccessfulOperations(): string[] {
    return Object.entries(baseline.paths)
      .flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
      )
      .filter((key) => !this.#successes.has(key));
  }
}

export function mediaType(headers: Headers): string {
  return headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
}

// Read the original wire payloads, before any current SDK schema can strip fields.
export async function readCatchUp(
  response: Response,
  consume: (value: unknown) => void,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Expected an SSE body');
  try {
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Stream ended before caught-up');
      buf += decoder.decode(value, { stream: true });
      for (let end; (end = buf.indexOf('\n\n')) >= 0;) {
        const frame = buf.slice(0, end);
        buf = buf.slice(end + 2);
        if (!frame.startsWith('data: ')) throw new Error('Invalid SSE framing');
        const data = JSON.parse(frame.slice(6)) as { type?: string };
        consume(data);
        if (data.type === 'caught-up') return;
      }
    }
  } finally {
    await reader.cancel();
  }
}
