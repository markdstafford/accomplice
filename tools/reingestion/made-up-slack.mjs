// An invented Slack workspace that answers in-process. It opens no socket and
// reads no export. Every name and message here is made up.
import { EventEmitter } from 'node:events';

const minute = 60_000;
const day = 1440 * minute;
const ts = (ms) =>
  `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, '0')}000`;

export const madeUpTokens = {
  userToken: 'xoxp-made-up-user',
  appToken: 'xapp-made-up-app',
};
const workspace = 'TMADEUP';
const app = 'AMADEUP';
const owner = 'UROBIN';
const people = [
  [owner, 'Robin Vale'],
  ['UJUNO', 'Juno Marsh'],
  ['UTHEO', 'Theo Lark'],
  ['UIRIS', 'Iris Fenn'],
];
const text = (value, style) => ({
  type: 'text',
  text: value,
  ...(style && { style }),
});
const user = (user_id) => ({ type: 'user', user_id });
const channel = (channel_id) => ({ type: 'channel', channel_id });
const emoji = (name, unicode) => ({
  type: 'emoji',
  name,
  ...(unicode && { unicode }),
});
const rich = (...elements) => [
  { type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] },
];

const words =
  'the launch plan needs one more pass before we share it with the team so please read the notes and add anything that looks wrong or missing'.split(
    ' ',
  );
const filler = (n) =>
  Array.from(
    { length: 6 + ((n * 7) % 40) },
    (_, i) => words[(n * 5 + i) % words.length],
  ).join(' ');

/** The named messages are what check-made-up.mjs looks for. */
export function madeUpWorkspace({
  now,
  messages: total,
  places: count,
  oneConversation = false,
}) {
  // Anchor on a whole UTC day so two profiles made on one day hold the same messages.
  const today = Math.floor(now / day) * day;
  const places = Array.from({ length: Math.max(4, count) }, (_, i) => {
    if (i === 2) return { id: 'DJUNO', is_im: true, user: 'UJUNO' };
    return {
      id:
        i === 0
          ? 'CLAUNCH'
          : i === 1
            ? 'GPLANNING'
            : 'C' + String(i).padStart(4, '0'),
      name: i === 0 ? 'launch' : i === 1 ? 'planning' : 'team-' + i,
      is_channel: i !== 1,
      is_private: i === 1,
      is_member: true,
      is_archived: false,
    };
  });
  const messages = new Map(places.map(({ id }) => [id, []]));
  const threads = new Map();
  const add = (place, at, body) => {
    const row = { type: 'message', ts: ts(at), user: 'UJUNO', ...body };
    messages.get(place).push(row);
    return row;
  };
  const at = (n) => today - day - n * minute;

  add('CLAUNCH', at(1), {
    text: 'Morning <@UROBIN>, see <#GPLANNING> :shipit: :tada:',
    blocks: rich(
      text('Morning '),
      user(owner),
      text(', see '),
      channel('GPLANNING'),
      text(' '),
      emoji('shipit'),
      text(' '),
      emoji('tada', '1f389'),
    ),
  });
  add('CLAUNCH', at(2), { user: 'UTHEO', text: 'Plain text only :shipit:' });
  add('CLAUNCH', at(3), {
    user: owner,
    text: 'Edited *plan* <https://example.test/plan|here>',
    edited: { user: owner, ts: ts(at(2.5)) },
    blocks: rich(text('Edited '), text('plan', { bold: true }), text(' '), {
      type: 'link',
      url: 'https://example.test/plan',
      text: 'here',
    }),
  });
  add('CLAUNCH', at(4), {
    text: 'This message was deleted.',
    subtype: 'tombstone',
    user: 'USLACKBOT',
    hidden: true,
  });
  add('CLAUNCH', at(5), {
    user: 'UIRIS',
    text: '',
    files: [{ id: 'FNOTES', name: 'launch-notes.pdf' }],
  });
  add('CLAUNCH', at(6), {
    user: undefined,
    bot_id: 'BRELAY',
    subtype: 'bot_message',
    text: 'Build *passed*',
  });
  const root = add('GPLANNING', at(20), {
    text: 'Can you review the budget, <@UROBIN>?',
    blocks: rich(text('Can you review the budget, '), user(owner), text('?')),
    reply_count: 2,
    thread_ts: ts(at(20)),
  });
  threads.set('GPLANNING/' + root.ts, [
    root,
    {
      type: 'message',
      ts: ts(at(19)),
      thread_ts: root.ts,
      user: 'UTHEO',
      text: 'I can help',
    },
    {
      type: 'message',
      ts: ts(at(18)),
      thread_ts: root.ts,
      user: owner,
      text: 'Done, thanks',
    },
  ]);
  // An unknown person: the reference must survive without a name.
  add('DJUNO', at(30), {
    text: 'Ask <@UNOBODY> about it',
    blocks: rich(text('Ask '), user('UNOBODY'), text(' about it')),
  });

  // Everyone writes in short bursts during a working day, so conversations end.
  // One endless conversation makes the database grow much faster; see the page.
  const named = 10;
  const days = 26;
  const perDay = Math.ceil(Math.max(0, total - named) / places.length / days);
  if (perDay > 40)
    throw new Error('Too many messages for so few places. Raise --places.');
  for (let n = 0; n < Math.max(0, total - named); n++) {
    const author = people[n % people.length][0];
    const mentioned = people[(n + 1) % people.length][0];
    const k = Math.floor(n / places.length);
    const inDay = k % perDay;
    const when = oneConversation
      ? today - 2 * day - n * minute
      : today -
        (2 + Math.floor(k / perDay)) * day +
        9 * 60 * minute +
        Math.floor(inDay / 8) * 120 * minute +
        (inDay % 8) * 3 * minute;
    const body = filler(n);
    add(
      places[oneConversation ? 0 : n % places.length].id,
      when,
      n % 3 === 0
        ? { user: author, text: body }
        : {
            user: author,
            text: `<@${mentioned}> ${body}`,
            blocks: rich(
              user(mentioned),
              text(' '),
              text(body.slice(0, 20), { bold: true }),
              text(body.slice(20)),
            ),
          },
    );
  }
  for (const rows of messages.values())
    rows.sort((a, b) => Number(b.ts) - Number(a.ts));
  return {
    places,
    messages,
    threads,
    members: people.map(([id, name]) => ({
      id,
      team_id: workspace,
      name: name.split(' ')[0].toLowerCase(),
      profile: { display_name: name, real_name: name },
    })),
  };
}

class QuietSocket extends EventEmitter {
  readyState = 1;
  constructor() {
    super();
    const hello = { type: 'hello', connection_info: { app_id: app } };
    setImmediate(() =>
      this.emit('message', Buffer.from(JSON.stringify(hello)), false),
    );
  }
  ping() {
    setImmediate(() => this.emit('pong'));
  }
  send(_data, done) {
    done();
  }
  terminate() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit('close');
  }
}

/** Answers the Slack methods the service uses, and refuses everything else. */
export function madeUpSlack(world, { scopes, retryAfterOnce = true }) {
  const calls = {};
  const address = 'https://emoji.slack-edge.com/made-up/shipit.gif';
  const inventedGif =
    'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
  const pictures = scopes.includes('emoji:read');
  const picture = async (request) => {
    if (!pictures || request !== address) return null;
    calls.picture = (calls.picture ?? 0) + 1;
    return Buffer.from(inventedGif, 'base64');
  };
  let limited = !retryAfterOnce;
  const page = (key, rows, form) => {
    const offset = Number((form.get('cursor') || 'P0').slice(1));
    const size = Number(form.get('limit') ?? 100);
    const next = offset + size < rows.length ? 'P' + (offset + size) : '';
    return {
      ok: true,
      [key]: rows.slice(offset, offset + size),
      has_more: !!next,
      response_metadata: { next_cursor: next },
    };
  };
  const within = (form, rows) =>
    rows.filter(
      ({ ts: at }) =>
        (!form.has('oldest') || Number(at) >= Number(form.get('oldest'))) &&
        (!form.has('latest') || Number(at) <= Number(form.get('latest'))),
    );
  const kinds = (p) =>
    p.is_im
      ? 'im'
      : p.is_mpim
        ? 'mpim'
        : p.is_private
          ? 'private_channel'
          : 'public_channel';
  const answer = (method, form) => {
    switch (method) {
      case 'auth.test':
        return { ok: true, team_id: workspace, user_id: owner };
      case 'team.info':
        return {
          ok: true,
          team: {
            id: workspace,
            name: 'Made-up Works',
            domain: 'made-up-works',
          },
        };
      case 'users.info':
        return {
          ok: true,
          user: { id: owner, profile: { display_name: 'Robin Vale' } },
        };
      case 'apps.connections.open':
        return {
          ok: true,
          url: 'wss://wss-primary.slack.com/link/?ticket=made-up',
        };
      case 'emoji.list':
        return pictures
          ? { ok: true, emoji: { shipit: address, shipped: 'alias:shipit' } }
          : { ok: false, error: 'missing_scope', needed: 'emoji:read' };
      case 'team.profile.get':
        return { ok: true, profile: { fields: [] } };
      case 'users.profile.get':
        return { ok: true, profile: {} };
      case 'users.list':
        return page('members', world.members, form);
      case 'users.conversations': {
        const types = (form.get('types') ?? '').split(',');
        return page(
          'channels',
          world.places.filter((p) => types.includes(kinds(p))),
          form,
        );
      }
      case 'search.messages':
        return {
          ok: true,
          messages: { matches: [], pagination: { page: 1, page_count: 0 } },
        };
      case 'bots.info':
        return {
          ok: true,
          bot: { id: 'BRELAY', app_id: 'ARELAY', name: 'Build Relay' },
        };
      case 'conversations.history':
        return page(
          'messages',
          within(form, world.messages.get(form.get('channel')) ?? []),
          form,
        );
      case 'conversations.replies': {
        const rows = world.threads.get(
          form.get('channel') + '/' + form.get('ts'),
        );
        if (!rows) return { ok: false, error: 'thread_not_found' };
        return page(
          'messages',
          rows.filter(
            (r) => r.ts === form.get('ts') || within(form, [r]).length,
          ),
          form,
        );
      }
      default:
        throw new Error('The made-up Slack does not answer ' + method);
    }
  };
  const fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://slack.com')
      throw new Error('Refused a request outside the made-up Slack');
    const method = url.pathname.replace('/api/', '');
    calls[method] = (calls[method] ?? 0) + 1;
    const headers = {
      'content-type': 'application/json',
      'x-oauth-scopes': scopes.join(','),
    };
    if (!limited && method === 'conversations.history') {
      limited = true;
      return new Response('{"ok":false,"error":"ratelimited"}', {
        status: 429,
        headers: { ...headers, 'retry-after': '2' },
      });
    }
    const body = answer(method, new URLSearchParams(String(init?.body ?? '')));
    return new Response(JSON.stringify(body), { status: 200, headers });
  };
  return {
    calls,
    picture,
    fetch,
    probe: async () => ({ type: 'hello', connection_info: { app_id: app } }),
    // The wire under the real live connection. It stays up and sends no events.
    wire: () => new QuietSocket(),
  };
}
