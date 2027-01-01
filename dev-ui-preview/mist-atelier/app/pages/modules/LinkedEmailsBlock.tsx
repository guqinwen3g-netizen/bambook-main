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
  if (!session.hasPermission('emails:read')) return null;
  const allRows = allLinkedEmailsOf(state, link);
  const rows = allRows.slice(0, 20);
  const truncated = allRows.length > rows.length;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenNames = collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers });
  const maskText = (value: string) => (hiddenNames.length ? replaceHiddenCounterpartyNames(value, hiddenNames) : value);
  const canOpenEmails = !session.canAccessView || session.canAccessView(View.Emails);
  const canCompose = canOpenEmails && session.hasPermission('emails:write') && (state.email?.accounts || []).some(a => !a.removed);
  const linkAllowed = (item: EmailLink) =>
    (item.kind !== 'customer' || canReadCustomers) && (item.kind !== 'supplier' || canReadSuppliers);
  const composeLinks = [link, ...extraLinks]
    .filter(linkAllowed)
    .filter((item, index, list) => list.findIndex(x => x.kind === item.kind && x.id === item.id) === index)
    .filter(item => !!emailLinkTarget(state, item, { canReadCustomers, canReadSuppliers }));
  const openCompose = () => {
    const safeTo = (link.kind === 'customer' && !canReadCustomers) || (link.kind === 'supplier' && !canReadSuppliers) ? '' : defaultTo;
    setComposeIntent({ to: safeTo, subject: maskText(defaultSubject), links: composeLinks }, composeIntentScope(session, workspace?.id));
    go('emails');
  };
  const sep = interfaceLocale() === 'en-US' ? ', ' : '、';
  const action = canCompose ? <Button size="sm" variant="quiet" icon={Mail} onClick={openCompose}>{uiText('写邮件')}</Button> : undefined;
  const body = rows.length ? (
    <div className="mist-col" style={{ gap: 6 }} data-linked-emails={`${link.kind}:${link.id}`}>
      {rows.map(m => {
        const rawParty = m.folder === 'sent' ? ((m.to || []).map(t => t.name || t.address).join(sep) || '—') : (m.from?.name || m.from?.address || '—');
        const party = maskText(rawParty);
        const subjectText = m.subject ? maskText(m.subject) : uiText('（无主题）');
        const dateText = safeBusinessDate(m.at);
        return (
          <div key={m.id} className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {m.folder === 'sent' && <Pill tone="neutral">{uiText('已发')}</Pill>}
            {!m.read && m.folder !== 'sent' && <Pill tone="accent">{uiText('未读')}</Pill>}
            {canOpenEmails ? <TextLink preserveLabel onClick={() => go('emails', m.id)}>{subjectText}</TextLink> : <span>{subjectText}</span>}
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
