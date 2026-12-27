import type { Recipe } from './tasks.js';

export const claudeRuntime = { code: '2.1.328', sdk: '0.3.346' } as const;
export const claudeCandidate = 'claude-haiku-5-5';

/** What a Claude session proved about itself before any prompt was sent. */
export type RuntimeCheck = {
  identity: string;
  label: string;
  models: string[];
  code: string;
  sdk: string;
  isolation: boolean;
  sameContext: boolean;
  recipes: Partial<Record<Recipe, { completion: number; context: number }>>;
};
/** The session a call expects to find. */
export type ClaudeBinding = {
  revision: number;
  identity: string;
  label: string;
  model: string;
  code: string;
  sdk: string;
};
export function sameRuntime(
  binding: ClaudeBinding,
  check: RuntimeCheck | null | undefined,
) {
  return (
    !!check &&
    binding.identity === check.identity &&
    binding.code === check.code &&
    binding.sdk === check.sdk &&
    check.models.includes(binding.model)
  );
}
