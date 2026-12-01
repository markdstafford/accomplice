import { deriveTheme } from './tokens/derive.ts';
import type { Palette } from './tokens/derive.ts';
import { themeVariables } from './tokens/variables.ts';

export { deriveTheme };
export type { Palette, Theme } from './tokens/derive.ts';

/** A malformed update leaves the previous scope untouched. */
export function applyPalette(scope: HTMLElement, palette: Palette): boolean {
  let variables;
  try {
    variables = themeVariables(deriveTheme(palette));
  } catch {
    return false;
  }
  for (const [property, value] of Object.entries(variables))
    scope.style.setProperty(property, value);
  return true;
}

/** Compatibility only: position the measured Mac live-row effect. */
export function positionRowEffect(
  element: HTMLElement,
  rect: Pick<DOMRectReadOnly, 'x' | 'y' | 'width' | 'height'>,
): void {
  Object.assign(element.style, {
    top: `${rect.y}px`,
    left: `${rect.x}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
}
