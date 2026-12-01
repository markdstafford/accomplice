import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { accentNames, shippedTheme, type Accent } from './shipped.ts';
import { themeVariables } from './variables.ts';

const query = '(prefers-color-scheme: dark)';
function subscribe(notify: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener('change', notify);
  return () => media?.removeEventListener('change', notify);
}
const systemDark = () => window.matchMedia?.(query).matches ?? false;

export { accentNames };

export function ThemeScope({
  mode,
  accent,
  font,
  density,
  reducedMotion,
  children,
}: {
  mode: 'system' | 'light' | 'dark';
  accent: Accent;
  font: 'system' | 'inter';
  density: 'compact' | 'regular';
  reducedMotion: boolean;
  children: ReactNode;
}) {
  const dark = useSyncExternalStore(subscribe, systemDark, () => false);
  const scheme = mode === 'system' ? (dark ? 'dark' : 'light') : mode;
  const scope = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const [property, value] of Object.entries(
      themeVariables(shippedTheme(scheme, accent)),
    ))
      scope.current?.style.setProperty(property, value);
  }, [accent, scheme]);
  return (
    <div
      ref={scope}
      className="ac-ui-theme-scope"
      data-ui-theme={scheme}
      data-ui-font={font}
      data-ui-density={density}
      data-reduced-motion={reducedMotion}
    >
      {children}
    </div>
  );
}
