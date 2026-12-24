export interface UnitFields {
  kind: 'unit';
  fidelity: 'full' | 'summarized' | 'partial';
  places: readonly string[];
  title?: string;
  summary?: string;
  messages: readonly { text?: string }[];
}

export interface TopicFields {
  kind: 'topic';
  name?: string;
  description?: string;
}

const slice = (text: string, limit: number) =>
  text.length <= limit ? text : Array.from(text).slice(0, limit).join('');

export function recipeText(
  fields: UnitFields | TopicFields,
  recipeId: string,
): string | null {
  if (fields.kind === 'topic') {
    if (recipeId !== 'topic:v2') throw new Error('Unsupported topic recipe');
    return (
      [fields.name, fields.description]
        .filter((field) => field?.trim())
        .join('\n') || null
    );
  }
  if (recipeId !== 'unit:v2') throw new Error('Unsupported unit recipe');
  const lines = fields.messages
    .filter(({ text }) => text?.trim())
    .slice(0, 40)
    .map(({ text }) => 'someone: ' + slice(text!, 600));
  if (!lines.length) return null;
  return slice(
    ['Conversation in ' + fields.places.join(', ') + ': ', ...lines].join('\n'),
    6000,
  );
}
