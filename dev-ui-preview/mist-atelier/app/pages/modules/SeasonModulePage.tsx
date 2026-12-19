import React from 'react';
import { SeasonWorkbench } from './SeasonsPage';
import { MarketAttachments, MarketHistory } from './marketShared';

export function SeasonPage() {
  return <SeasonWorkbench attachments={(kind, row, locked) => <MarketAttachments kind={kind} row={row} locked={locked} bare />} history={id => <MarketHistory id={id} bare />} />;
}
