import React from 'react';
import { SupplierWorkbench } from './SuppliersPage';
import { MarketAttachments, MarketHistory } from './marketShared';

export function SupplierPage() {
  return <SupplierWorkbench attachments={(r, locked) => <MarketAttachments kind="supplier" row={r} locked={locked} bare />} history={id => <MarketHistory id={id} bare />} />;
}
