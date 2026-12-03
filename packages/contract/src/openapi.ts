import { z } from 'zod';
import { attentionActionResult } from './attention.js';
import { aiEmbeddingConflict } from './ai/index.js';
import { errors, routes, type RouteDefinition } from './routes.js';
import { scratchFields, scratchRank, scratchTitle } from './scratch.js';
import { legacyStreamEvent, streamEvent } from './live.js';

export interface Schema {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: boolean | Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  [key: string]: unknown;
}
interface Content {
  schema: Schema;
}
export interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema: Schema;
}
export interface Operation {
  operationId: string;
  parameters: Parameter[];
  requestBody?: { required: boolean; content: Record<string, Content> };
  responses: Record<
    string,
    { description: string; content?: Record<string, Content> }
  >;
  'x-availability': string;
  'x-action': string;
  'x-built-in-view-response'?: Content;
}
export interface OpenApi {
  openapi: '3.1.0';
  info: { title: string; version: string };
  security: { bearerAuth: string[] }[];
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, Schema>;
    securitySchemes: { bearerAuth: { type: 'http'; scheme: 'bearer' } };
  };
  'x-development-schemas'?: Record<string, Schema>;
}

function schemaFor(schema: z.ZodType, base?: string): Schema {
  const definition = z.toJSONSchema(schema, {
    io: 'input',
    target: 'draft-2020-12',
  });
  delete definition.$schema;
  return JSON.parse(
    JSON.stringify(definition, (key, value: unknown) =>
      key === '$ref' &&
      base &&
      typeof value === 'string' &&
      value.startsWith('#')
        ? base + value.slice(1)
        : value,
    ),
  ) as Schema;
}

export function projectOpenApi(
  mode: 'full' | 'released',
  catalog: readonly RouteDefinition[] = Object.values(routes),
): OpenApi {
  const doc: OpenApi = {
    openapi: '3.1.0',
    info: { title: 'Accomplice local API', version: '1' },
    security: [{ bearerAuth: [] }],
    paths: {},
    components: {
      schemas: {},
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    },
  };
  const component = (name: string, schema: z.ZodType): Schema => {
    const $ref = `#/components/schemas/${name}`;
    doc.components.schemas[name] = schemaFor(schema, $ref);
    return { $ref };
  };
  if (mode === 'full') {
    doc['x-development-schemas'] = Object.fromEntries(
      Object.entries({
        ScratchFields: scratchFields,
        ScratchTitle: scratchTitle,
        ScratchRank: scratchRank,
      }).map(([name, schema]) => [name, component(name, schema)]),
    );
    for (const name of Object.keys(doc['x-development-schemas'])) {
      doc.components.schemas[name]!['x-availability'] = 'development';
    }
  }

  for (const route of catalog) {
    if (mode === 'released' && route.availability !== 'released') continue;
    const { operationId } = route;
    const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const method = route.method.toLowerCase();
    const methods = (doc.paths[path] ??= {});
    if (methods[method]) throw new Error('Duplicate operation path');

    const parameters: Parameter[] = [];
    for (const [location, input] of [
      ['path', route.params],
      ['query', route.query],
      ['header', route.headers],
    ] as const) {
      if (!input) continue;
      const schema = schemaFor(input);
      for (const [name, property] of Object.entries(schema.properties ?? {}))
        parameters.push({
          name,
          in: location,
          required: schema.required?.includes(name) ?? false,
          schema: property,
        });
    }
    const responses: Operation['responses'] = {};
    let builtInViewResponse: Content | undefined;
    for (const [status, { schema, mediaType }] of Object.entries(
      route.responses,
    )) {
      responses[status] = {
        description:
          operationId === 'getAiEmbeddingsStatus' && status === '200'
            ? 'Omit detail for the legacy status. Select detail=progress for rate and detailed low disk status.'
            : operationId === 'getItemAttention' && status === '200'
              ? 'Omit includeChoiceState for the legacy judgment. Select includeChoiceState=true for choice state, scope version and last open.'
              : schema === streamEvent
                ? 'Built-in view subscriptions opt into extended frames. Other subscriptions receive only generic frames.'
                : 'Operation reply',
      };
      if (mediaType)
        responses[status].content = {
          [mediaType]: {
            schema: component(
              schema === attentionActionResult
                ? 'attentionActionResult'
                : `${operationId}_${status}`,
              mode === 'released' && schema === streamEvent
                ? legacyStreamEvent
                : schema,
            ),
          },
        };
      if (schema === streamEvent) {
        builtInViewResponse = {
          schema:
            mode === 'released'
              ? component(`${operationId}_${status}_builtIn`, streamEvent)
              : { $ref: `#/components/schemas/${operationId}_${status}` },
        };
      }
    }
    const codesByStatus = new Map<number, string[]>();
    for (const code of route.errors) {
      const [status, , availability] = errors[code];
      if (mode === 'released' && availability === 'development') continue;
      const codes = codesByStatus.get(status) ?? [];
      codes.push(code);
      codesByStatus.set(status, codes);
    }
    for (const [status, codes] of codesByStatus) {
      const error = component(
        `${operationId}_${status}_error`,
        z.object({
          error: codes.includes('ai_embedding_confirmation_required')
            ? z.union([
                z.strictObject({
                  code: z.enum(
                    codes.filter(
                      (code) => code !== 'ai_embedding_confirmation_required',
                    ),
                  ),
                  message: z.string(),
                }),
                aiEmbeddingConflict,
              ])
            : z.object({ code: z.enum(codes), message: z.string() }),
        }),
      );
      const outcome = (responses[status] ??= { description: 'Error reply' });
      const content = (outcome.content ??= {});
      const previous = content['application/json'];
      content['application/json'] = {
        schema: previous ? { anyOf: [previous.schema, error] } : error,
      };
    }

    methods[method] = {
      operationId,
      parameters,
      responses,
      'x-availability': route.availability,
      'x-action': route.action,
      ...(builtInViewResponse
        ? { 'x-built-in-view-response': builtInViewResponse }
        : {}),
      ...(route.body
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: component(`${operationId}_body`, route.body),
                },
              },
            },
          }
        : {}),
    };
  }
  return doc;
}
