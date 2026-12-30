import assert from 'node:assert/strict';

const stable = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export function version(text) {
  if (typeof text !== 'string' || text.trim() !== text || !stable.test(text))
    throw new Error('Expected a canonical stable version.');
  const parts = text.split('.').map(BigInt);
  if (!parts[0] || parts.some((n) => n > (1n << 64n) - 1n))
    throw new Error('Release version is outside the supported range.');
  return parts;
}

export function compare(a, b) {
  const x = version(a),
    y = version(b);
  for (let i = 0; i < x.length; i++)
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

export function changelog(source) {
  if (Buffer.byteLength(source) > 1024 * 1024)
    throw new Error('Changelog is too large.');
  const entries = new Map();
  let current;
  for (const line of source.split(/\r?\n/)) {
    if (line === '' || (!current && line === '# Changelog')) continue;
    const header = /^## (.+) — (\d{4}-\d{2}-\d{2})$/.exec(line);
    if (header) {
      const [, tag, date] = header;
      version(tag);
      if (
        date.startsWith('0000') ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw new Error('Invalid release date.');
      if (current && compare(current.version, tag) <= 0)
        throw new Error('Duplicate or misordered release.');
      current = { version: tag, date, bullets: [], draft: false };
      entries.set(tag, current);
    } else if (
      current &&
      line === '<!-- draft: not approved -->' &&
      !current.draft
    ) {
      current.draft = true;
    } else if (
      current &&
      line.startsWith('- ') &&
      line.length > 2 &&
      line.slice(2).trim() === line.slice(2) &&
      !/\p{Cc}/u.test(line)
    ) {
      current.bullets.push(line.slice(2));
    } else
      throw new Error(
        'Expected a dated release heading or a plain text bullet.',
      );
  }
  for (const { version, bullets } of entries.values()) {
    if (
      !bullets.length ||
      22 +
        version.length +
        bullets.reduce((n, b) => n + Buffer.byteLength(b) + 3, 0) >
        4096
    )
      throw new Error('Empty or oversized release section.');
  }
  return entries;
}

export function section(entries, version) {
  const entry = entries.get(version);
  if (!entry || entry.draft)
    throw new Error('The tag needs an approved changelog section.');
  const { date, bullets } = entry;
  return { version, date, bullets };
}

export function notesMarkdown({ bullets }) {
  // Code fences and Markdown autolinks must not reinterpret the signed text.
  return bullets
    .map((bullet) => '- ' + bullet.replace(/[!-/:-@[-\x60{-~]/g, '\\$&'))
    .join('\n');
}

export function withHistory(fields, entries, prior) {
  if (
    (!prior && fields.version !== '1.0.0') ||
    (prior && compare(fields.version, prior.version) <= 0)
  )
    throw new Error('First release must be 1.0.0; successors must increase.');
  const notes = [section(entries, fields.version)];
  for (const earlier of prior?.notes ?? []) {
    const original = section(entries, earlier.version);
    assert.deepEqual(original, earlier, 'Published notes were changed.');
    notes.push(original);
  }
  const manifest = {
    ...fields,
    notes,
    omittedThrough: prior?.omittedThrough ?? null,
  };
  while (
    notes.length > 20 ||
    Buffer.byteLength(JSON.stringify(manifest)) > 64 * 1024
  ) {
    if (notes.length < 2)
      throw new Error('Current metadata exceeds the signed feed limit.');
    manifest.omittedThrough = notes.pop().version;
  }
  return manifest;
}
