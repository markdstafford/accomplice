import { deriveTheme } from './tokens/derive.ts';
import type { Palette } from './tokens/derive.ts';
import { themeVariables } from './tokens/variables.ts';

export {
  RowGroup,
  TriageViewTag,
  TriagePanel,
  TriageCompletion,
  TriageActions,
} from './components/triage.tsx';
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

export {
  MotionControls,
  motionStyles,
  motionSpeeds,
} from './components/motion-controls.tsx';
export type {
  RowMotionPlayback,
  RowMotionStyle,
  RowMotionSpeed,
} from './components/motion-controls.tsx';
export { useRowEffects } from './components/row-effects.ts';

export {
  Button,
  IconButton,
  Spinner,
  UndoMarker,
} from './components/buttons.tsx';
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
  DetailEntry,
  DetailLine,
  DetailList,
  DetailListItem,
  ListOption,
  RowPlaceLabel,
  NavItem,
  Panel,
  ProgressBar,
  Row,
  SectionLabel,
  SelectValue,
  Skeleton,
  StatePane,
  Tag,
} from './components/display.tsx';
export type { Tone } from './components/display.tsx';
export { FormRow, SecretField, TextField } from './components/fields.tsx';
export { Icon, KeyCap, Keys, spokenKeys } from './components/keys.tsx';
export type { KeyHint } from './components/keys.tsx';
export { ContextMenu, Menu, Select } from './components/menus.tsx';
export type { MenuItem, MenuOption } from './components/menus.tsx';
export {
  Dialog,
  OverlayScope,
  restoreFocusWithoutTooltip,
  HoverPopover,
  Popover,
  PopoverBody,
  PopoverFooter,
  PopoverSection,
  PopoverStatus,
  type HoverPopoverMode,
  Tooltip,
} from './components/overlays.tsx';
export type { OverlayProps } from './components/overlays.tsx';
export { Toast, ToastStack } from './components/toast.tsx';
export type { Notice } from './components/toast.tsx';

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

export { AppIconPicture } from './app-icons/app-icon.tsx';

export {
  SettingsPage,
  SettingsActions,
  SettingsHeading,
  SettingsControl,
  SettingsField,
  SettingsTextField,
  ChoiceField,
  CheckField,
  FieldNote,
  DataTable,
  Checklist,
  ChecklistStep,
  CodeExcerpt,
} from './components/settings.tsx';
export type {
  FieldFeedback,
  SetupSectionState,
} from './components/settings.tsx';
export { ThemeScope, accentNames } from './tokens/theme-scope.tsx';
export { Confirmation } from './components/overlays.tsx';
export { AnchoredInspector } from './components/overlays.tsx';
export {
  ConversationTimeline,
  TimelineAvatar,
  timelineHue,
  timelineFormat,
  timelineRows,
  nextTimelineDay,
  type TimelinePreferences,
  type TimelineMessage,
  type TimelineAction,
} from './components/conversation-timeline.tsx';

export {
  ShortcutGroup,
  ShortcutRow,
  ShortcutControls,
} from './components/shortcuts.tsx';

export {
  ActionFailure,
  FeedbackSlot,
  FeedbackSurface,
  firstFeedbackSlot,
  PreviewHeader,
  ConversationHeader,
  syncConversationHeader,
  conversationViewport,
  type ConversationFact,
  PreviewMessage,
  PreviewProperties,
  ViewChips,
  ViewSwitcher,
  fittingChips,
  ViewSettingsPanel,
  ViewSettingLink,
  ViewSettingRow,
  viewIcons,
} from './components/live-view.tsx';

export { SearchSelect, Typeahead } from './components/typeahead.tsx';
export { AppearancePreview } from './components/appearance-preview.tsx';
export { ConversationSample } from './components/conversation-sample.tsx';

export {
  MarkdownBlock,
  MarkdownBody,
  MarkdownEmoji,
  MarkdownEmojiPicture,
  type EmojiSlot,
  MarkdownHeading,
  MarkdownLink,
  MarkdownMention,
  MarkdownTaskItem,
  MarkdownTaskState,
  MarkdownTaskWording,
  PlainMessageBody,
} from './components/markdown-body.tsx';
