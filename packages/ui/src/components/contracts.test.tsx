// @vitest-environment jsdom
import { Eye, Pin } from 'lucide-react';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  Button,
  ContextMenu,
  IconButton,
  Keys,
  spokenKeys,
  OverlayScope,
  Popover,
  PreviewHeader,
  PreviewPane,
  SecretField,
  SegmentedControl,
  Splitter,
  StatePane,
} from '../index.ts';
import { useMenuSurface } from './overlays.tsx';

let app: HTMLDivElement;
let target: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  app = document.createElement('div');
  target = document.createElement('div');
  document.body.append(app, target);
  root = createRoot(app);
});
afterEach(async () => {
  await act(async () => root.unmount());
  app.remove();
  target.remove();
  vi.unstubAllGlobals();
});

test('state pane keeps the primary action first and dispatches each action separately', async () => {
  const retry = vi.fn();
  const options = vi.fn();
  await act(async () =>
    root.render(
      <StatePane
        kind="error"
        title="Service down"
        detail="Your data is safe."
        action={{ label: 'Retry', onClick: retry }}
        secondaryAction={{ label: 'Options', onClick: options }}
      />,
    ),
  );
  const buttons = [...app.querySelectorAll('button')];
  expect(buttons.map((button) => button.textContent)).toEqual([
    'Retry',
    'Options',
  ]);
  await act(async () => buttons[0]!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(options).not.toHaveBeenCalled();
  await act(async () => buttons[1]!.click());
  expect(options).toHaveBeenCalledOnce();
});

test('blocked buttons do not submit or run their action; busy does not displace focus', async () => {
  const action = vi.fn();
  const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
  async function render(busy: boolean) {
    await act(async () =>
      root.render(
        <OverlayScope target={target}>
          <form onSubmit={submit}>
            <Button type="submit" busy={busy} onClick={action}>
              Save
            </Button>
            <Button variant="primary" disabled type="submit" onClick={action}>
              Disabled
            </Button>
            <Button aria-disabled type="submit" onClick={action}>
              Move
            </Button>
            <IconButton
              variant="primary"
              disabled
              icon={Eye}
              label="Preview"
              onClick={action}
            />
          </form>
        </OverlayScope>,
      ),
    );
  }
  await render(false);
  const [save, disabled, move, icon] = app.querySelectorAll('button');
  if (!save || !disabled || !move || !icon) throw new Error('Missing controls');
  await act(async () => save.click());
  expect(action).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(1);
  await act(async () => save.focus());
  await render(true);
  expect(document.activeElement).toBe(save);
  expect(save.getAttribute('aria-busy')).toBe('true');
  expect(move.getAttribute('aria-disabled')).toBe('true');
  await act(async () => move.focus());
  expect(document.activeElement).toBe(move);
  await act(async () => {
    save.click();
    disabled.click();
    move.click();
    icon.click();
  });
  expect(action).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(icon.disabled).toBe(false);
  expect(icon.getAttribute('aria-disabled')).toBe('true');
  await act(async () => icon.focus());
  expect(document.activeElement).toBe(icon);
  expect(target.querySelector('[role="tooltip"]')?.textContent).toBe('Preview');
});

test('scoped surfaces close tooltips, gate nested hover, and do not replay a stationary pointer', async () => {
  const nestedTarget = document.createElement('div');
  document.body.append(nestedTarget);
  function NestedSurface({ open }: { open: boolean }) {
    useMenuSurface(open);
    return null;
  }
  const render = (open: boolean, nested: boolean) =>
    act(async () =>
      root.render(
        <>
          <OverlayScope target={target}>
            <IconButton icon={Eye} label="Scoped tooltip" />
            <NestedSurface open={nested} />
            <Popover
              open={open}
              title="Sample settings"
              trigger={<Button>Settings</Button>}
            >
              <Button>First field</Button>
            </Popover>
          </OverlayScope>
          <OverlayScope target={nestedTarget}>
            <IconButton icon={Eye} label="Independent tooltip" />
          </OverlayScope>
        </>,
      ),
    );
  try {
    await render(false, false);
    const trigger = app.querySelector<HTMLElement>(
      '[aria-label="Scoped tooltip"]',
    )!;
    const independent = app.querySelector<HTMLElement>(
      '[aria-label="Independent tooltip"]',
    )!;
    const move = (node: HTMLElement) =>
      node.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerType: 'mouse',
        }),
      );
    const leave = (node: HTMLElement) =>
      node.dispatchEvent(
        new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }),
      );
    const tooltip = (portal: HTMLElement) =>
      portal.querySelector('[role="tooltip"]');
    await act(async () => move(trigger));
    expect(tooltip(target)?.textContent).toBe('Scoped tooltip');
    await render(true, true);
    expect(tooltip(target)).toBeNull();
    await render(true, false);
    await act(async () => {
      leave(trigger);
      move(trigger);
    });
    expect(tooltip(target)).toBeNull();
    await act(async () => move(independent));
    expect(tooltip(nestedTarget)?.textContent).toBe('Independent tooltip');
    await render(false, false);
    await act(async () => move(trigger));
    expect(tooltip(target)).toBeNull();
    await act(async () => {
      leave(trigger);
      move(trigger);
    });
    expect(tooltip(target)?.textContent).toBe('Scoped tooltip');
  } finally {
    nestedTarget.remove();
  }
});

test.each(['leave', 'Escape', 'blur'] as const)(
  'a tooltip still waiting to draw is canceled by %s',
  async (reason) => {
    await act(async () =>
      root.render(
        <OverlayScope target={target}>
          <IconButton icon={Eye} label="Late tooltip" disabled />
        </OverlayScope>,
      ),
    );
    const trigger = app.querySelector('button')!;
    const pointer = (type: string) =>
      trigger.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }),
      );
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    const cancel = {
      leave: () => pointer('pointerout'),
      Escape: () => document.body.dispatchEvent(escape),
      blur: () => window.dispatchEvent(new Event('blur')),
    }[reason];
    const tooltip = () => target.querySelector('[role="tooltip"]');
    // One act: React has not drawn the tooltip when the second event arrives.
    await act(async () => {
      pointer('pointermove');
      cancel();
    });
    expect(tooltip()).toBeNull();
    // Nothing was showing, so Escape still belongs to the surface behind it.
    expect(escape.defaultPrevented).toBe(false);

    // The next visit opens as usual, and leaving a drawn tooltip keeps it
    // open so the pointer can move onto it.
    await act(async () => pointer('pointerout'));
    await act(async () => pointer('pointermove'));
    expect(tooltip()?.textContent).toBe('Late tooltip');
    await act(async () => pointer('pointerout'));
    expect(tooltip()?.textContent).toBe('Late tooltip');
  },
);

test('the preview observes unrounded border-box width and restores only removed focus for the same item', async () => {
  let observe: (width: number) => void = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private previewObserver = false;
      constructor(private callback: ResizeObserverCallback) {}
      observe(node: Element) {
        if (!node.classList.contains('ac-ui-preview-pane')) return;
        this.previewObserver = true;
        observe = (inlineSize) =>
          this.callback(
            [
              { borderBoxSize: [{ inlineSize }] },
            ] as unknown as ResizeObserverEntry[],
            this as unknown as ResizeObserver,
          );
      }
      unobserve() {}
      disconnect() {
        if (this.previewObserver) disconnect();
      }
    },
  );
  const bounds = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  const activate = vi.fn();
  const render = (owner: string) =>
    act(async () =>
      root.render(
        <OverlayScope target={target}>
          <Button>Outside</Button>
          <PreviewPane>
            <PreviewHeader
              actions={
                <IconButton label="Done" icon={Pin} onClick={activate} />
              }
              overflow={{ focusOwner: owner, items: [] }}
            >
              Place
            </PreviewHeader>
          </PreviewPane>
        </OverlayScope>,
      ),
    );
  try {
    await render('item-a');
    const action = () =>
      app.querySelector<HTMLButtonElement>('[aria-label="Done"]');
    const more = app.querySelector<HTMLButtonElement>(
      '[aria-label="More actions"]',
    )!;
    await act(async () => action()!.focus());
    await act(async () => observe(399.99));
    expect(action()).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(target.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => observe(401));
    expect(action()).not.toBeNull();
    expect(document.activeElement).toBe(more);
    const outside = app.querySelector('button')!;
    await act(async () => {
      action()!.focus();
      observe(399);
      outside.focus();
    });
    expect(document.activeElement).toBe(outside);
    await act(async () => observe(400));
    await act(async () => {
      action()!.focus();
      observe(399);
      root.render(null);
    });
    expect(more.isConnected).toBe(false);
    expect(document.activeElement).toBe(document.body);
    expect(activate).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  } finally {
    bounds.mockRestore();
  }
});

test('switching View settings placement leaves the draft and its focus mounted', async () => {
  const boundary = document.createElement('div');
  target.append(boundary);
  const render = (pane: HTMLDivElement | null) =>
    act(async () =>
      root.render(
        <OverlayScope target={target}>
          <Popover
            open
            width="view-settings"
            title="View settings"
            trigger={<Button>More</Button>}
            boundary={pane}
          >
            <input aria-label="Search properties" />
          </Popover>
        </OverlayScope>,
      ),
    );
  await render(boundary);
  const panel = target.querySelector('[role="dialog"]')!;
  const input = panel.querySelector('input')!;
  await act(async () => {
    input.value = 'draft';
    input.focus();
  });
  for (const anchor of [null, boundary]) {
    await render(anchor);
    expect(target.querySelector('[role="dialog"]')).toBe(panel);
    expect(panel.hasAttribute('data-pane-bounded')).toBe(!!anchor);
    expect(panel.querySelector('input')).toBe(input);
    expect(input.value).toBe('draft');
    expect(document.activeElement).toBe(input);
  }
});

test('the icon hint is not a binding; shortcut metadata is explicit', async () => {
  const onPressedChange = vi.fn();
  const hint = { kind: 'key', keys: ['E'] } as const;
  await act(async () =>
    root.render(
      <OverlayScope target={target}>
        <IconButton
          icon={Pin}
          label="Pin sample"
          pressed={false}
          onPressedChange={onPressedChange}
          hint={hint}
        />
        <IconButton icon={Pin} label="Another action" shortcut="Meta+K" />
      </OverlayScope>,
    ),
  );
  const [pin, other] = app.querySelectorAll('button');
  expect(pin?.getAttribute('aria-keyshortcuts')).toBeNull();
  expect(other?.getAttribute('aria-keyshortcuts')).toBe('Meta+K');
  await act(async () => pin?.click());
  expect(onPressedChange).toHaveBeenCalledWith(true);
});

test.each(['disabled', 'busy'] as const)(
  'a %s icon toggle stays focusable and does not change its pressed state',
  async (unavailable) => {
    const change = vi.fn();
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
    await act(async () =>
      root.render(
        <OverlayScope target={target}>
          <form onSubmit={submit}>
            <IconButton
              {...{ [unavailable]: true }}
              icon={Pin}
              label="Pin sample"
              pressed
              onPressedChange={change}
            />
          </form>
        </OverlayScope>,
      ),
    );
    const button = app.querySelector('button')!;
    await act(async () => button.focus());
    expect(document.activeElement).toBe(button);
    expect(target.querySelector('[role="tooltip"]')?.textContent).toBe(
      'Pin sample',
    );
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe(
      unavailable === 'busy' ? 'true' : null,
    );
    await act(async () => button.click());
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(change).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  },
);

test('changing a segment keeps exactly one enabled choice selected', async () => {
  const options = [
    { value: 'birch', label: 'Birch' },
    { value: 'cedar', label: 'Cedar' },
    { value: 'juniper', label: 'Juniper', disabled: true },
  ];
  const change = vi.fn();
  function Example() {
    const [value, setValue] = useState('birch');
    return (
      <SegmentedControl
        label="Tree"
        options={options}
        value={value}
        onValueChange={(next) => {
          change(next);
          setValue(next);
        }}
      />
    );
  }
  await act(async () => root.render(<Example />));
  const group = app.querySelector('[role="radiogroup"][aria-label="Tree"]')!;
  const [birch, cedar, juniper] =
    group.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  const chosen = () =>
    Array.from(group.querySelectorAll('[aria-checked="true"]'));
  expect(chosen()).toEqual([birch]);
  await act(async () => juniper?.click());
  expect(chosen()).toEqual([birch]);
  await act(async () => cedar?.click());
  expect(chosen()).toEqual([cedar]);
  expect(cedar?.getAttribute('data-state')).toBe('on');
  expect(birch?.getAttribute('data-state')).toBe('off');
  await act(async () => cedar?.click());
  expect(chosen()).toEqual([cedar]);
  expect(change.mock.calls).toEqual([['cedar']]);
});

test('revealing a secret preserves the uncontrolled node and never copies its value into feedback', async () => {
  const sentinel = 'synthetic-secret-for-test';
  await act(async () =>
    root.render(
      <OverlayScope target={target}>
        <SecretField
          label="Access phrase"
          help="Use an example"
          error="Try again"
        />
      </OverlayScope>,
    ),
  );
  const input = app.querySelector('input')!;
  const button = app.querySelector('button')!;
  expect(input.type).toBe('password');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const describedBy = input.getAttribute('aria-describedby')?.split(' ');
  expect(
    describedBy?.map((id) => document.getElementById(id)?.textContent),
  ).toEqual(['Use an example', 'Try again']);
  input.value = sentinel;
  await act(async () => {
    button.focus();
    button.click();
  });
  expect(app.querySelector('input') === input).toBe(true);
  expect(input.type).toBe('text');
  expect(input.value === sentinel).toBe(true);
  expect(document.activeElement === button).toBe(true);
  expect(button.getAttribute('aria-label')).toBe('Hide secret');
  expect((app.textContent + target.textContent).includes(sentinel)).toBe(false);
  await act(async () => button.click());
  expect(input.type).toBe('password');
  expect(input.value === sentinel).toBe(true);
});

test('disabling a revealed secret clears reveal without replacing its input', async () => {
  const sentinel = 'synthetic-secret-for-test';
  const render = (disabled: boolean) =>
    act(async () =>
      root.render(
        <OverlayScope target={target}>
          <SecretField
            label="Access phrase"
            disabled={disabled}
            autoComplete="current-password"
          />
        </OverlayScope>,
      ),
    );
  await render(false);
  const input = app.querySelector('input')!;
  const reveal = app.querySelector('button')!;
  input.value = sentinel;
  expect(input.getAttribute('autocomplete')).toBe('off');
  expect(input.getAttribute('spellcheck')).toBe('false');
  await act(async () => reveal.click());
  expect(input.type).toBe('text');
  await render(true);
  expect(input.type).toBe('password');
  await act(async () => reveal.click());
  await render(false);
  expect(app.querySelector('input') === input).toBe(true);
  expect(input.type).toBe('password');
  expect(input.value === sentinel).toBe(true);
  expect(input.getAttribute('value')).toBeNull();
  await act(async () => reveal.click());
  expect(input.type).toBe('text');
});

test('splitter bounds a captured drag and releases capture on cancellation and mode change', async () => {
  const resize = vi.fn();
  const reset = vi.fn();
  const dragging = vi.fn();
  const render = (mode: string) =>
    act(async () =>
      root.render(
        <>
          <div id="pane" />
          <Splitter
            label="Resize sample pane"
            controls="pane"
            value={244}
            min={200}
            max={420}
            mode={mode}
            onResize={resize}
            onReset={reset}
            onDragging={dragging}
          />
        </>,
      ),
    );
  await render('in-place');
  const divider = app.querySelector<HTMLElement>('[role="separator"]')!;
  let captured: number | undefined;
  const capture = vi.fn((pointer: number) => {
    captured = pointer;
  });
  const release = vi.fn(() => {
    captured = undefined;
  });
  Object.assign(divider, {
    setPointerCapture: capture,
    releasePointerCapture: release,
    hasPointerCapture: (id: number) => captured === id,
  });
  const pointer = (type: string, clientX: number, pointerId = 1) =>
    act(() =>
      divider.dispatchEvent(
        new PointerEvent(type, { bubbles: true, clientX, pointerId }),
      ),
    );

  pointer('pointerdown', 244);
  expect(capture).toHaveBeenCalledWith(1);
  expect(document.activeElement).toBe(divider);
  expect(dragging).toHaveBeenLastCalledWith(true);
  pointer('pointermove', 600, 2);
  expect(resize).not.toHaveBeenCalled();
  pointer('pointermove', 600);
  expect(resize).toHaveBeenLastCalledWith(420);
  pointer('pointercancel', 600);
  expect(release).toHaveBeenLastCalledWith(1);
  expect(dragging.mock.lastCall?.[0]).toBe(false);

  pointer('pointerdown', 244);
  await render('overlay');
  expect(app.querySelector('[role="separator"]')).toBe(divider);
  expect(release).toHaveBeenCalledTimes(2);
  resize.mockClear();
  pointer('pointermove', 280);
  expect(resize).not.toHaveBeenCalled();
  act(() =>
    divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
  );
  expect(reset).toHaveBeenCalledTimes(1);
});

test('mixed bindings expose held keys, steps and alternatives in order', async () => {
  const hint = {
    kind: 'binding',
    branches: [[['⌃', '⇧', 'G'], ['J']], [['↓']]],
  } as const;
  await act(async () => root.render(<Keys hint={hint} />));
  expect(spokenKeys(hint)).toBe(
    'Control plus Shift plus G then J or Down arrow',
  );
  expect(app.textContent).toBe(spokenKeys(hint));
  expect(
    Array.from(app.querySelectorAll('[data-glyph]'), (node) =>
      node.getAttribute('data-glyph'),
    ),
  ).toEqual(['⌃', '⇧', 'G', 'then', 'J', 'or', '↓']);
});

test('a context menu given a function builds its items only while open and keeps them current', async () => {
  const items = vi.fn((label: string) => [
    { kind: 'action' as const, id: 'one', label, onSelect: () => {} },
  ]);
  const show = (label: string) =>
    act(async () =>
      root.render(
        <OverlayScope target={target}>
          <ContextMenu
            label="Sample actions"
            trigger={<button>Row</button>}
            items={() => items(label)}
          />
        </OverlayScope>,
      ),
    );
  await show('First');
  await show('Second');
  expect(items).not.toHaveBeenCalled();
  await act(async () =>
    app
      .querySelector('button')!
      .dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      ),
  );
  expect(target.textContent).toBe('Second');
  await show('Third');
  expect(target.textContent).toBe('Third');
});
