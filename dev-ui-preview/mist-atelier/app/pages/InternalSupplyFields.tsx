import React from 'react';
import { Checkbox, Field, Select, TextInput } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import type { OrderGovernanceInput } from '../../../../server/src/shared/mistOrderGovernance';
import { useOptionalMistSession } from '../runtime/auth';
import { memberSelectOptions, type MistMemberOption } from '../runtime/members';

function omitMarkup(supply: NonNullable<OrderGovernanceInput['internalSupply']>): NonNullable<OrderGovernanceInput['internalSupply']> {
  const { markupPercent: _markup, ...rest } = supply;
  return rest;
}

export function InternalSupplyFields({ type, value, members, onChange, disabled = false, canEditMarkup, lockInternalSupply = false }: { type: 'garment' | 'fabric'; value: OrderGovernanceInput; members: MistMemberOption[]; onChange: (value: OrderGovernanceInput) => void; disabled?: boolean; canEditMarkup?: boolean; lockInternalSupply?: boolean }) {
  const session = useOptionalMistSession();
  const markupAllowed = canEditMarkup ?? (!session || session.hasPermission('sensitive:profit'));
  if (value.kind !== 'internal') return null;
  const supplyMasked = Boolean((value.internalSupply as { markupMasked?: boolean } | undefined)?.markupMasked);
  const supplyLocked = lockInternalSupply || (!markupAllowed && supplyMasked);
  const keepSupply = (supply: NonNullable<OrderGovernanceInput['internalSupply']>) => (markupAllowed ? supply : omitMarkup(supply));
  return <>
    <Field label={uiText('内部用途')}><TextInput value={value.internalPurpose} disabled={disabled} onChange={event => onChange({ ...value, internalPurpose: event.target.value })} /></Field>
    {type === 'fabric' && <div className="mist-field"><span className="mist-field-label">{uiText('供料用途')}</span><Checkbox label={uiText('供给成衣订单')} checked={!!value.internalSupply} disabled={disabled || supplyLocked} onChange={checked => { if (!checked && supplyLocked) return; const { internalSupply: _old, ...rest } = value; onChange(checked ? { ...rest, internalSupply: { group: 'garment', receiverId: '' } } : rest); }} /></div>}
    {type === 'fabric' && value.internalSupply && (markupAllowed
      ? <Field label={uiText('内部加成率（%）')}><TextInput aria-label={uiText('内部加成率')} type="number" min={0} max={100} step="0.01" value={value.internalSupply.markupPercent ?? ''} disabled={disabled} onChange={event => { const { markupPercent: _m, ...supply } = value.internalSupply!; const n = event.target.value === '' ? undefined : Number(event.target.value); onChange({ ...value, internalSupply: { ...supply, ...(n !== undefined && Number.isFinite(n) ? { markupPercent: n } : {}) } }); }} /></Field>
      : <Field label={uiText('内部加成率（%）')}><TextInput aria-label={uiText('内部加成率')} value={uiText('已隐藏')} readOnly disabled /></Field>)}
    {type === 'fabric' && value.internalSupply ? <Field label={uiText('成衣接收负责人')} required><Select aria-label={uiText('成衣接收负责人')} value={value.internalSupply.receiverId} placeholder={uiText('选择负责人')} disabled={disabled} options={memberSelectOptions(members, { group: 'garment', current: value.internalSupply.receiverId ? { id: value.internalSupply.receiverId } : undefined })} onChange={event => onChange({ ...value, internalSupply: keepSupply({ ...value.internalSupply!, group: 'garment', receiverId: event.target.value }) })} /></Field> : <Field label={uiText('接收团队 / 负责人')}><TextInput value={value.receiver} disabled={disabled} onChange={event => onChange({ ...value, receiver: event.target.value })} /></Field>}
  </>;
}
