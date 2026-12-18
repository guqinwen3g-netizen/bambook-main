import React from 'react';
import { TextInput, sanitizePastedNumber } from '../../../../components/mist';

type Props = Omit<React.ComponentProps<typeof TextInput>, 'value' | 'onChange' | 'type'> & {
  value: number;
  onValueChange: (value: number) => void;
};

/** Keep editing text separate from the numeric order model: clearing must not reinsert zero. */
export function OrderNumberInput({ value, onValueChange, onFocus, onBlur, ...props }: Props) {
  const [draft, setDraft] = React.useState(String(value));
  const emitted = React.useRef(value);
  React.useEffect(() => {
    if (props.disabled || !Object.is(value, emitted.current)) {
      emitted.current = value;
      setDraft(String(value));
    }
  }, [value, props.disabled]);
  return <TextInput {...props} type="text" inputMode="decimal" value={draft}
    onFocus={event => { if (event.currentTarget.value === '0') event.currentTarget.select(); onFocus?.(event); }}
    onChange={event => {
      const raw = event.target.value;
      const sanitized = sanitizePastedNumber(raw);
      const base = sanitized ?? raw
        .replace(/[\uFF10-\uFF19]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/\uFF0E/g, '.')
        .replace(/[\uFF0D\u2212]/g, '-')
        .replace(/\uFF0C/g, ',');
      const text = base.replace(/^([+-]?)0+(?=\d)/, '$1');
      setDraft(text);
      emitted.current = Number(text);
      onValueChange(emitted.current);
    }}
    onBlur={event => {
      if (draft.trim() !== '' && Number.isFinite(value)) setDraft(String(value));
      onBlur?.(event);
    }} />;
}
