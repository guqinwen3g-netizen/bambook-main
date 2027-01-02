import React from 'react';
import { Mail } from 'lucide-react';
import { View } from '../../../../../types';
import { Button, Card, CardHeader, Pill, TextLink } from '../../../../../components/mist';
import { interfaceLocale, ui, uiText } from '../../../../../services/interfaceLanguage';
import { emailLinkTarget, type EmailLink, type EmailMessage } from '../../../../../server/src/shared/mistEmail';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { useNav } from '../../nav';
import { useMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { safeBusinessDate } from '../../runtime/businessClock';
import { collectHiddenCounterpartyNames, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from '../ConfirmationEmailPicker';
import { DetailBlock } from './pageKit';

export type LinkedEmailsBlockProps = {
  state: MistState;
  link: EmailLink;
  defaultTo?: string;
  defaultSubject?: string;
  extraLinks?: EmailLink[];
  variant?: 'block' | 'card';
  className?: string;
};

/** 仅消费经权限投影的 state.email.messages，按明确关联的 links 过滤展示；支持点击查看与一键写关联邮件。 */
export function allLinkedEmailsOf(state: MistState, link: EmailLink): EmailMessage[] {
  return (state.email?.messages || [])
    .filter(m => m.folder !== 'trash' && (m.links || []).some(l => l.kind === link.kind && l.id === link.id))
    .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
}

export function linkedEmailsOf(state: MistState, link: EmailLink): EmailMessage[] {
  return allLinkedEmailsOf(state, link).slice(0, 20);
}

export function LinkedEmailsBlock({ state, link, defaultTo = '', defaultSubject = '', extraLinks = [], variant = 'block', className }: LinkedEmailsBlockProps) {
  const { go } = useNav(), session = useMistSession(), { workspace } = useMistWorkspace();
  const canReadEmails = session.hasPermission('emails:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenSide = React.useMemo(
    () => hiddenSideContactData(state, canReadCustomers, canReadSuppliers),
    [state, canReadCustomers, canReadSuppliers],
  );
  const hiddenNames = React.useMemo(() => {
    const base = collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers });
    return [...new Set([...base, ...hiddenSide.hiddenTerms])].sort((a, b) => b.length - a.length);
  }, [state, canReadCustomers, canReadSuppliers, hiddenSide]);
  if (!canReadEmails) return null;
  const allRows = allLinkedEmailsOf(state, link);
  const rows = allRows.slice(0, 20);
  const truncated = allRows.length > rows.length;
  const maskText = (value: string) => (hiddenNames.length ? replaceHiddenCounterpartyNames(value, hiddenNames) : value);
  const extractEmailTokens = (raw?: string | null): string[] => {
    if (!raw) return [];
    const tokens = new Set<string>();
    for (const part of raw.split(/[,;，；]/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const bracketed = trimmed.match(/<([^<>]+)>/);
      if (bracketed?.[1]) tokens.add(bracketed[1].trim().toLowerCase());
      for (const m of trimmed.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
        tokens.add(m[0].toLowerCase());
      }
      tokens.add(trimmed.toLowerCase());
    }
    return [...tokens];
  };
  const isHiddenAddress = (addr?: string | null) => {
    const tokens = extractEmailTokens(addr);
    return tokens.some(norm => hiddenSide.customerEmails.has(norm) || hiddenSide.supplierEmails.has(norm));
  };
  const canOpenEmails = !session.canAccessView || session.canAccessView(View.Emails);
  const canCompose = canOpenEmails && session.hasPermission('emails:write') && (state.email?.accounts || []).some(a => !a.removed);
  const linkAllowed = (item: EmailLink) =>
    (item.kind !== 'customer' || canReadCustomers) && (item.kind !== 'supplier' || canReadSuppliers);
  const composeLinks = [link, ...extraLinks]
    .filter(linkAllowed)
    .filter((item, index, list) => list.findIndex(x => x.kind === item.kind && x.id === item.id) === index)
    .filter(item => !!emailLinkTarget(state, item, { canReadCustomers, canReadSuppliers }));
  const openCompose = () => {
    const safeTo = (link.kind === 'customer' && !canReadCustomers)
      || (link.kind === 'supplier' && !canReadSuppliers)
      || isHiddenAddress(defaultTo)
      || (defaultTo && maskText(defaultTo) !== defaultTo)
      ? ''
      : defaultTo;
    const safeSubject = defaultSubject && maskText(defaultSubject) !== defaultSubject ? '' : defaultSubject;
    setComposeIntent({ to: safeTo, subject: safeSubject, links: composeLinks }, composeIntentScope(session, workspace?.id));
    go('emails');
  };
  const sep = interfaceLocale() === 'en-US' ? ', ' : '、';
  const action = canCompose ? <Button size="sm" variant="quiet" icon={Mail} onClick={openCompose}>{uiText('写邮件')}</Button> : undefined;
  const body = rows.length ? (
    <div className="mist-col" style={{ gap: 6 }} data-linked-emails={`${link.kind}:${link.id}`}>
      {rows.map(m => {
        const touchesHidden = messageTouchesHiddenSide(state, m, canReadCustomers, canReadSuppliers, hiddenSide);
        const rawRecipients = m.folder === 'sent' ? (m.to || []) : (m.from ? [m.from] : []);
        const partyHidden = touchesHidden || rawRecipients.some(item => isHiddenAddress(item?.address));
        const rawParty = rawRecipients.map(t => {
          if (isHiddenAddress(t?.address)) return uiText('已隐藏');
          const label = t?.name || t?.address || '';
          return label ? maskText(label) : '';
        }).filter(Boolean).join(sep) || '—';
        const party = partyHidden ? uiText('已隐藏') : maskText(rawParty);
        const subjectText = touchesHidden ? uiText('已隐藏') : (m.subject ? maskText(m.subject) : uiText('（无主题）'));
        const dateText = safeBusinessDate(m.at);
        return (
          <div key={m.id} className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {m.folder === 'sent' && <Pill tone="neutral">{uiText('已发')}</Pill>}
            {!m.read && m.folder !== 'sent' && <Pill tone="accent">{uiText('未读')}</Pill>}
            {canOpenEmails && !touchesHidden ? <TextLink preserveLabel onClick={() => go('emails', m.id)}>{subjectText}</TextLink> : <span>{subjectText}</span>}
            <span className="mist-spacer" />
            <small className="mist-muted">{dateText ? `${party} · ${dateText}` : party}</small>
          </div>
        );
      })}
      {truncated && <small className="mist-muted" data-linked-emails-truncated={`${link.kind}:${link.id}`}>{ui`仅显示最近 ${rows.length} 封`}</small>}
    </div>
  ) : (
    <span className="mist-muted" data-linked-emails-empty={`${link.kind}:${link.id}`}>{uiText('暂无关联邮件')}</span>
  );

  if (variant === 'card') {
    return (
      <Card as="section" className={className}>
        <CardHeader title={ui`关联邮件 · ${allRows.length}`} tools={action} />
        <div className="mist-card-body mist-col">{body}</div>
      </Card>
    );
  }
  return <DetailBlock title={ui`关联邮件 · ${allRows.length}`} aside={action}>{body}</DetailBlock>;
}
