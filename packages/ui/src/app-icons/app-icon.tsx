import check from './check.svg?raw';
import stack from './stack.svg?raw';
import { appIconHue, type Accent } from '../tokens/shipped.ts';

const drawings = { check, stack };
export type AppIconName = keyof typeof drawings;

/** A small picture of the Dock icon. The Mac shell draws from the same files. */
export function AppIconPicture({
  icon,
  accent,
}: {
  icon: AppIconName;
  accent: Accent;
}) {
  return (
    <span
      className="ac-ui-app-icon"
      aria-hidden="true"
      dangerouslySetInnerHTML={{
        __html: drawings[icon].replaceAll(
          appIconHue('mauve'),
          appIconHue(accent),
        ),
      }}
    />
  );
}
