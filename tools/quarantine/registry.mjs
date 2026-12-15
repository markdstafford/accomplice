import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function registry(
  root,
  today = new Date().toISOString().slice(0, 10),
  onExpired,
) {
  const path = join(root, 'quarantine.json');
  if (!existsSync(path)) return [];
  const entries = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(entries))
    throw new Error('Expected a quarantine list in ' + path);
  const seen = new Set();
  for (const { file, name, issue, until } of entries) {
    const key = JSON.stringify([file, name]);
    if (
      !/^src\/(?:[\w.-]+\/)*[\w.-]+\.test\.tsx?$/.test(file) ||
      file.includes('..') ||
      typeof name !== 'string' ||
      !name.trim() ||
      !Number.isSafeInteger(issue) ||
      issue < 1 ||
      !/^\d{4}-\d\d-\d\d$/.test(until) ||
      new Date(until).toISOString().slice(0, 10) !== until ||
      seen.has(key)
    )
      throw new Error(
        'Invalid or duplicate quarantine in ' + path + ': ' + key,
      );
    seen.add(key);
  }
  return entries.filter((entry) => {
    if (entry.until > today) return true;
    onExpired?.(entry);
    return false;
  });
}
