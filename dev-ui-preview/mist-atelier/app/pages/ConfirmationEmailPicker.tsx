import React from 'react';
import { Mail } from 'lucide-react';
import { Button, Checkbox, Pill, SearchField, TextLink } from '../../../../components/mist';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import { emailLinkCustomerId, type EmailMessage } from '../../../../server/src/shared/mistEmail';
import { isSyncedConfirmationEmail } from '../../../../server/src/shared/mistOrderGovernance';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { useOptionalMistSession } from '../runtime/auth';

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
};

export function syncedConfirmationEmails(
  state: MistState | null | undefined,
  customerId?: string,
  visibility?: ConfirmationEmailVisibility,
): Array<{ message: EmailMessage; customerMatch: boolean }> {
  const canReadEmails = visibility?.canReadEmails ?? true;
  const canReadCustomers = visibility?.canReadCustomers ?? true;
  if (!canReadEmails || !state?.email?.messages?.length) return [];
  const addresses = canReadCustomers ? customerContactEmails(state, customerId) : new Set<string>();
  return state.email.messages
    .filter(message => message.folder !== 'trash' && isSyncedConfirmationEmail(state, message))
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
  const message = canReadEmails ? state?.email?.messages?.find(item => item.id === id) : undefined;
  if (!message) {
    return { id, subject: '已关联确认邮件（当前账号不可查看原件）', from: '', date: '', customerMatch: false, missing: true };
  }
  const addresses = state && canReadCustomers ? customerContactEmails(state, customerId) : new Set<string>();
  return {
    id,
    subject: message.subject || '（无主题）',
    from: messageFromText(message),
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
  if (!ids?.length) return null;
  return (
    <div className="mist-col" style={{ gap: 6 }} data-confirmation-emails-readonly>
      {ids.map(id => {
        const item = confirmationEmailItem(state, id, undefined, { canReadEmails, canReadCustomers });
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
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  React.useEffect(() => {
    if (!canReadEmails && open) setOpen(false);
  }, [canReadEmails, open]);
  const candidates = React.useMemo(
    () => syncedConfirmationEmails(state, customerId, { canReadEmails, canReadCustomers }),
    [state, customerId, canReadEmails, canReadCustomers],
  );
  const needle = query.trim().toLowerCase();
  const filtered = React.useMemo(() => {
    if (!needle) return candidates;
    return candidates.filter(({ message }) =>
      `${message.subject || ''} ${message.from?.name || ''} ${message.from?.address || ''} ${(message.at || '').slice(0, 10)}`
        .toLowerCase()
        .includes(needle),
    );
  }, [candidates, needle]);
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
        const item = confirmationEmailItem(state, id, customerId, { canReadEmails, canReadCustomers });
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
                    const from = messageFromText(message);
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
                          label={<span>{message.subject || uiText('（无主题）')}</span>}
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
