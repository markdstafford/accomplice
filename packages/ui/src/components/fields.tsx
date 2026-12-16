import { Eye, EyeOff } from 'lucide-react';
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { IconButton } from './buttons.tsx';

type FormRowProps = {
  label: string;
  inputId: string;
  layout?: 'stacked' | undefined;
  help?: string | undefined;
  error?: string | undefined;
  saved?: boolean | undefined;
  children: ReactNode;
};

export function FormRow({
  label,
  inputId,
  layout,
  help,
  error,
  saved,
  children,
}: FormRowProps) {
  return (
    <div className="ac-ui-form-row" data-layout={layout}>
      <label htmlFor={inputId}>{label}</label>
      <div className="ac-ui-form-control">{children}</div>
      <div className="ac-ui-saved" role="status">
        {saved && 'Saved'}
      </div>
      {(help || error) && (
        <div className="ac-ui-form-message">
          {help && <div id={`${inputId}-help`}>{help}</div>}
          {error && (
            <div id={`${inputId}-error`} className="ac-ui-field-error">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type FieldProps = Omit<FormRowProps, 'children' | 'inputId'> &
  Pick<
    InputHTMLAttributes<HTMLInputElement>,
    | 'id'
    | 'name'
    | 'disabled'
    | 'placeholder'
    | 'defaultValue'
    | 'autoComplete'
    | 'required'
    | 'onBlur'
    | 'maxLength'
    | 'readOnly'
  > & { ref?: Ref<HTMLInputElement> };
type TextFieldProps = FieldProps &
  Pick<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>;

function useFieldDescription(
  id: string | undefined,
  help?: string,
  error?: string,
) {
  const generated = useId();
  const inputId = id ?? generated;
  return {
    id: inputId,
    'aria-describedby':
      [help && `${inputId}-help`, error && `${inputId}-error`]
        .filter(Boolean)
        .join(' ') || undefined,
    'aria-invalid': Boolean(error) || undefined,
  };
}

export function TextField({
  label,
  help,
  error,
  saved,
  layout,
  id,
  type = 'text',
  ...input
}: TextFieldProps & {
  type?: 'text' | 'number' | 'date' | 'datetime-local' | 'url';
  min?: number;
}) {
  const a11y = useFieldDescription(id, help, error);
  return (
    <FormRow
      inputId={a11y.id}
      label={label}
      help={help}
      error={error}
      saved={saved}
      layout={layout}
    >
      <input {...input} {...a11y} className="ac-ui-input" type={type} />
    </FormRow>
  );
}

export function SecretField({
  label,
  help,
  error,
  saved,
  layout,
  id,
  disabled = false,
  ref,
  ...input
}: FieldProps) {
  const a11y = useFieldDescription(id, help, error);
  const [revealed, setRevealed] = useState(false);
  if (disabled && revealed) setRevealed(false);
  const showing = revealed && !disabled;
  const node = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => node.current!, []);
  useLayoutEffect(() => {
    const field = node.current;
    return () => {
      if (field) field.value = '';
    };
  }, []);
  return (
    <FormRow
      inputId={a11y.id}
      label={label}
      help={help}
      error={error}
      saved={saved}
      layout={layout}
    >
      <div className="ac-ui-secret">
        <input
          {...input}
          {...a11y}
          ref={node}
          className="ac-ui-input ac-ui-secret-input"
          type={showing ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
        />
        <IconButton
          label={showing ? 'Hide secret' : 'Show secret'}
          variant="ghost"
          icon={showing ? EyeOff : Eye}
          disabled={disabled}
          onClick={() => setRevealed(!showing)}
        />
      </div>
    </FormRow>
  );
}
