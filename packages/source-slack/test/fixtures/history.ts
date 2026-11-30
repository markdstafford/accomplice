type Row = Record<string, unknown> & { ts: string };
const day = 86_400_000;
const time = (ms: number) =>
  `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, '0')}000`;

export function syntheticHistory(now = Date.now()) {
  const places = Array.from({ length: 12 }, (_, i) => ({
    id: ['C', 'G', 'D', 'M'][i % 4] + String(i),
    name: 'Invented place ' + i,
    is_channel: i % 4 === 0,
    is_private: i % 4 === 1,
    is_im: i % 4 === 2,
    is_mpim: i % 4 === 3,
    is_member: true,
    is_archived: i === 4,
  }));
  const messages = new Map<string, Row[]>();
  const threads = new Map<string, Row[]>();
  const root = time(now - 35 * day);
  const reply = time(now - 60_000);
  const broadcast: Row = {
    ts: reply,
    thread_ts: root,
    subtype: 'thread_broadcast',
    bot_id: 'BTEST',
    text: '<https://ampcode.com/threads/T-synthetic|Finished>',
  };
  for (const place of places) {
    messages.set(
      place.id,
      Array.from({ length: 250 }, (_, i) => ({
        ts: time(now - 120_000 - (i * 45 * day) / 250),
        text: 'Invented message ' + i,
        user: 'UEXTERNAL',
      })),
    );
  }
  messages.get(places[0]!.id)!.unshift(
    broadcast,
    {
      ts: time(now - 61_000),
      subtype: 'message_deleted',
      deleted_ts: time(now - 62_000),
    },
    {
      ts: time(now - 64_000),
      user: 'UOWNER',
      text: 'An edit',
      edited: { ts: time(now - 58_000) },
    },
  );
  threads.set(places[0]!.id + '/' + root, [
    { ts: root, text: 'Old root', user: 'UOWNER', reply_count: 2 },
    {
      ts: time(now - day),
      thread_ts: root,
      text: 'Thread reply',
      user: 'UOWNER',
    },
    broadcast,
  ]);
  return {
    places: [...places, { ...places[0]!, id: 'CUNJOINED', is_member: false }],
    messages,
    threads,
    members: [
      {
        id: 'UPRIYA',
        team_id: 'TACME',
        name: 'priya',
        profile: { display_name: 'Priya', email: 'priya@example.test' },
      },
      {
        id: 'UEXTERNAL',
        team_id: 'TELSEWHERE',
        name: 'external',
        deleted: true,
      },
      { id: 'UAPP', is_app_user: true, profile: { app_id: 'ARELAY' } },
    ],
    bots: [{ id: 'BTEST', app_id: 'ARELAY', name: 'Fixture Relay' }],
    root,
    reply,
    deleted: time(now - 62_000),
    edit: time(now - 64_000),
  };
}
