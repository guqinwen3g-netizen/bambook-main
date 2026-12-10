import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { needsSoftwareGuide, resetManualKnowledgeCache, searchManualGuides, viewDisplayLabel } from './manualKnowledge';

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

  it('covers updated core views and builtin guides for internal fabric, team privacy, email sync, and claims/quote changes', () => {
    for (const view of ['emails', 'products', 'risks', 'claims', 'marketing', 'business-tools']) {
      expect(viewDisplayLabel(view)).toBeTruthy();
    }
    const internal = searchManualGuides('内部面料供料怎么分配、发料和工厂点收？', { currentView: 'orders/detail' });
    expect(internal[0]?.content).toContain('登记点收');

    const privacy = searchManualGuides('同组可见数据范围下为什么看不到其他组客户的联系人？防撞单怎么生效？', { currentView: 'crm' });
    expect(privacy[0]?.content).toContain('联系人');

    const email = searchManualGuides('智能邮箱怎么接入配置和开启自动收件？原邮箱同步失败怎么办？', { currentView: 'emails' });
    expect(email[0]?.content).toContain('自动收件');

    const claims = searchManualGuides('售后索赔怎么对供应商追偿并在应付票据登记索赔扣款？', { currentView: 'claims' });
    expect(claims[0]?.content).toContain('登记索赔扣款');
  });

  it('ignores an empty wiki/ directory without pages or sop subdirectories when locating real wiki docs (P2)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-knowledge-wiki-'));
    fs.mkdirSync(path.join(tmpDir, 'wiki'));
    const origCwd = process.cwd();
    try {
      process.chdir(tmpDir);
      resetManualKnowledgeCache();
      // 空 wiki/ 不含 pages/sop，应跳过并继续命中仓库真实 wiki/pages 或 wiki/sop 章节
      const hits = searchManualGuides('退税率版本 报关单放行 专票 操作步骤', { limit: 5 });
      expect(hits.some(h => h.id.startsWith('wiki:'))).toBe(true);
    } finally {
      process.chdir(origCwd);
      resetManualKnowledgeCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
