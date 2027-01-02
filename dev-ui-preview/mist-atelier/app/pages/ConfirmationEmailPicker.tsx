import React from 'react';
import { Mail } from 'lucide-react';
import { Button, Checkbox, Pill, SearchField, TextLink } from '../../../../components/mist';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import { emailLinkCustomerId, type EmailMessage } from '../../../../server/src/shared/mistEmail';
import { isSyncedConfirmationEmail } from '../../../../server/src/shared/mistOrderGovernance';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenCounterpartyNames, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';

const MAX_CONFIRMATION_EMAILS = 20;

export type ConfirmationEmailItem = {
  id: string;
  subject: string;
  from: string;
  date: string;
  customerMatch: boolean;
  missing: boolean;
};

function messageFromText(message: EmailMessage): string {
  if (message.from?.name && message.from?.address) return `${message.from.name} <${message.from.address}>`;
  return message.from?.name || message.from?.address || '';
}

function customerContactEmails(state: MistState, customerId?: string): Set<string> {
  if (!customerId) return new Set();
  const addresses = new Set<string>();
  for (const contact of state.contacts || []) {
    if (contact.customerId === customerId && contact.email?.trim()) addresses.add(contact.email.trim().toLowerCase());
  }
  return addresses;
}

function isCustomerMatch(state: MistState, message: EmailMessage, customerId: string | undefined, addresses: ReadonlySet<string>): boolean {
  if (!customerId) return false;
  if ((message.links || []).some(link => emailLinkCustomerId(state, link) === customerId)) return true;
  if (!addresses.size) return false;
  const participants = [message.from?.address, ...(message.to || []).map(item => item.address), ...(message.cc || []).map(item => item.address)];
  return participants.some(address => !!address && addresses.has(address.trim().toLowerCase()));
}

export type ConfirmationEmailVisibility = {
  canReadEmails?: boolean;
  canReadCustomers?: boolean;
  canReadSuppliers?: boolean;
};

function dualIdentityIds(state: MistState): { customerIds: Set<string>; supplierIds: Set<string> } {
  const customerIds = new Set<string>();
  const supplierIds = new Set<string>();
  for (const rel of state.market?.relations || []) {
    if (rel.customerId && rel.supplierId) {
      customerIds.add(rel.customerId);
      supplierIds.add(rel.supplierId);
    }
  }
  return { customerIds, supplierIds };
}

export function hiddenSideContactData(
  state: MistState | null | undefined,
  canReadCustomers: boolean,
  canReadSuppliers: boolean,
): { customerEmails: Set<string>; supplierEmails: Set<string>; hiddenTerms: string[] } {
  const customerEmails = new Set<string>();
  const supplierEmails = new Set<string>();
  const termSet = new Set<string>();
  const addTerm = (raw?: string | null) => {
    const trimmed = (raw || '').trim();
    if (trimmed.length >= 2) termSet.add(trimmed);
  };
  if (!state || (canReadCustomers && canReadSuppliers)) return { customerEmails, supplierEmails, hiddenTerms: [] };
  const dual = dualIdentityIds(state);
  if (!canReadCustomers) {
    for (const c of state.contacts || []) {
      if (canReadSuppliers && c.customerId && dual.customerIds.has(c.customerId)) continue;
      if (c.email?.trim()) {
        customerEmails.add(c.email.trim().toLowerCase());
        addTerm(c.email);
      }
      addTerm(c.name);
    }
    for (const rel of state.market?.relations || []) {
      if (!rel.customerId) continue;
      if (canReadSuppliers && dual.customerIds.has(rel.customerId)) continue;
      for (const ct of rel.contacts || []) {
        if (ct.email?.trim()) {
          customerEmails.add(ct.email.trim().toLowerCase());
          addTerm(ct.email);
        }
        addTerm(ct.name);
      }
    }
    for (const lead of state.market?.leads || []) {
      if (canReadSuppliers && lead.customerId && dual.customerIds.has(lead.customerId)) continue;
      if (lead.email?.trim()) {
        customerEmails.add(lead.email.trim().toLowerCase());
        addTerm(lead.email);
      }
      addTerm(lead.name);
    }
  }
  if (!canReadSuppliers) {
    for (const sup of state.market?.suppliers || []) {
      if (canReadCustomers && dual.supplierIds.has(sup.id)) continue;
      for (const ct of sup.contacts || []) {
        if (ct.email?.trim()) {
          supplierEmails.add(ct.email.trim().toLowerCase());
          addTerm(ct.email);
        }
        addTerm(ct.name);
      }
    }
    for (const rel of state.market?.relations || []) {
      if (!rel.supplierId || (canReadCustomers && dual.supplierIds.has(rel.supplierId))) continue;
      for (const ct of rel.contacts || []) {
        if (ct.email?.trim()) {
          supplierEmails.add(ct.email.trim().toLowerCase());
          addTerm(ct.email);
        }
        addTerm(ct.name);
      }
    }
  }
  return { customerEmails, supplierEmails, hiddenTerms: [...termSet].sort((a, b) => b.length - a.length) };
}

export function messageTouchesHiddenSide(
  state: MistState | null | undefined,
  message: EmailMessage,
  canReadCustomers: boolean,
  canReadSuppliers: boolean,
  hiddenEmails: { customerEmails: Set<string>; supplierEmails: Set<string> },
): boolean {
  if (canReadCustomers && canReadSuppliers) return false;
  if (!state) return true;
  const dual = dualIdentityIds(state);
  const participants = [
    message.from?.address,
    ...(message.to || []).map(item => item.address),
    ...(message.cc || []).map(item => item.address),
  ]
    .map(addr => (addr || '').trim().toLowerCase())
    .filter(Boolean);
  if (!canReadCustomers) {
    for (const link of message.links || []) {
      if (link.kind === 'customer') {
        if (!(canReadSuppliers && dual.customerIds.has(link.id))) return true;
        continue;
      }
      if (link.kind === 'quotation') {
        const qt = state.market?.quotations?.find(q => q.id === link.id);
        if (!qt) return true;
        if (qt.customerId && !(canReadSuppliers && dual.customerIds.has(qt.customerId))) return true;
        continue;
      }
      if (link.kind === 'order') {
        const ord = state.orders?.find(o => o.id === link.id);
        if (!ord) return true;
        if (ord.governance?.contract?.kind !== 'internal' && (!ord.customerId || !(canReadSuppliers && dual.customerIds.has(ord.customerId)))) return true;
        continue;
      }
      if (link.kind === 'invoice') {
        const inv = state.invoices?.find(i => i.id === link.id);
        if (!inv) return true;
        const cid = emailLinkCustomerId(state, link);
        if (!cid || !(canReadSuppliers && dual.customerIds.has(cid))) return true;
        continue;
      }
      if (link.kind === 'development') {
        const dev = state.devs?.find(d => d.id === link.id);
        if (!dev) return true;
        if (dev.customerId && !(canReadSuppliers && dual.customerIds.has(dev.customerId))) return true;
        continue;
      }
      const cid = emailLinkCustomerId(state, link);
      if (cid && !(canReadSuppliers && dual.customerIds.has(cid))) return true;
    }
    if (participants.some(addr => hiddenEmails.customerEmails.has(addr))) return true;
  }
  if (!canReadSuppliers) {
    for (const link of message.links || []) {
      if (link.kind === 'supplier') {
        if (!(canReadCustomers && dual.supplierIds.has(link.id))) return true;
      } else if (link.kind === 'purchase') {
        const po = state.fulfillment?.purchases?.find(p => p.id === link.id);
        if (!po?.supplierId || !(canReadCustomers && dual.supplierIds.has(po.supplierId))) return true;
      } else if (link.kind === 'rfq') {
        return true;
      }
    }
    if (participants.some(addr => hiddenEmails.supplierEmails.has(addr))) return true;
  }
  return false;
}

function maskConfirmationEmailFrom(
  state: MistState | null | undefined,
  message: EmailMessage,
  canReadCustomers: boolean,
  canReadSuppliers: boolean,
  hiddenNames: string[],
  hiddenEmails: { customerEmails: Set<string>; supplierEmails: Set<string> },
): { display: string; hidden: boolean } {
  const raw = messageFromText(message);
  if (!raw) return { display: '', hidden: false };
  if (state && messageTouchesHiddenSide(state, message, canReadCustomers, canReadSuppliers, hiddenEmails)) {
    return { display: uiText('已隐藏'), hidden: true };
  }
  const fromAddr = (message.from?.address || '').trim().toLowerCase();
  if (fromAddr && (hiddenEmails.customerEmails.has(fromAddr) || hiddenEmails.supplierEmails.has(fromAddr))) {
    return { display: uiText('已隐藏'), hidden: true };
  }
  if (hiddenNames.length && replaceHiddenCounterpartyNames(raw, hiddenNames, '__HIDDEN__') !== raw) {
    return { display: uiText('已隐藏'), hidden: true };
  }
  return { display: raw, hidden: false };
}

export function syncedConfirmationEmails(
  state: MistState | null | undefined,
  customerId?: string,
  visibility?: ConfirmationEmailVisibility,
): Array<{ message: EmailMessage; customerMatch: boolean }> {
  const canReadEmails = visibility?.canReadEmails ?? true;
  const canReadCustomers = visibility?.canReadCustomers ?? true;
  const canReadSuppliers = visibility?.canReadSuppliers ?? true;
  if (!canReadEmails || !state?.email?.messages?.length) return [];
  const addresses = canReadCustomers ? customerContactEmails(state, customerId) : new Set<string>();
  const hiddenEmails = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  return state.email.messages
    .filter(message => message.folder !== 'trash' && isSyncedConfirmationEmail(state, message))
    .filter(message => !messageTouchesHiddenSide(state, message, canReadCustomers, canReadSuppliers, hiddenEmails))
    .map(message => ({ message, customerMatch: canReadCustomers ? isCustomerMatch(state, message, customerId, addresses) : false }))
    .sort((a, b) => Number(b.customerMatch) - Number(a.customerMatch) || (b.message.at || '').localeCompare(a.message.at || ''));
}

export function confirmationEmailItem(
  state: MistState | null | undefined,
  id: string,
  customerId?: string,
  visibility?: ConfirmationEmailVisibility,
): ConfirmationEmailItem {
  const canReadEmails = visibility?.canReadEmails ?? true;
  const canReadCustomers = visibility?.canReadCustomers ?? true;
  const canReadSuppliers = visibility?.canReadSuppliers ?? true;
  const message = canReadEmails ? state?.email?.messages?.find(item => item.id === id) : undefined;
  if (!message) {
    return { id, subject: '已关联确认邮件（当前账号不可查看原件）', from: '', date: '', customerMatch: false, missing: true };
  }
  const hiddenEmails = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  if (state && messageTouchesHiddenSide(state, message, canReadCustomers, canReadSuppliers, hiddenEmails)) {
    return { id, subject: uiText('已隐藏'), from: '', date: (message.at || '').slice(0, 10), customerMatch: false, missing: true };
  }
  const hiddenNames = [
    ...(state ? collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers }) : []),
    ...hiddenEmails.hiddenTerms,
  ];
  const maskedFrom = maskConfirmationEmailFrom(state, message, canReadCustomers, canReadSuppliers, hiddenNames, hiddenEmails);
  const rawSubject = message.subject || '（无主题）';
  const subject = rawSubject === '（无主题）' || !hiddenNames.length
    ? rawSubject
    : replaceHiddenCounterpartyNames(rawSubject, hiddenNames);
  const addresses = state && canReadCustomers ? customerContactEmails(state, customerId) : new Set<string>();
  return {
    id,
    subject,
    from: maskedFrom.display,
    date: (message.at || '').slice(0, 10),
    customerMatch: state && canReadCustomers ? isCustomerMatch(state, message, customerId, addresses) : false,
    missing: false,
  };
}

export function confirmationEmailLabel(
  state: MistState | null | undefined,
  id: string,
  visibility?: ConfirmationEmailVisibility,
): string {
  const item = confirmationEmailItem(state, id, undefined, visibility);
  return [item.subject, item.from, item.date].filter(Boolean).join(' · ');
}

export function ConfirmationEmailList({
  state,
  ids,
  onOpenEmail,
}: {
  state: MistState | null | undefined;
  ids?: string[];
  onOpenEmail?: (id: string) => void;
}) {
  const session = useOptionalMistSession();
  const canReadEmails = !session || typeof session.hasPermission !== 'function' || session.hasPermission('emails:read');
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  if (!ids?.length) return null;
  return (
    <div className="mist-col" style={{ gap: 6 }} data-confirmation-emails-readonly>
      {ids.map(id => {
        const item = confirmationEmailItem(state, id, undefined, { canReadEmails, canReadCustomers, canReadSuppliers });
        return (
          <div className="mist-row" key={id} style={{ gap: 8, flexWrap: 'wrap' }}>
            <Mail size={14} style={{ color: 'var(--mist-ink-3)', flexShrink: 0 }} />
            {!item.missing && onOpenEmail
              ? <TextLink preserveLabel onClick={() => onOpenEmail(id)}>{item.subject === '（无主题）' ? uiText(item.subject) : item.subject}</TextLink>
              : <span>{item.missing || item.subject === '（无主题）' ? uiText(item.subject) : item.subject}</span>}
            <span className="mist-spacer" />
            {(item.from || item.date) && (
              <small className="mist-muted">{[item.from, item.date].filter(Boolean).join(' · ')}</small>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ConfirmationEmailPicker({
  state,
  customerId,
  value,
  disabled,
  onChange,
}: {
  state: MistState | null | undefined;
  customerId?: string;
  value: string[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
}) {
  const session = useOptionalMistSession();
  const canReadEmails = !session || typeof session.hasPermission !== 'function' || session.hasPermission('emails:read');
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenEmails = React.useMemo(
    () => hiddenSideContactData(state, canReadCustomers, canReadSuppliers),
    [state, canReadCustomers, canReadSuppliers],
  );
  const hiddenNames = React.useMemo(
    () => [
      ...(state ? collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers }) : []),
      ...hiddenEmails.hiddenTerms,
    ],
    [state, canReadCustomers, canReadSuppliers, hiddenEmails],
  );
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  React.useEffect(() => {
    if (!canReadEmails && open) setOpen(false);
  }, [canReadEmails, open]);
  const candidates = React.useMemo(
    () => syncedConfirmationEmails(state, customerId, { canReadEmails, canReadCustomers, canReadSuppliers }),
    [state, customerId, canReadEmails, canReadCustomers, canReadSuppliers],
  );
  const needle = query.trim().toLowerCase();
  const filtered = React.useMemo(() => {
    if (!needle) return candidates;
    const stripPlaceholders = !canReadCustomers || !canReadSuppliers;
    return candidates.filter(({ message }) => {
      const safeSubject = stripHiddenCounterpartyNames(message.subject || '', hiddenNames, { stripPlaceholders });
      const maskedFrom = maskConfirmationEmailFrom(state, message, canReadCustomers, canReadSuppliers, hiddenNames, hiddenEmails);
      const safeFrom = maskedFrom.hidden ? '' : stripHiddenCounterpartyNames(maskedFrom.display, hiddenNames, { stripPlaceholders });
      return `${safeSubject} ${safeFrom} ${(message.at || '').slice(0, 10)}`
        .toLowerCase()
        .includes(needle);
    });
  }, [candidates, needle, state, canReadCustomers, canReadSuppliers, hiddenNames, hiddenEmails]);
  const selectedSet = new Set(value);
  const toggle = (id: string, checked: boolean) => {
    if (disabled || !canReadEmails) return;
    if (checked) {
      if (selectedSet.has(id) || value.length >= MAX_CONFIRMATION_EMAILS) return;
      onChange([...value, id]);
      return;
    }
    onChange(value.filter(item => item !== id));
  };
  return (
    <div className="mist-col" style={{ gap: 8 }} data-confirmation-email-picker>
      <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {canReadEmails && (
          <Button
            size="sm"
            variant={open ? 'secondary' : 'quiet'}
            icon={Mail}
            disabled={disabled}
            onClick={() => setOpen(previous => !previous)}
          >
            {uiText(open ? '收起邮件选择' : '关联已同步确认邮件')}
          </Button>
        )}
        {value.length > 0 && <span className="mist-note">{ui`已关联 ${value.length} 封确认邮件`}</span>}
        {value.length >= MAX_CONFIRMATION_EMAILS && <span className="mist-note">{ui`已达 ${MAX_CONFIRMATION_EMAILS} 封上限`}</span>}
      </div>
      {value.map(id => {
        const item = confirmationEmailItem(state, id, customerId, { canReadEmails, canReadCustomers, canReadSuppliers });
        return (
          <div className="mist-row" key={id} data-selected-confirmation-email={id} style={{ gap: 8, flexWrap: 'wrap' }}>
            <Mail size={14} style={{ color: 'var(--mist-ink-3)', flexShrink: 0 }} />
            <span>{item.missing || item.subject === '（无主题）' ? uiText(item.subject) : item.subject}</span>
            {(item.from || item.date) && (
              <small className="mist-muted">{[item.from, item.date].filter(Boolean).join(' · ')}</small>
            )}
            <span className="mist-spacer" />
            <Button
              size="sm"
              variant="quiet"
              disabled={disabled}
              onClick={() => onChange(value.filter(itemId => itemId !== id))}
            >
              {uiText('移除')}
            </Button>
          </div>
        );
      })}
      {open && canReadEmails && (
        <div
          className="mist-col"
          style={{ gap: 8, padding: 12, borderRadius: 'var(--mist-r-md)', background: 'var(--mist-card-2)' }}
          data-confirmation-email-list
        >
          {candidates.length > 0 ? (
            <>
              <SearchField value={query} onChange={setQuery} placeholder={uiText('搜索邮件主题或发件人')} />
              {filtered.length > 0 ? (
                <div className="mist-col" style={{ gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                  {filtered.slice(0, 40).map(({ message, customerMatch }) => {
                    const checked = selectedSet.has(message.id);
                    const limitReached = !checked && value.length >= MAX_CONFIRMATION_EMAILS;
                    const maskedFrom = maskConfirmationEmailFrom(state, message, canReadCustomers, canReadSuppliers, hiddenNames, hiddenEmails);
                    const from = maskedFrom.display;
                    const displaySubject = message.subject
                      ? (hiddenNames.length ? replaceHiddenCounterpartyNames(message.subject, hiddenNames) : message.subject)
                      : uiText('（无主题）');
                    const date = (message.at || '').slice(0, 10);
                    return (
                      <div
                        className="mist-row"
                        key={message.id}
                        data-confirmation-email-option={message.id}
                        title={limitReached ? ui`最多关联 ${MAX_CONFIRMATION_EMAILS} 封确认邮件` : undefined}
                        style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={disabled || limitReached}
                          onChange={next => toggle(message.id, next)}
                          label={<span>{displaySubject}</span>}
                        />
                        {customerMatch && <Pill tone="accent">{uiText('本客户')}</Pill>}
                        <span className="mist-spacer" />
                        <small className="mist-muted">{[from, date].filter(Boolean).join(' · ')}</small>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <span className="mist-note">{uiText('没有匹配的已同步邮件')}</span>
              )}
            </>
          ) : (
            <span className="mist-note">{uiText('暂无已同步的真实客户邮件')}</span>
          )}
        </div>
      )}
    </div>
  );
}
