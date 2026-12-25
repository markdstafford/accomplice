import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const source = new URL(
  '../../packages/store/src/installed-keychain-helper.m',
  import.meta.url,
);
const generationFile = new URL(
  './keychain-helper-generation.txt',
  import.meta.url,
);
export const helperHistoryPath = 'tools/mac/keychain-helper-history.json';
const historyFile = new URL('./keychain-helper-history.json', import.meta.url);
export const helperInApp = 'Contents/Resources/service/bin/keychain-helper';
export const helperIdentifier = (generation) =>
  'com.accomplice.service.keychain-helper.v' + generation;
export const validGeneration = (value) =>
  /^[1-9]\d*$/.test(value) &&
  Number.isSafeInteger(Number(value)) &&
  Number(value) <= 2147483647;

export function checkHelperHistory(
  previous = {},
  history = JSON.parse(readFileSync(historyFile, 'utf8')),
) {
  const generation = readFileSync(generationFile, 'utf8').trim();
  if (
    !validGeneration(generation) ||
    Object.entries(history).some(
      ([key, digest]) =>
        !validGeneration(key) || !/^[a-f0-9]{64}$/.test(digest),
    ) ||
    Object.entries(previous).some(([key, digest]) => history[key] !== digest) ||
    Object.keys(history).some((key) => Number(key) > Number(generation)) ||
    history[generation] !==
      createHash('sha256').update(readFileSync(source)).digest('hex')
  )
    throw new Error(
      'Installed Keychain helper changed; append a digest under a new generation.',
    );
  return Number(generation);
}

export function helperGeneration() {
  return checkHelperHistory();
}
