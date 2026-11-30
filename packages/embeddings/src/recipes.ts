export interface Names {
  users: ReadonlyMap<string, string>;
  channels: ReadonlyMap<string, string>;
  groups: ReadonlyMap<string, string>;
}

export interface UnitFields {
  kind: 'unit';
  fidelity: 'full' | 'summarized' | 'partial';
  places: readonly string[];
  title?: string;
  summary?: string;
  messages: readonly { user?: string; botName?: string; text?: string }[];
  names: Names;
}

export interface TopicFields {
  kind: 'topic';
  name?: string;
  description?: string;
  people: readonly string[];
}

const slice = (text: string, limit: number) =>
  text.length <= limit ? text : Array.from(text).slice(0, limit).join('');
const name = (names: Names, id?: string) =>
  (id && names.users.get(id)) || 'someone';

function slackText(text: string, names: Names, fallback = '@someone'): string {
  return text
    .replace(/<@(\w+)(?:\|[^>]+)?>/g, (_, id: string) => {
      const label = names.users.get(id);
      return label ? '@' + label : fallback;
    })
    .replace(/<#(\w+)(?:\|[^>]+)?>/g, (_, id: string) => {
      const label = names.channels.get(id);
      return label ? '#' + label : '';
    })
    .replace(
      /<!subteam\^(\w+)(?:\|[^>]+)?>/g,
      (_, id: string) => names.groups.get(id) ?? '',
    )
    .replace(/<!(here|channel|everyone)(?:\|[^>]+)?>/g, '@$1')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

export function recipeText(
  fields: UnitFields | TopicFields,
  recipeId: string,
): string | null {
  if (fields.kind === 'topic') {
    if (recipeId !== 'topic:v1') throw new Error('Unsupported topic recipe');
    return (
      [fields.name, fields.description, ...fields.people]
        .filter((field) => field?.trim())
        .join('\n') || null
    );
  }
  if (recipeId !== 'unit:v1') throw new Error('Unsupported unit recipe');
  const title = fields.title ?? '';
  const summary = fields.fidelity === 'full' ? '' : (fields.summary ?? '');
  const lines = ['Conversation in ' + fields.places.join(', ') + ': ' + title];
  let readable = Boolean(title.trim() || summary.trim());
  if (summary.trim()) lines.push(summary);
  for (const message of fields.messages.slice(0, 40)) {
    const content = slackText(message.text ?? '', fields.names);
    if (
      !readable &&
      (content.includes('@someone')
        ? slackText(message.text ?? '', fields.names, '').trim()
        : content.trim())
    )
      readable = true;
    lines.push(
      (message.botName || name(fields.names, message.user)) +
        ': ' +
        slice(content, 600),
    );
  }
  return readable ? slice(lines.join('\n'), 6000) : null;
}
