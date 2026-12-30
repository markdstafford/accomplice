import type { OpenApi, Operation, Schema } from './openapi.js';

type Direction = 'request' | 'response';
class Incompatible extends Error {}

function resolve(root: OpenApi, schema: Schema): Schema {
  const refs = new Set<string>();
  while (schema.$ref) {
    const { $ref } = schema;
    if (!$ref.startsWith('#/') || refs.has($ref))
      throw new Error('Unresolvable schema reference');
    refs.add($ref);
    let value: unknown = root;
    for (const key of $ref.slice(2).split('/')) {
      if (!value || typeof value !== 'object')
        throw new Error('Broken schema reference');
      value = (value as Record<string, unknown>)[
        key.replaceAll('~1', '/').replaceAll('~0', '~')
      ];
    }
    if (!value || typeof value !== 'object')
      throw new Error('Broken schema reference');
    schema = value as Schema;
  }
  return schema;
}
const values = (s: Schema) => (Object.hasOwn(s, 'const') ? [s.const] : s.enum);
const enumIncludes = (values: unknown[], value: unknown) =>
  values.some((entry) => JSON.stringify(entry) === JSON.stringify(value));

function compareSchema(
  before: OpenApi,
  after: OpenApi,
  old: Schema,
  next: Schema,
  location: string,
  direction: Direction,
  seen: readonly (readonly [Schema, Schema])[] = [],
): void {
  old = resolve(before, old);
  next = resolve(after, next);
  if (seen.some(([a, b]) => a === old && b === next)) return;
  const seenHere = [...seen, [old, next] as const];
  const fail = (detail: string) => {
    throw new Incompatible(`${location}: ${detail}`);
  };
  const compare = (a: Schema, b: Schema, at = location) =>
    compareSchema(before, after, a, b, at, direction, seenHere);
  const oldVariants = old.oneOf ?? old.anyOf;
  const nextVariants = next.oneOf ?? next.anyOf;
  if (oldVariants || nextVariants) {
    const a = oldVariants ?? [old];
    const b = nextVariants ?? [next];
    const compatible = (x: Schema, y: Schema) => {
      try {
        compare(x, y);
        return true;
      } catch (error) {
        if (error instanceof Incompatible) return false;
        throw error;
      }
    };
    if (a.some((x) => !b.some((y) => compatible(x, y))))
      fail('removed or changed variant');
    if (
      direction === 'response' &&
      b.some((y) => !a.some((x) => compatible(x, y)))
    )
      fail('new response variant is not understood by the baseline');
    return;
  }
  const types = (s: Schema) =>
    Array.isArray(s.type) ? [...s.type].sort() : s.type;
  if (JSON.stringify(types(old)) !== JSON.stringify(types(next)))
    fail('changed type');
  const oldValues = values(old);
  const nextValues = values(next);
  if (
    nextValues &&
    (!oldValues || oldValues.some((value) => !enumIncludes(nextValues, value)))
  )
    fail('narrowed enum');
  if (
    direction === 'response' &&
    oldValues &&
    (!nextValues || nextValues.some((value) => !enumIncludes(oldValues, value)))
  )
    fail('new response value is not understood by the baseline');

  const oldProps = old.properties ?? {};
  const nextProps = next.properties ?? {};
  if (direction === 'request') {
    for (const name of next.required ?? [])
      if (!old.required?.includes(name)) fail(`new required input ${name}`);
  } else {
    for (const name of old.required ?? [])
      if (!next.required?.includes(name))
        fail(`response field became optional: ${name}`);
  }
  for (const [name, property] of Object.entries(oldProps)) {
    if (!Object.hasOwn(nextProps, name)) fail(`removed field ${name}`);
    compare(property, nextProps[name]!, `${location}.${name}`);
  }

  if (old.items && next.items) compare(old.items, next.items, `${location}[]`);
  else if (old.items !== next.items) fail('changed array items');
  const oldMap = old.additionalProperties;
  const nextMap = next.additionalProperties;
  if (typeof oldMap === 'object' && typeof nextMap === 'object')
    compare(oldMap, nextMap, `${location}.*`);
  else if ((typeof oldMap === 'object') !== (typeof nextMap === 'object'))
    fail('changed map values');
  else if (direction === 'request' && oldMap !== false && nextMap === false)
    fail('new rejection of additional input fields');

  for (const [lower, upper] of [
    ['minimum', 'maximum'],
    ['minLength', 'maxLength'],
    ['minItems', 'maxItems'],
    ['minProperties', 'maxProperties'],
    ['exclusiveMinimum', 'exclusiveMaximum'],
  ]) {
    const min = lower!;
    const max = upper!;
    const bound = (s: Schema, k: string, defaultValue: number) =>
      typeof s[k] === 'number' ? (s[k] as number) : defaultValue;
    const narrows = (a: Schema, b: Schema) =>
      bound(b, min, -Infinity) > bound(a, min, -Infinity) ||
      bound(b, max, Infinity) < bound(a, max, Infinity);
    if (direction === 'request' ? narrows(old, next) : narrows(next, old))
      fail('incompatible bounds');
  }
  const [accepts, provides] =
    direction === 'request' ? [next, old] : [old, next];
  for (const constraint of ['pattern', 'format'])
    if (
      accepts[constraint] !== undefined &&
      accepts[constraint] !== provides[constraint]
    )
      fail(`changed ${constraint}`);
}

/** Compare the previous released artifact, never the full development catalog. */
export function checkCompatibility(before: OpenApi, after: OpenApi): string[] {
  const failures: string[] = [];
  const check = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      if (!(error instanceof Incompatible)) throw error;
      failures.push(error.message);
    }
  };
  const need = (condition: unknown, message: string) => {
    if (!condition) throw new Incompatible(message);
  };
  const compareOperation = (old: Operation, next: Operation, at: string) => {
    const builtIn = old['x-built-in-view-response'];
    if (builtIn)
      check(() => {
        const current = next['x-built-in-view-response'];
        need(current, `${at}: removed built-in view response`);
        compareSchema(
          before,
          after,
          builtIn.schema,
          current!.schema,
          `${at} built-in view response`,
          'response',
        );
      });
    const key = ({ name, in: location }: Operation['parameters'][number]) =>
      `${location}:${location === 'header' ? name.toLowerCase() : name}`;
    const oldParams = new Map(
      old.parameters.map((param) => [key(param), param]),
    );
    const nextParams = new Map(
      next.parameters.map((param) => [key(param), param]),
    );
    for (const [name, param] of nextParams)
      if (param.required && !oldParams.get(name)?.required)
        failures.push(`${at}: new required parameter ${name}`);
    for (const [name, param] of oldParams)
      check(() => {
        const current = nextParams.get(name);
        need(current, `${at}: removed parameter ${name}`);
        compareSchema(
          before,
          after,
          param.schema,
          current!.schema,
          `${at} ${name}`,
          'request',
        );
      });
    if (next.requestBody?.required && !old.requestBody?.required)
      failures.push(`${at}: new required body`);
    for (const [media, previous] of Object.entries(
      old.requestBody?.content ?? {},
    ))
      check(() => {
        const current = next.requestBody?.content[media];
        need(current, `${at}: removed request media type ${media}`);
        compareSchema(
          before,
          after,
          previous.schema,
          current!.schema,
          `${at} request ${media}`,
          'request',
        );
      });
    for (const [status, previous] of Object.entries(old.responses))
      check(() => {
        const current = next.responses[status];
        need(current, `${at}: removed response ${status}`);
        for (const [media, value] of Object.entries(previous.content ?? {}))
          check(() => {
            const shape = current!.content?.[media];
            need(
              shape,
              `${at}: removed response media type ${status} ${media}`,
            );
            // The install handoff deliberately changes the legacy capability
            // probe. Only exempt that one transition, not versioned health
            // responses or the 401/403 contract.
            if (
              at === 'GET /health' &&
              media === 'application/json' &&
              (status === '200' || status === '503') &&
              !before.components.schemas.health_200?.properties
                ?.contractVersion &&
              after.components.schemas.health_200?.properties?.contractVersion
                ?.const === 1
            ) {
              if (status === '503') {
                const oldError = before.components.schemas.health_503_error;
                const newError = after.components.schemas.health_503_error;
                need(newError, `${at}: removed health error response`);
                if (oldError)
                  compareSchema(
                    before,
                    after,
                    oldError,
                    newError!,
                    `${at} 503 error`,
                    'response',
                  );
              }
              return;
            }
            compareSchema(
              before,
              after,
              value.schema,
              shape!.schema,
              `${at} ${status} ${media}`,
              'response',
            );
          });
        if (!previous.content && current!.content)
          failures.push(`${at}: added body to empty response ${status}`);
      });
    for (const status of Object.keys(next.responses)) {
      if (old.responses[status]) continue;
      // #86 explicitly switches a not-yet-safe Browse read to this typed
      // conflict. Keep the historical baseline intact and admit only this
      // single declared response; other new statuses/codes still fail.
      if (at === 'GET /v1/views/{viewId}/snapshot' && status === '409') {
        const media = next.responses[status]?.content;
        const schema = media?.['application/json']?.schema;
        const error = schema && resolve(after, schema).properties?.error;
        const code = error && resolve(after, error).properties?.code;
        if (
          code &&
          Object.keys(media!).length === 1 &&
          JSON.stringify(values(resolve(after, code))) ===
            '["view_catching_up"]'
        )
          continue;
      }
      failures.push(`${at}: added unknown response status ${status}`);
    }
  };
  for (const [path, methods] of Object.entries(before.paths)) {
    for (const [method, old] of Object.entries(methods))
      check(() => {
        const at = `${method.toUpperCase()} ${path}`;
        const next = after.paths[path]?.[method];
        need(
          next?.['x-availability'] === 'released',
          `${at}: removed released operation`,
        );
        need(
          old.operationId === next!.operationId,
          `${at}: changed operation ID`,
        );
        compareOperation(old, next!, at);
      });
  }
  return failures;
}
