import { readFileSync } from 'node:fs';

const name = process.argv[2];
const projects = JSON.parse(readFileSync(0, 'utf8'));
if (
  !name ||
  !Array.isArray(projects) ||
  !projects.every((project) => typeof project === 'string')
) {
  throw new Error(
    'Expected a project name and a JSON array from nx show projects.',
  );
}

console.log(projects.includes(name));
