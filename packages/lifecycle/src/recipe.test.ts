import { expect, test } from 'vitest';
import { captureRecipe, outcomeInputBasis, recipeVersion } from './recipe.js';

test('outcome v2 quotes alias-free Markdown and fences missing slots and actor permissions', () => {
  const message = {
    materialRef: 'source-message:invented',
    observedVersion: 1,
    accessEpoch: 1,
  };
  const actor = {
    materialRef: 'participant-account-access:invented',
    observedVersion: 1,
    accessEpoch: 3,
  };
  const recipe = captureRecipe(
    [
      {
        kind: 'message',
        id: 'invented',
        at: 1,
        changedAt: 1,
        text: 'Confirmed ✅',
        actor: 'participant-invented',
        actorKind: 'person',
        support: [message, actor],
      },
    ],
    [],
    '[Private name](accomplice://accounts/opaque) approved **launch**',
  );
  expect(recipeVersion).toBe(2);
  expect(recipe.prompt).toContain('Confirmed ✅');
  expect(recipe.prompt).toContain('approved **launch**');
  expect(recipe.prompt).not.toContain('Private name');
  expect(recipe.prompt).not.toContain('accomplice://');
  expect(outcomeInputBasis([], recipe.support)).not.toEqual(
    outcomeInputBasis(['missing'], recipe.support),
  );
  expect(outcomeInputBasis([], recipe.support)).not.toEqual(
    outcomeInputBasis([], [message, { ...actor, accessEpoch: 4 }]),
  );
});
