import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Check, Eye, EyeOff, Search, UploadCloud, X } from 'lucide-react';
import { Icon, plainText } from './primitives';
import { cx } from './types';
import { DateInput } from './DateInput';
import { AutocompleteInput } from './AutocompleteInput';

/** 表单栅格：默认两列；字段加 full 占满一行。 */
export function FormGrid({ cols = 2, children, style }: { cols?: 1 | 2 | 3; children: React.ReactNode; style?: React.CSSProperties }) {
  return <div className="mist-form" data-cols={cols === 2 ? undefined : cols} style={style}>{uiText(children)}</div>;
}

export type FieldProps = { label: React.ReactNode; required?: boolean; hint?: React.ReactNode; error?: React.ReactNode; full?: boolean; children: React.ReactNode; htmlFor?: string;group?:boolean };
/** 字段外框：标签 + 控件 + 提示/错误。多控件时用 group，让组名与各控件标签独立；默认单控件标签不变。error 存在时整个输入底变红色 tint。 */
export function Field({ label, required, hint, error, full, children, htmlFor,group=false }: FieldProps) {
  const labelId=React.useId();
  const content=<>
      <span className="mist-field-label" id={group?labelId:undefined}>{uiText(label)}{required && <em>*</em>}</span>
      {uiText(children)}
      {(error || hint) && <span className="mist-field-hint" role={error ? 'alert' : undefined}>{uiText(error || hint)}</span>}
    </>;
  // Multiple individually labelled controls must not sit inside an implicit single-control label.
  return group?<div className="mist-field" data-full={full||undefined} data-required={required||undefined} data-error={error?true:undefined} role="group" aria-labelledby={labelId}>{content}</div>
    :<label className="mist-field" data-full={full||undefined} data-required={required||undefined} data-error={error?true:undefined} htmlFor={htmlFor}>{content}</label>;
}

const PASTE_CURRENCY_CODE_PREFIX_RE = /^(?:USD|CNY|RMB|EUR|GBP|HKD|JPY)(?=[\s¥￥$€£\-.,\d]|$)/i;
const PASTE_CURRENCY_CODE_SUFFIX_RE = /(^|[\s¥￥$€£.,\d])(?:USD|CNY|RMB|EUR|GBP|HKD|JPY)$/i;
const PASTE_VALID_DECIMAL_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

/** 清洗粘贴入数字框的文本（全角字符、货币符号/代码、千分位逗号与水平空白）。仅当含噪音且结果合法有限时返回清洗值，否则返回 null 放行原生行为。 */
export function sanitizePastedNumber(raw: string): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  let s = raw
    .replace(/[\uFF10-\uFF19]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF0E/g, '.')
    .replace(/[\uFF0D\u2212]/g, '-')
    .replace(/\uFF0C/g, ',')
    .trim();
  if (!s || /[\r\n\t]/.test(s)) return null;

  let leadingMinus = false;
  if (s.startsWith('-')) {
    leadingMinus = true;
    s = s.slice(1).trimStart();
  }

  const prefixRemoved = s.replace(PASTE_CURRENCY_CODE_PREFIX_RE, '').trimStart();
  const hadPrefixCode = prefixRemoved !== s;
  s = prefixRemoved;
  if (!hadPrefixCode) {
    s = s.replace(PASTE_CURRENCY_CODE_SUFFIX_RE, '$1').trimEnd();
  }

  const leadingSymRemoved = s.replace(/^[¥￥$€£]+\s*/, '');
  const hadLeadingSym = leadingSymRemoved !== s;
  s = leadingSymRemoved;
  let hadTrailingSym = false;
  if (!hadLeadingSym) {
    const trailingSymRemoved = s.replace(/\s*[¥￥$€£]+$/, '');
    hadTrailingSym = trailingSymRemoved !== s;
    s = trailingSymRemoved;
  }
  if (!leadingMinus && s.startsWith('-')) {
    leadingMinus = true;
    s = s.slice(1).trimStart();
  }
  if (!hadTrailingSym) {
    s = s.replace(/^[¥￥$€£]+\s*/, '');
  }

  s = s.replace(/[, \u00A0\u202F\u3000]+/g, '');
  const cleaned = (leadingMinus ? '-' : '') + s;

  if (!PASTE_VALID_DECIMAL_RE.test(cleaned)) return null;
  if (!Number.isFinite(Number(cleaned))) return null;
  if (cleaned === raw) return null;
  return cleaned;
}

type InputBase = { icon?: LucideIcon; suffix?: React.ReactNode; disabled?: boolean };
/** 单行输入。外层是填充底（无描边），聚焦变强调色浅底。 */
export const TextInput = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & InputBase>(function TextInput({ icon, suffix, className, disabled, type, list, onPaste, onWheel, ...rest }, ref) {
  if (type === 'date' || type === 'datetime-local' || type === 'month' || type === 'time') return <DateInput ref={ref} type={type === 'date' ? 'date' : type === 'datetime-local' ? 'datetime-local' : type === 'month' ? 'month' : 'time'} icon={icon} suffix={suffix} className={className} disabled={disabled} onPaste={onPaste} onWheel={onWheel} {...rest} />;
  if (list) return <AutocompleteInput ref={ref} list={list} type={type} icon={icon} suffix={suffix} className={className} disabled={disabled} onPaste={onPaste} onWheel={onWheel} {...rest} />;
  const isNumber = type === 'number';
  const isNumericInput = isNumber || rest.inputMode === 'decimal' || rest.inputMode === 'numeric';
  const handlePaste: React.ClipboardEventHandler<HTMLInputElement> | undefined = isNumericInput
    ? event => {
        onPaste?.(event);
        if (event.defaultPrevented || disabled || rest.readOnly || isNodeDisabledByFieldset(event.currentTarget)) return;
        const raw = event.clipboardData?.getData('text/plain') || event.clipboardData?.getData('text') || '';
        const cleaned = sanitizePastedNumber(raw);
        if (cleaned === null) return;
        event.preventDefault();
        const el = event.currentTarget;
        let nextValue = cleaned;
        try {
          const start = el.selectionStart;
          const end = el.selectionEnd;
          if (typeof start === 'number' && typeof end === 'number') {
            const spliced = el.value.slice(0, start) + cleaned + el.value.slice(end);
            if (PASTE_VALID_DECIMAL_RE.test(spliced) && Number.isFinite(Number(spliced))) {
              nextValue = spliced;
            }
          }
        } catch {
          // HTMLInputElement type="number" 不支持选区属性时直接写整值
        }
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(el, nextValue);
        else el.value = nextValue;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    : onPaste;
  const handleWheel: React.WheelEventHandler<HTMLInputElement> | undefined = isNumber
    ? event => {
        onWheel?.(event);
        if (event.defaultPrevented) return;
        if (typeof document !== 'undefined' && document.activeElement === event.currentTarget) {
          event.currentTarget.blur();
        }
      }
    : onWheel;
  return <span className={cx('mist-input', className)} data-disabled={disabled || undefined}>{icon && <Icon icon={icon} size="sm" />}<input ref={ref} type={type} disabled={disabled} onPaste={handlePaste} onWheel={handleWheel} {...rest} />{suffix && <span className="mist-input-suffix">{suffix}</span>}</span>;
});
/** 密码输入：右侧眼睛按钮切换明文显示。按下按钮不夺走输入焦点，光标位置保持不变。 */
export const PasswordInput = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & Omit<InputBase, 'suffix'>>(function PasswordInput({ icon, className, disabled, ...rest }, ref) {
  const [shown, setShown] = React.useState(false);
  return <span className={cx('mist-input', className)} data-disabled={disabled || undefined}>{icon && <Icon icon={icon} size="sm" />}<input ref={ref} type={shown ? 'text' : 'password'} data-password-input="true" disabled={disabled} {...rest} />
    <button type="button" className="mist-input-reveal" data-ai-guide-ignore="true" aria-label={uiText(shown ? '隐藏密码' : '显示密码')} title={uiText(shown ? '隐藏密码' : '显示密码')} aria-pressed={shown} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => setShown(v => !v)}><Icon icon={shown ? EyeOff : Eye} size="sm" /></button></span>;
});
/** 分格验证码：逐位输入自动跳格，可整段粘贴，退格回到上一格；填满时触发 onComplete。 */
export function CodeInput({ length = 6, value, onChange, onComplete, disabled, autoFocus, ariaLabel = '验证码' }: { length?: number; value: string; onChange: (value: string) => void; onComplete?: (value: string) => void; disabled?: boolean; autoFocus?: boolean; ariaLabel?: string }) {
  const refs = React.useRef<Array<HTMLInputElement | null>>([]);
  React.useEffect(() => { if (autoFocus) refs.current[Math.min(value.length, length - 1)]?.focus(); }, [autoFocus]);
  const update = (next: string, focusIndex?: number) => {
    const clean = next.replace(/\D/g, '').slice(0, length);
    onChange(clean);
    refs.current[Math.min(Math.max(focusIndex ?? clean.length, 0), length - 1)]?.focus();
    if (clean.length === length) onComplete?.(clean);
  };
  const key = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Backspace') {
      event.preventDefault();
      if (value[index]) update(value.slice(0, index) + value.slice(index + 1), index);
      else if (index > 0) update(value.slice(0, index - 1) + value.slice(index), index - 1);
    } else if (event.key === 'Delete') {
      event.preventDefault();
      if (value[index]) update(value.slice(0, index) + value.slice(index + 1), index);
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      refs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < length - 1) {
      event.preventDefault();
      refs.current[index + 1]?.focus();
    }
  };
  return <div className="mist-code" role="group" aria-label={uiText(ariaLabel)}>
    {Array.from({ length }, (_, index) => <input key={index} ref={element => { refs.current[index] = element; }} value={value[index] ?? ''} inputMode="numeric" autoComplete={index === 0 ? 'one-time-code' : 'off'} aria-label={ui`${uiText(ariaLabel)}第 ${index + 1} 位`} disabled={disabled}
      onChange={event => {
        const raw = event.target.value;
        if (raw === '') {
          if (value[index]) update(value.slice(0, index) + value.slice(index + 1), index);
          return;
        }
        const typed = raw.replace(/\D/g, '');
        if (!typed) return;
        const pos = Math.min(index, value.length);
        const prevChar = value[index] ?? '';
        if (typed === prevChar && raw !== typed) return;
        if (typed.length === 2 && prevChar && (typed[0] === prevChar || typed[1] === prevChar)) {
          const replacement = typed[0] === prevChar ? typed[1] : typed[0];
          update(value.slice(0, index) + replacement + value.slice(index + 1), index + 1);
        } else if (typed.length === 1 && index < value.length) {
          update(value.slice(0, index) + typed + value.slice(index + 1), index + 1);
        } else {
          update(value.slice(0, pos) + typed, pos + typed.length);
        }
      }}
      onPaste={event => {
        if (disabled || isNodeDisabledByFieldset(event.currentTarget)) return;
        event.preventDefault();
        const pasted = event.clipboardData.getData('text').replace(/\D/g, '');
        if (!pasted) return;
        if (pasted.length >= length) {
          update(pasted.slice(0, length), length - 1);
        } else {
          const start = Math.min(index, value.length);
          update(value.slice(0, start) + pasted + value.slice(start + pasted.length), start + pasted.length);
        }
      }}
      onKeyDown={event => key(index, event)} onFocus={event => event.target.select()} />)}
  </div>;
}
export const TextArea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement> & InputBase>(function TextArea({ icon, className, disabled, rows = 3, ...rest }, ref) {
  return <span className={cx('mist-input', className)} data-multiline data-disabled={disabled || undefined}>{icon && <Icon icon={icon} size="sm" />}<textarea ref={ref} rows={rows} disabled={disabled} {...rest} /></span>;
});
export { Select } from './Select';
export function SearchField({ value, onChange, placeholder = '搜索', autoFocus, disabled, style }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; disabled?: boolean; style?: React.CSSProperties }) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  return (
    <label className="mist-search" data-disabled={disabled || undefined} style={style}>
      <Icon icon={Search} size="sm" />
      <input ref={inputRef} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} placeholder={uiText(placeholder)} autoFocus={autoFocus} aria-label={uiText(placeholder)} />
      {value && !disabled && (
        <button
          type="button"
          className="mist-search-clear"
          aria-label={uiText('清除搜索')}
          onMouseDown={e => e.preventDefault()}
          onClick={e => { e.preventDefault(); e.stopPropagation(); onChange(''); inputRef.current?.focus(); }}
        >
          <Icon icon={X} size="xs" />
        </button>
      )}
    </label>
  );
}

export function Checkbox({ checked, onChange, label, preserveLabel = false, tone, disabled, ariaLabel, 'aria-label': ariaLabelAttr, preserveAriaLabel = false, name, 'data-ai-sensitive': aiSensitive }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; preserveLabel?: boolean; tone?: 'ok'; disabled?: boolean; ariaLabel?: string; 'aria-label'?: string; preserveAriaLabel?: boolean; name?: string; 'data-ai-sensitive'?: 'true' | 'false' }) {
  const rawAriaLabel = ariaLabel ?? ariaLabelAttr;
  const resolvedAriaLabel = rawAriaLabel !== undefined ? (preserveAriaLabel ? rawAriaLabel : uiText(rawAriaLabel)) : undefined;
  return <label className="mist-check" data-tone={tone} data-ai-sensitive={aiSensitive}><input type="checkbox" name={name} aria-label={resolvedAriaLabel} checked={checked} disabled={disabled} data-ai-sensitive={aiSensitive} onChange={e => onChange(e.target.checked)} /><span className="mist-check-box"><Icon icon={Check} size="xs" /></span>{preserveLabel ? label : uiText(label)}</label>;
}
export function Switch({ checked, onChange, label, preserveLabel = false, disabled, ariaLabel, preserveAriaLabel = false, name, 'data-ai-sensitive': aiSensitive }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; preserveLabel?: boolean; disabled?: boolean; ariaLabel?: string; preserveAriaLabel?: boolean; name?: string; 'data-ai-sensitive'?: 'true' | 'false' }) {
  return <label className="mist-switch" data-ai-sensitive={aiSensitive}><input type="checkbox" role="switch" name={name} aria-label={preserveAriaLabel ? ariaLabel : uiText(ariaLabel)} checked={checked} disabled={disabled} data-ai-sensitive={aiSensitive} onChange={e => onChange(e.target.checked)} /><span className="mist-switch-track" />{preserveLabel ? label : uiText(label)}</label>;
}

export type Choice<V extends string> = { value: V; title: React.ReactNode; description?: React.ReactNode; icon?: LucideIcon };
/** 选择卡（大单选）：用于「认可 / 需修改 / 不采用」这类关键决策。 */
export function ChoiceCards<V extends string>({ options, value, onChange, cols = 3, ariaLabel, disabled }: { options: Choice<V>[]; value: V; onChange: (v: V) => void; cols?: number; ariaLabel?: string; disabled?: boolean }) {
  const groupRef=React.useRef<HTMLDivElement>(null),tabStop=Math.max(0,options.findIndex(option=>option.value===value));
  const move=(event:React.KeyboardEvent<HTMLButtonElement>,index:number)=>{
    if(disabled||isNodeDisabledByFieldset(event.currentTarget)||event.nativeEvent.isComposing||event.keyCode===229||event.key==='Process'||!['ArrowRight','ArrowDown','ArrowLeft','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?options.length-1:(index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+options.length)%options.length;
    const option=options[next];if(!option)return;
    groupRef.current?.querySelectorAll<HTMLButtonElement>('button[role="radio"]')[next]?.focus();
    if(option.value!==value)onChange(option.value);
  };
  return (
    <div ref={groupRef} className="mist-choices" role="radiogroup" aria-label={uiText(ariaLabel)} style={{ ['--mist-choice-cols' as string]: cols }}>
      {options.map((o,index) => (
        <button key={o.value} type="button" disabled={disabled} role="radio" aria-checked={o.value === value} tabIndex={!disabled&&index===tabStop?0:-1} className="mist-choice" onKeyDown={event=>move(event,index)} onClick={() => onChange(o.value)}>
          <b>{o.icon && <Icon icon={o.icon} size="sm" />}{uiText(o.title)}<span className="mist-choice-check" aria-hidden="true"><Icon icon={Check} size="sm" /></span></b>
          {o.description && <small>{uiText(o.description)}</small>}
        </button>
      ))}
    </div>
  );
}

function normalizeAcceptTokens(accept?: string): string[] {
  if (typeof accept !== 'string') return [];
  return accept.split(',').map(token => token.trim()).filter(Boolean);
}

function matchesUploadAccept(file: File, accept?: string): boolean {
  const tokens = normalizeAcceptTokens(accept).map(token => token.toLowerCase());
  if (tokens.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = (file.type || '').split(';')[0].trim().toLowerCase();
  return tokens.some(token => {
    if (token.startsWith('.')) return name.endsWith(token);
    if (token.endsWith('/*')) return type.startsWith(token.slice(0, -1));
    if (token.includes('/')) return type === token;
    return name.endsWith('.' + token);
  });
}

function isNodeDisabledByFieldset(el: HTMLElement | null): boolean {
  if (!el) return false;
  try { if (el.matches(':disabled')) return true; } catch { /* ignore */ }
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    if (cur.tagName === 'FIELDSET' && (cur as HTMLFieldSetElement).disabled) {
      const firstLegend = Array.from(cur.children).find(child => child.tagName === 'LEGEND');
      if (!firstLegend || !firstLegend.contains(el)) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

/** 上传区：点击或拖拽。onFiles 拿到 File[]。 */
export function UploadZone({ title = '拖拽文件到这里，或点击上传', hint, accept, multiple = true, ariaLabel, disabled = false, onFiles }: { title?: React.ReactNode; hint?: React.ReactNode; accept?: string; multiple?: boolean; ariaLabel?: string; disabled?: boolean; onFiles: (files: File[]) => void }) {
  const ref = React.useRef<HTMLInputElement>(null);
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const [over, setOver] = React.useState(false);
  const [dropRejected, setDropRejected] = React.useState(false);
  const [fieldsetDisabled, setFieldsetDisabled] = React.useState(false);
  const acceptTokens = normalizeAcceptTokens(accept);
  const normalizedAccept = acceptTokens.length ? acceptTokens.join(',') : undefined;
  const titleText = plainText(title).trim();
  const label = ariaLabel ? uiText(ariaLabel) : (titleText ? uiText(titleText) : uiText('上传文件'));
  React.useLayoutEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const sync = () => setFieldsetDisabled(isNodeDisabledByFieldset(wrapRef.current));
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    let cur: HTMLElement | null = node.parentElement;
    let observed = false;
    while (cur) {
      if (cur.tagName === 'FIELDSET') {
        observer.observe(cur, { attributes: true, attributeFilter: ['disabled'] });
        observed = true;
      }
      cur = cur.parentElement;
    }
    return observed ? () => observer.disconnect() : undefined;
  }, []);
  const effectiveDisabled = disabled || fieldsetDisabled;
  const isDisabled = () => disabled || isNodeDisabledByFieldset(wrapRef.current ?? ref.current);
  React.useEffect(() => { if (effectiveDisabled) setOver(false); }, [effectiveDisabled]);
  const acceptFiles = (picked: File[]) => {
    if (isDisabled()) return;
    const filtered = picked.filter(file => matchesUploadAccept(file, normalizedAccept));
    setDropRejected(filtered.length < picked.length);
    const next = multiple ? filtered : filtered.slice(0, 1);
    if (next.length > 0) onFiles(next);
  };
  return (
    <>
      <div ref={wrapRef} className="mist-upload" data-over={!effectiveDisabled && over || undefined} data-disabled={effectiveDisabled || undefined} role="button" tabIndex={effectiveDisabled ? -1 : 0} aria-disabled={effectiveDisabled || undefined} aria-label={label}
        onClick={e => { if (isDisabled() || e.target === ref.current) return; e.preventDefault(); ref.current?.click(); }} onKeyDown={e => { if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Process') return; if (isDisabled()) return; if (e.key === 'Enter' || e.key === ' ') { if (e.key === ' ') e.preventDefault(); ref.current?.click(); } }}
        onDragOver={e => { e.preventDefault(); if (!isDisabled()) setOver(true); }} onDragLeave={e => { if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return; setOver(false); }}
        onDrop={e => {
          e.preventDefault();
          setOver(false);
          if (isDisabled()) return;
          acceptFiles(Array.from(e.dataTransfer.files));
        }}>
        <Icon icon={UploadCloud} size="lg" /><b>{uiText(title)}</b>{hint && <span>{uiText(hint)}</span>}
        <input ref={ref} type="file" hidden disabled={effectiveDisabled} accept={normalizedAccept} multiple={multiple} onClick={e => e.stopPropagation()} onChange={e => { if (isDisabled()) { e.currentTarget.value = ''; return; } const picked = Array.from(e.target.files || []); try { acceptFiles(picked); } finally { e.currentTarget.value = ''; } }} />
      </div>
      {dropRejected && <span className="mist-field-hint" role="alert" style={{ display: 'block', marginTop: 6, color: 'var(--mist-bad-ink)' }}>{uiText('此文件类型暂不支持')}</span>}
    </>
  );
}

/** 表单分节（创建/编辑页）：标题 + 说明 + 内容，节与节之间 1px 分隔。 */
export function FormSection({ id, title, description, children }: { id?: string; title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode }) {
  return <section className="mist-form-section" id={id}><div className="mist-form-section-h"><div className="mist-h2">{uiText(title)}</div>{description && <p>{uiText(description)}</p>}</div>{uiText(children)}</section>;
}
