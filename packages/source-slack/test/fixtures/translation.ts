// Invented Slack payloads; no workspace exports.
const richText = (text: string) => ({ type: 'text', text });
const richSection = (...elements: unknown[]) => ({
  type: 'rich_text_section',
  elements,
});
export const richFixture = {
  text: 'Duplicate fallback <@U999>',
  attachments: [
    {
      fallback: 'Duplicate notification',
      from_url: 'https://example.test/preview',
    },
  ],
  blocks: [
    {
      type: 'rich_text',
      elements: [
        richSection(
          { ...richText('Hello '), style: { bold: true } },
          { type: 'user', user_id: 'U12' },
          richText(' in '),
          { type: 'channel', channel_id: 'C12' },
        ),
        {
          type: 'rich_text_quote',
          elements: [
            { ...richText('quote'), style: { italic: true } },
            richText('\nline two'),
          ],
        },
        {
          type: 'rich_text_list',
          style: 'bullet',
          elements: [richSection(richText('[x] not a task'))],
        },
        {
          type: 'rich_text_list',
          style: 'ordered',
          indent: 1,
          offset: 3,
          elements: [
            richSection({ ...richText('nested'), style: { strike: true } }),
            richSection(richText('second')),
          ],
        },
        {
          type: 'rich_text_list',
          style: 'bullet',
          indent: 0,
          elements: [richSection(richText('back out'))],
        },
        {
          type: 'rich_text_preformatted',
          elements: [richText(' <@U12>\r\n\x60\x60\x60\n  indent ')],
        },
      ],
    },
  ],
};

export const botFixture = {
  subtype: 'bot_message',
  text: 'Brief bot fallback',
  attachments: [{ title: 'Preview' }],
  blocks: [
    { type: 'header', text: { type: 'plain_text', text: '_Deploy_ <@U12>' } },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: '*Complete*' },
      fields: [
        { type: 'plain_text', text: 'Field 1' },
        { type: 'mrkdwn', text: 'Field _2_' },
      ],
    },
    {
      type: 'context',
      elements: [
        { type: 'plain_text', text: 'Footer <!here>' },
        { type: 'mrkdwn', text: 'Live <!here>' },
      ],
    },
  ],
};

export const partialFixture = {
  text: 'Thinner fallback',
  blocks: [
    { type: 'section', text: { type: 'plain_text', text: 'Before' } },
    {
      type: 'table',
      rows: [
        [
          { type: 'raw_text', text: 'run 7' },
          { type: 'invalid' },
          { type: 'raw_text', text: 'pass' },
        ],
        [
          {
            type: 'rich_text',
            elements: [
              richSection(richText('run 8'), { type: 'user', user_id: 'U12' }),
            ],
          },
          { type: 'raw_text', text: 'two' },
        ],
      ],
    },
    { type: 'markdown', text: '**literal** <@U12>\nnext' },
    {
      type: 'file',
      source: 'remote',
      external_id: 'does-not-identify-a-slack-file',
    },
    {
      type: 'video',
      title: { type: 'plain_text', text: 'Walkthrough' },
      description: {
        type: 'mrkdwn',
        text: 'See <#C12>',
      },
      video_url: 'https://example.test/video',
    },
    { type: 'divider' },
    { type: 'section', text: { type: 'plain_text', text: 'After' } },
  ],
};

export const mediaFixture = {
  text: 'Body fallback',
  blocks: [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: 'Before <https://example.test/inline-doc|linked file>',
      },
    },
    { type: 'image', alt_text: 'Inline chart', slack_file: { id: 'F1' } },
    { type: 'section', text: { type: 'plain_text', text: 'After' } },
    {
      type: 'image',
      alt_text: 'Insecure screenshot',
      image_url: 'http://example.test/screenshot',
    },
  ],
  files: [
    { id: 'F1', name: 'chart.png', permalink: 'https://example.test/chart' },
    {
      id: 'F2',
      name: 'same.pdf',
      permalink: 'https://example.test/report?a=1&amp;b=2',
      url_private: 'https://example.test/prefer-permalink',
    },
    {
      id: 'F3',
      name: 'same.pdf',
      permalink: 'javascript:bad',
      url_private: 'https://example.test/second',
    },
    {
      id: 'F2',
      name: 'duplicate by ID',
      permalink: 'https://example.test/clip',
    },
    {
      id: 'F4',
      name: 'duplicate by URL',
      url_private: 'https://example.test/second',
    },
    { id: 'F5', title: 'Title only' },
    { name: 'Another fallback' },
    {
      id: 'F6',
      name: 'already linked',
      url_private: 'https://example.test/inline-doc',
    },
  ],
};

export const cardFixture = {
  text: ' ',
  attachments: [
    {
      title: 'Forwarded',
      title_link: 'https://example.test/original',
      text: '<@U12|@Priya> <#C12> <!here> <!subteam^S6|@team> \x60<@U12>\x60',
      fallback: 'Discard preview wording',
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '*Details*: <#C12|#lab> <https://example.test/notes|notes>',
          },
        },
        {
          type: 'section',
          text: { type: 'plain_text', text: 'Literal <@U12>' },
        },
        {
          type: 'rich_text',
          elements: [richSection({ type: 'user', user_id: 'U12' })],
        },
      ],
    },
    {
      fallback: 'Duplicate destination',
      from_url: 'https://example.test/original',
    },
    { fallback: 'Fallback <!everyone> <@U12> <#C12|#lab>' },
    { fallback: 'Fallback <!everyone> <@U12> <#C12|#lab>' },
    { original_url: 'https://example.test/destination' },
    {
      original_url: 'https://name:password@example.test/',
      image_url: 'https://example.test/preview',
    },
  ],
};
