import { describe, expect, it } from 'vitest';
import { needsSoftwareGuide, searchManualGuides } from './manualKnowledge';

describe('manualKnowledge software operation retrieval', () => {
  it('detects UI/operation questions without triggering on generic chat', () => {
    expect(needsSoftwareGuide('为什么登记退税申报按钮是灰色的？去哪核对专票？')).toBe(true);
    expect(needsSoftwareGuide('成品面料直采怎么出运？')).toBe(true);
    expect(needsSoftwareGuide('你能做什么')).toBe(false);
    expect(needsSoftwareGuide('下一步怎么办', 'customs')).toBe(true);
  });

  it('retrieves accurate export rebate and VAT special invoice guidance', () => {
    const hits = searchManualGuides('为什么登记退税申报按钮是灰色的，提示暂无可配专票怎么处理？', { currentView: 'customs' });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].title).toContain('退税');
    expect(hits[0].content).toContain('核对票种');
    expect(hits[0].content).toContain('增值税专用发票');
  });

  it('retrieves direct fabric shipping vs staged outsourcing and structured rolls guidance', () => {
    const hits = searchManualGuides('成品面料直采要不要建委外加工单？码单怎么批量录入？');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].content).toContain('成品面料直采');
    expect(hits[0].content).toContain('批量生成');
  });

  it('retrieves FX settlement and missing-rate order profitability guidance', () => {
    const hits = searchManualGuides('报表中心订单核算显示缺汇率怎么处理？去哪登记结汇？', { currentView: 'reports' });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.map(h => h.content).join('\n')).toContain('账户与余额');
  });

  it('deduplicates by module so cross-module compound questions retrieve both topics', () => {
    const hits = searchManualGuides('登记退税申报按钮灰色提示暂无可配专票怎么办？另外成品面料直采要不要建委外加工单？', { currentView: 'reports', limit: 3 });
    const combined = hits.map(h => `${h.title}\n${h.content}`).join('\n');
    expect(combined).toContain('核对票种');
    expect(combined).toContain('成品面料直采');
  });
});
