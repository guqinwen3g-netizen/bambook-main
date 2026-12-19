import React from 'react';
import { RelationWorkbench } from './RelationsPage';
import { MarketAttachments, MarketHistory } from './marketShared';

export function RelationPage() {
  return <RelationWorkbench attachments={(r, locked) => <MarketAttachments kind="relation" row={r} locked={locked} bare />} history={id => <MarketHistory id={id} domain="market.relation" bare />} />;
}
