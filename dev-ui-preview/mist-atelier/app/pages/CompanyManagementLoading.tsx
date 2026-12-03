import React from 'react';
import { MistPage, PageHeader, Skeleton } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';

export function CompanyManagementLoading() {
  return <MistPage>
    <PageHeader title={uiText('公司管理')} />
    <div className="mist-wizard" role="status" aria-busy="true" aria-label={uiText('正在加载…')}>
      <div className="mist-vsteps" aria-hidden="true">
        {[64, 92, 76, 80].map(width => <Skeleton key={width} width={width} height={18} />)}
      </div>
      <div className="mist-col" style={{ gap: 14, paddingTop: 4 }} aria-hidden="true">
        <Skeleton width="38%" height={20} />
        {['86%', '74%', '92%', '80%'].map(width => <Skeleton key={width} width={width} height={14} />)}
      </div>
    </div>
  </MistPage>;
}
