import * as Dialog from '@radix-ui/react-dialog';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, FocusEvent, ReactNode, RefObject } from 'react';
import { ratio } from '../tokens/contrast.ts';
import { pairings } from '../tokens/pairings.ts';
import { accentNames, schemes, shippedTheme } from '../tokens/shipped.ts';
import type { Accent, Scheme } from '../tokens/shipped.ts';
import { themeVariables } from '../tokens/variables.ts';
import {
  Button,
  MarkdownBlock,
  MarkdownBody,
  MarkdownEmoji,
  MarkdownEmojiPicture,
  MarkdownHeading,
  MarkdownLink,
  MarkdownMention,
  MarkdownTaskItem,
  MarkdownTaskState,
  MarkdownTaskWording,
  MotionControls,
  OverlayScope,
  PreviewMessage,
  PreviewPane,
} from '../index.ts';
import type {
  RowMotionPlayback,
  RowMotionSpeed,
  RowMotionStyle,
} from '../index.ts';
import { ComponentGallery } from './component-gallery.tsx';
import { PreviewToast, type PreviewToastKind } from './preview-toast.tsx';
import {
  changeMotion,
  initialMotion,
  motionActions,
  MotionSpecimen,
} from './motion-specimen.tsx';
import { FirstRunSpecimen } from './first-run-specimen.tsx';
import { SettingsSpecimen } from './settings-specimen.tsx';
import { GroupedViewsSpecimen } from './grouped-views-specimen.tsx';
import { ShellSpecimen } from './shell-specimen.tsx';
import '../../styles/components.css';
import './lab.css';

const motionQuery = '(prefers-reduced-motion: reduce)';
const readMotion = () => window.matchMedia(motionQuery).matches;
function subscribeMotion(update: () => void) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
}

const typeTokens = [
  'caption',
  'small',
  'compact',
  'regular',
  'heading',
  'title',
  'base',
] as const;
const radiusTokens = ['control', 'row', 'panel', 'full'] as const;
const sizeTokens = [
  'control',
  'row',
  'toolbar',
  'column',
  'chat-column',
] as const;
const spaceTokens = [1, 2, 3, 4, 5, 6] as const;
const typeVariable = (token: string) =>
  token === 'base' ? '--ui-base-size' : `--text-ui-${token}`;
const spaceVariable = (token: number) => `--spacing-ui-${token}`;
const radiusVariable = (token: string) => `--radius-ui-${token}`;
const sizeVariable = (token: string) => `--ui-${token}-size`;
const specimenVariables = [
  ...typeTokens.map(typeVariable),
  ...spaceTokens.map(spaceVariable),
  ...radiusTokens.map(radiusVariable),
  ...sizeTokens.map(sizeVariable),
];
type Density = 'compact' | 'regular';
const displayRatio = (value: number) =>
  (Math.floor(value * 100) / 100).toFixed(2);

function AccentPicker({
  accent,
  choose,
}: {
  accent: Accent;
  choose: (value: Accent) => void;
}) {
  const [open, setOpen] = useState(false);
  const group = useId();
  const selected = useRef<HTMLInputElement>(null);
  return (
    <div className="ui-lab-picker">
      <Dialog.Root open={open} onOpenChange={setOpen} modal={false}>
        <Dialog.Trigger className="ui-lab-button">
          Accent: <span className="ui-lab-hue">{accent}</span>
        </Dialog.Trigger>
        <Dialog.Content
          className="ui-lab-picker-content"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            selected.current?.focus();
          }}
        >
          <Dialog.Title>Preview accent</Dialog.Title>
          <Dialog.Description>
            Choose a hue for both previews.
          </Dialog.Description>
          <div className="ui-lab-hues">
            {accentNames.map((hue) => (
              <label key={hue} className="ui-lab-hue">
                <input
                  type="radio"
                  name={group}
                  value={hue}
                  checked={hue === accent}
                  ref={hue === accent ? selected : undefined}
                  onChange={() => choose(hue)}
                />
                {hue}
              </label>
            ))}
          </div>
          <Dialog.Close className="ui-lab-button">Done</Dialog.Close>
        </Dialog.Content>
      </Dialog.Root>
    </div>
  );
}

function Preview({
  scheme,
  accent,
  density,
  target,
  scroller,
  toast,
  showToast,
  dismissToast,
  motion,
  reducedMotion,
}: {
  scheme: Scheme;
  accent: Accent;
  density: Density;
  target: HTMLElement | null;
  scroller: RefObject<HTMLDivElement | null>;
  toast: { id: number; kind: PreviewToastKind } | undefined;
  showToast: (kind: PreviewToastKind) => void;
  dismissToast: (id: number) => void;
  motion: ReactNode;
  reducedMotion: boolean;
}) {
  const heading = useId();
  const scope = useRef<HTMLElement>(null);
  const theme = useMemo(() => shippedTheme(scheme, accent), [scheme, accent]);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const [specimens, setSpecimens] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    if (!scope.current) return;
    const style = getComputedStyle(scope.current);
    setSpecimens(
      Object.fromEntries(
        specimenVariables.map((variable) => [
          variable,
          style.getPropertyValue(variable).trim(),
        ]),
      ),
    );
  }, [density]);
  const value = (variable: string) =>
    specimens[variable] ? ` · ${specimens[variable]}` : '';

  return (
    <section
      ref={scope}
      className="ui-lab-preview"
      data-ui-theme={scheme}
      data-preview={scheme}
      style={themeVariables(theme) as CSSProperties}
      aria-labelledby={heading}
    >
      <h2 id={heading}>
        {scheme === 'light' ? 'Light · Latte' : 'Dark · Macchiato'}
      </h2>
      {motion}
      <div ref={setContent} data-preview-content>
        <OverlayScope target={target}>
          <ComponentGallery
            showToast={() => showToast('saved')}
            showLiveToast={() => showToast('live-view')}
            scheme={scheme}
          />
          <MarkdownSpecimen scheme={scheme} />
          <GroupedViewsSpecimen scheme={scheme} />
          <SettingsSpecimen scheme={scheme} accent={accent} density={density} />
          <FirstRunSpecimen
            scheme={scheme}
            accent={accent}
            density={density}
            reducedMotion={reducedMotion}
          />
          {toast && content && (
            <PreviewToast
              key={toast.id}
              id={toast.id}
              kind={toast.kind}
              preview={content}
              scroller={scroller}
              dismiss={dismissToast}
            />
          )}
        </OverlayScope>
        <h3>Color roles and ratios</h3>
        <table className="ui-lab-pairs" aria-label="Contrast pairings">
          <thead>
            <tr>
              <th scope="col">Pairing</th>
              <th scope="col">Ratio</th>
              <th scope="col">Target</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {pairings.map(({ foreground, background, minimum }) => {
              const measured = ratio(
                theme.colors[foreground],
                theme.colors[background],
              );
              return (
                <tr key={`${foreground}/${background}/${minimum}`}>
                  <td>
                    <span
                      className="ui-lab-swatch"
                      style={
                        {
                          '--swatch-bg': `var(--color-${background})`,
                          '--swatch-fg': `var(--color-${foreground})`,
                        } as CSSProperties
                      }
                      aria-hidden="true"
                    >
                      {minimum === 3 ? (
                        <span
                          className={`ui-lab-mark ui-lab-mark-${foreground}`}
                        />
                      ) : (
                        'Aa'
                      )}
                    </span>
                    <span>
                      {foreground} on {background}
                    </span>
                  </td>
                  <td>{displayRatio(measured)}:1</td>
                  <td>{minimum}:1</td>
                  <td>{measured >= minimum ? 'Pass' : 'Fail'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <h3>Decorative roles</h3>
        <p className="ui-lab-muted">No standalone contrast targets.</p>
        <div className="ui-lab-decorations">
          <div className="ui-lab-overlay-sample">
            Overlay:{' '}
            {theme.overlay === 'edge'
              ? 'decorative edge and light shadow'
              : 'lighter surface and soft shadow'}
          </div>
          <p className="ui-lab-divider-sample">Table divider</p>
          <p className="ui-lab-scrim-sample">
            <span>Scrim</span>
          </p>
        </div>
        <h3>Type scale</h3>
        <ul className="ui-lab-specimens">
          {typeTokens.map((token) => (
            <li key={token} style={{ fontSize: `var(${typeVariable(token)})` }}>
              {token}
              {value(typeVariable(token))} · Item 123
            </li>
          ))}
          <li className="ui-lab-muted">Muted · Item 123</li>
          <li>
            <code>Code · const item = 123;</code>
          </li>
        </ul>
        <h3>Spacing, radius, and sizes</h3>
        <ul className="ui-lab-specimens">
          {spaceTokens.map((token) => (
            <li key={token}>
              <span
                aria-hidden="true"
                className="ui-lab-space"
                style={{ width: `var(${spaceVariable(token)})` }}
              />{' '}
              Space {token}
              {value(spaceVariable(token))}
            </li>
          ))}
          {radiusTokens.map((token) => (
            <li key={token}>
              <span
                aria-hidden="true"
                className="ui-lab-radius"
                style={{ borderRadius: `var(${radiusVariable(token)})` }}
              />{' '}
              Radius: {token}
              {value(radiusVariable(token))}
            </li>
          ))}
          {sizeTokens.map((token) => (
            <li key={token}>
              <span
                aria-hidden="true"
                className={
                  token.endsWith('column')
                    ? 'ui-lab-size ui-lab-size-column'
                    : 'ui-lab-size'
                }
                style={
                  {
                    '--specimen-size': `var(${sizeVariable(token)})`,
                  } as CSSProperties
                }
              />{' '}
              Size: {token.replace('-', ' ')}
              {value(sizeVariable(token))}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function revealKeyboardFocus({
  currentTarget: scroller,
  target,
}: FocusEvent<HTMLDivElement>) {
  if (
    target === scroller ||
    !(target instanceof HTMLElement) ||
    !scroller.contains(target) ||
    scroller.scrollWidth <= scroller.clientWidth ||
    !target.matches(':focus-visible')
  )
    return;

  // Native Tab scroll can leave a partially visible control at the far edge
  // of a horizontal scroller. Reveal the control and its ring when they fit.
  const control = target.getBoundingClientRect();
  const left = scroller.getBoundingClientRect().left + scroller.clientLeft;
  const right = left + scroller.clientWidth;
  const margin = parseFloat(getComputedStyle(target).scrollMarginLeft) || 0;
  if (control.left - margin < left)
    scroller.scrollLeft += control.left - margin - left;
  else if (control.right + margin > right)
    scroller.scrollLeft += control.right + margin - right;
}

function ShellReference() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <details className="ui-lab-shell-reference">
      <summary>Full-size shell (1280 × 800)</summary>
      <div data-ui-theme="light" data-ui-density="compact">
        <div
          className="ui-lab-shell-reference-scroll"
          role="region"
          aria-label="Full-size compact shell"
          tabIndex={0}
          onFocus={revealKeyboardFocus}
        >
          <OverlayScope target={target}>
            <ShellSpecimen mode="in-place" scheme="light" reference />
          </OverlayScope>
        </div>
        <div ref={setTarget} />
      </div>
    </details>
  );
}

export function DesignLab({
  close,
  headingRef,
}: {
  close?: () => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  const [accent, setAccent] = useState<Accent>('mauve');
  const [density, setDensity] = useState<Density>('compact');
  const [reduce, setReduce] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const [lightTarget, setLightTarget] = useState<HTMLDivElement | null>(null);
  const [darkTarget, setDarkTarget] = useState<HTMLDivElement | null>(null);
  const toastSequence = useRef(0);
  const [toast, setToast] = useState<{
    scheme: Scheme;
    id: number;
    kind: PreviewToastKind;
  }>();
  const dismissToast = useCallback((id: number) => {
    setToast((current) => (current?.id === id ? undefined : current));
  }, []);
  const [motion, setMotion] = useState(initialMotion);
  const [style, setStyle] = useState<RowMotionStyle>('slide');
  const [speeds, setSpeeds] = useState<
    Record<Exclude<RowMotionStyle, 'calm'>, RowMotionSpeed>
  >({
    slide: 'normal',
    lift: 'normal',
    crossfade: 'normal',
  });
  const [motionTarget, setMotionTarget] = useState<HTMLDivElement | null>(null);
  const systemReduced = useSyncExternalStore(
    subscribeMotion,
    readMotion,
    () => false,
  );
  const choice: RowMotionPlayback =
    style === 'calm' ? { style } : { style, speed: speeds[style] };
  const reduced = systemReduced || reduce;
  const portalThemes = useMemo(
    () =>
      schemes.map(
        (scheme) =>
          themeVariables(shippedTheme(scheme, accent)) as CSSProperties,
      ),
    [accent],
  );
  return (
    <main
      className="ui-lab"
      data-ui-theme="system"
      data-ui-density={density}
      data-reduced-motion={systemReduced || reduce}
    >
      <header>
        <div className="ui-lab-toolbar">
          <h1 tabIndex={-1} ref={headingRef}>
            Design lab
          </h1>
          {close && (
            <button type="button" className="ui-lab-button" onClick={close}>
              Close lab
            </button>
          )}
        </div>
        <div className="ui-lab-controls">
          <label>
            Density{' '}
            <select
              className="ui-lab-button"
              value={density}
              onChange={(event) =>
                setDensity(
                  event.currentTarget.value === 'regular'
                    ? 'regular'
                    : 'compact',
                )
              }
            >
              <option value="compact">Compact</option>
              <option value="regular">Regular</option>
            </select>
          </label>
          <AccentPicker accent={accent} choose={setAccent} />
          <label className="ui-lab-motion-toggle">
            <input
              type="checkbox"
              checked={systemReduced || reduce}
              disabled={systemReduced}
              onChange={(event) => setReduce(event.currentTarget.checked)}
            />
            Reduced motion{systemReduced && ' · enforced by system'}
          </label>
        </div>
        <div className="ui-lab-motion-demo">
          <OverlayScope target={motionTarget}>
            <MotionControls
              choice={choice}
              choose={setStyle}
              chooseSpeed={(speed) => {
                if (style !== 'calm') setSpeeds({ ...speeds, [style]: speed });
              }}
            />
            <div ref={setMotionTarget} />
          </OverlayScope>
          <div className="ui-lab-motion-actions">
            {motionActions.map((action) => (
              <Button
                key={action}
                variant="secondary"
                onClick={() =>
                  setMotion((state) => changeMotion(state, action))
                }
              >
                {action}
              </Button>
            ))}
          </div>
        </div>
      </header>
      <div
        ref={scroller}
        className="ui-lab-scroll"
        onFocus={revealKeyboardFocus}
        role="region"
        aria-label="Light and dark comparison"
        tabIndex={0}
      >
        <div className="ui-lab-columns">
          {schemes.map((scheme) => (
            <Preview
              key={scheme}
              scheme={scheme}
              accent={accent}
              density={density}
              target={scheme === 'light' ? lightTarget : darkTarget}
              scroller={scroller}
              toast={toast?.scheme === scheme ? toast : undefined}
              showToast={(kind) =>
                setToast({ scheme, id: ++toastSequence.current, kind })
              }
              dismissToast={dismissToast}
              reducedMotion={reduced}
              motion={
                <MotionSpecimen
                  commit={motion}
                  playback={reduced ? { style: 'calm' } : choice}
                  layout={density}
                  preferenceKey={JSON.stringify([
                    choice,
                    systemReduced,
                    reduce,
                  ])}
                />
              }
            />
          ))}
        </div>
      </div>
      <ShellReference />
      {schemes.map((scheme, index) => (
        <div
          key={scheme}
          ref={scheme === 'light' ? setLightTarget : setDarkTarget}
          data-overlay-scope={scheme}
          data-ui-theme={scheme}
          style={portalThemes[index]}
        />
      ))}
    </main>
  );
}

const emojiLabArtwork = [
  'image/png:iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFElEQVR4nGPQLZj+nxjMMKqQvgoBpS3b7aJXz9IAAAAASUVORK5CYII=',
  'image/gif:R0lGODlhAQABAIAAACaTaO6ZPyH/C05FVFNDQVBFMi4wAwEAAAAh+QQAMgAAACwAAAAAAQABAAACAkQBACH5BAAyAAAALAAAAAABAAEAAAICTAEAOw==',
  'image/gif:R0lGODlhAQABAIAAACaTaO6ZPyH5BAAyAAAALAAAAAABAAEAAAICRAEAOw==',
  'image/png:iVBORw0KGgoAAAANSUhEUgAAABoAAAAICAYAAADnVO9eAAAAF0lEQVR4nGPQLZj+nx6YYdSiUYuGr0UAmyPJgG4JU1MAAAAASUVORK5CYII=',
  'image/png:iVBORw0KGgoAAAANSUhEUgAAAAgAAAAaCAYAAACKER0bAAAAGElEQVR4nGPQLZj+Hx9mGFUwqmBUAekKALEVyYAQKrZaAAAAAElFTkSuQmCC',
];
function EmojiLab() {
  const [objects, setObjects] = useState<string[]>([]);
  useEffect(() => {
    const next = emojiLabArtwork.map((item) => {
      const [type, bytes] = item.split(':');
      return URL.createObjectURL(
        new Blob(
          [Uint8Array.from(atob(bytes!), (value) => value.charCodeAt(0))],
          { type: type! },
        ),
      );
    });
    setObjects(next);
    return () => next.forEach(URL.revokeObjectURL);
  }, []);
  const slot = (index: number, still?: number) => {
    const original = objects[index];
    return original
      ? {
          status: 'ready' as const,
          original,
          ...(still !== undefined && { still: objects[still]! }),
        }
      : { status: 'pending' as const };
  };
  return (
    <p>
      Still <MarkdownEmojiPicture shortcode=":rehearsed:" slot={slot(0)} />{' '}
      Animated <MarkdownEmojiPicture shortcode=":waving:" slot={slot(1, 2)} />{' '}
      Pending{' '}
      <MarkdownEmojiPicture shortcode=":queued:" slot={{ status: 'pending' }} />{' '}
      Fallback{' '}
      <MarkdownEmojiPicture shortcode=":absent:" slot={{ status: 'text' }} />{' '}
      Wide <MarkdownEmojiPicture shortcode=":banner:" slot={slot(3)} /> Tall{' '}
      <MarkdownEmojiPicture shortcode=":tower:" slot={slot(4)} />
    </p>
  );
}

function MarkdownSpecimen({ scheme }: { scheme: Scheme }) {
  return (
    <PreviewPane aria-label={`Read-only Markdown specimen (${scheme})`}>
      <h3>Release rehearsal</h3>
      <PreviewMessage author="Mira" at={Date.UTC(2026, 11, 22, 15)}>
        <MarkdownBody>
          <MarkdownHeading level={2}>Before the rehearsal</MarkdownHeading>
          <p>
            Thanks, <MarkdownMention>@Avery</MarkdownMention>.{' '}
            <MarkdownEmoji>🎉</MarkdownEmoji>{' '}
            <MarkdownEmoji shortcode>:party_parrot:</MarkdownEmoji>
          </p>
          <EmojiLab />
          <blockquote>
            Keep the <code>dry-run</code> flag enabled.
            <br />
            Post the result here.
          </blockquote>
          <ul role="list">
            <MarkdownTaskItem>
              <MarkdownTaskState checked label="Stage the test data" />
              <MarkdownTaskWording>Stage the test data</MarkdownTaskWording>
              <ul role="list">
                <MarkdownTaskItem>
                  <MarkdownTaskState checked={false} label="Check the retry" />
                  Check the retry
                </MarkdownTaskItem>
              </ul>
            </MarkdownTaskItem>
          </ul>
          <MarkdownBlock kind="code">
            <pre>
              <code>{'rehearse --dry-run\n  verify fixtures'}</code>
            </pre>
          </MarkdownBlock>
        </MarkdownBody>
      </PreviewMessage>
      <PreviewMessage author="Avery" at={Date.UTC(2026, 11, 22, 16)}>
        <MarkdownBody>
          <p>
            <MarkdownLink
              destination="https://example.test/rehearsal"
              label="Dry-run notes"
              onOpen={() => {}}
            >
              <code>Dry-run</code> notes
            </MarkdownLink>{' '}
            and a <del>draft</del> sketch:
          </p>
          <p>Diagram of the rehearsal steps</p>
          <MarkdownBlock kind="table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Run</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Dry run</td>
                  <td>Ready</td>
                </tr>
              </tbody>
            </table>
          </MarkdownBlock>
          <p>Message shortened.</p>
        </MarkdownBody>
      </PreviewMessage>
    </PreviewPane>
  );
}
