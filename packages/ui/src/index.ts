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

export { Button, IconButton, UndoMarker } from './components/buttons.tsx';
export type { ButtonVariant } from './components/buttons.tsx';
export {
  Checkbox,
  RadioGroup,
  SegmentedControl,
  Switch,
} from './components/choices.tsx';
export type { ChoiceOption } from './components/choices.tsx';
export {
  Badge,
  Banner,
  Card,
  Chip,
  ListOption,
  NavItem,
  Panel,
  Row,
  SectionLabel,
  SelectValue,
  Skeleton,
  StatePane,
  Tag,
} from './components/display.tsx';
export type { Tone } from './components/display.tsx';
export { FormRow, SecretField, TextField } from './components/fields.tsx';
export { Icon, KeyCap, Keys } from './components/keys.tsx';
export type { KeyHint } from './components/keys.tsx';
export { ContextMenu, Menu, Select } from './components/menus.tsx';
export type { MenuItem, MenuOption } from './components/menus.tsx';
export {
  Dialog,
  OverlayScope,
  Popover,
  Tooltip,
} from './components/overlays.tsx';
export type { OverlayProps } from './components/overlays.tsx';
export { Toast } from './components/toast.tsx';

export {
  CenterPane,
  clampWidth,
  EdgeZone,
  PaneFrame,
  PreviewPane,
  RowEffects,
  RowList,
  SearchPlaceholder,
  ShellContent,
  ShellCount,
  ShellFrame,
  shellGeometry,
  shellIcons,
  ShellIndicator,
  ShellStatus,
  ShellToolbar,
  Splitter,
  useShellWidth,
  ViewsColumn,
  ViewsRegion,
} from './components/shell.tsx';
