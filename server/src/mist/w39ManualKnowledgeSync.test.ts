import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_OBJECT_TYPES } from './agentRead';
import { MIST_COMMAND_CATALOG } from './agentCommandCatalog';
import { agentTaskLimits } from './agentLimits';
import {
  isPureSoftwareGuideQuestion,
  listBuiltinGuides,
  resetManualKnowledgeCache,
  searchManualGuides,
} from './manualKnowledge';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const PERM_CODE_RE = /\b[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

afterEach(() => {
  resetManualKnowledgeCache();
});

describe('Wave 39 Track 4: Wave 38 offline manuals and BUILTIN_GUIDES sync', () => {
  it('syncs all 5 offline manual files with Wave 38 rules, preserves verifiedCommit frontmatter, and leaks zero permission codes', () => {
    const wiki10 = readRepoFile('wiki/pages/10-公司初始化组织与多小组权限.md');
    const wiki20 = readRepoFile('wiki/pages/20-我的工作审批与日程.md');
    const wiki72 = readRepoFile('wiki/pages/72-财务核销结账与报表.md');
    const wiki75 = readRepoFile('wiki/pages/75-风险合规与售后索赔.md');
    const sopSig = readRepoFile('wiki/sop/signatures-and-seals.md');

    // Preserve verifiedCommit frontmatter structure for Stage 2 alignment
    for (const [name, content] of [
      ['wiki/pages/10', wiki10],
      ['wiki/pages/20', wiki20],
      ['wiki/pages/72', wiki72],
      ['wiki/pages/75', wiki75],
    ]) {
      expect(content, `${name} missing verifiedCommit frontmatter`).toMatch(/^verifiedCommit:\s*[0-9a-f]{7,40}$/m);
    }

    // 1. 10-公司初始化组织与多小组权限.md
    expect(wiki10).toContain('本公司当前岗位授权部门');
    expect(wiki10).toContain('调至「公司顶层」时不再回退至旧部门归属');
    expect(wiki10).toContain('自动卸任其非目标部门的主管职务与小组长职务');
    expect(wiki10).toContain('原子清空其在本公司的全部部门主管与小组长职务');
    expect(wiki10).toContain('首次采购/委外加工合同承诺审批严禁申请人自审');
    expect(wiki10).toContain('全员失活');
    expect(wiki10).toContain('无需等待 24 小时');
    expect(wiki10).toContain('即时触发 **30 天滑动续期**');
    expect(wiki10).toContain('正式云端公开入口默认直连服务端');
    expect(wiki10).toContain('请勿勾选「保持登录」');
    expect(wiki10).toContain('不写入持久本地存储');
    expect(wiki10).toContain('重置 **60 秒**重发冷却锁');

    // 2. 20-我的工作审批与日程.md & wiki/sop/signatures-and-seals.md
    expect(wiki20).toContain('整数分精确累加');
    expect(wiki20).toContain('已确认未结清发票明细列表完全同源对齐');
    expect(wiki20).toContain('即时补位');
    expect(wiki20).toContain('无需等待 24 小时');
    expect(wiki20).toContain('全员失活');
    expect(wiki20).toContain('仍有至少 1 人有效在职持权，则严格保持原冻结名单不变');
    expect(wiki20).toContain('服务端写侧实时复核操作人的当前有效审批资格');
    expect(wiki20).toContain('10 类审批');
    expect(wiki20).toContain('首次采购承诺严禁申请人自审');

    expect(sopSig).toContain('首次承诺严禁申请人自审');
    expect(sopSig).toContain('全员失活');
    expect(sopSig).toContain('即时补位');
    expect(sopSig).toContain('无需等待 24 小时');
    expect(sopSig).toContain('写侧实时复核操作人的有效审批资格');
    expect(sopSig).toContain('10 类审批');

    // 3. 72-财务核销结账与报表.md
    expect(wiki72).toContain('精确整数分换算');
    expect(wiki72).toContain('订单定金、客户余额与信用证专款上限');
    expect(wiki72).toContain('订单净可收上限');
    expect(wiki72).toContain('改登回客户余额或释放');
    expect(wiki72).toContain('付款方关系依据');
    expect(wiki72).toContain('售后实物退货净出口数量扣减与全退阻断');
    expect(wiki72).toContain('全额售后实物退货（净出口数量为 0）');

    // 4. 75-风险合规与售后索赔.md
    expect(wiki75).toContain('开发打样费发票、独立客户索样样品费发票与期初未结应收');
    expect(wiki75).toContain('具备该发票可见权限的责任人');
    expect(wiki75).toContain('同步查看并接手处置');

    // 5. Zero internal English permission codes across all 5 files
    for (const [name, content] of [
      ['wiki/pages/10', wiki10],
      ['wiki/pages/20', wiki20],
      ['wiki/pages/72', wiki72],
      ['wiki/pages/75', wiki75],
      ['wiki/sop/signatures-and-seals', sopSig],
    ]) {
      expect(content, `${name} leaked internal permission code`).not.toMatch(PERM_CODE_RE);
    }
  });

  it('syncs all 7 BUILTIN_GUIDES entries with Wave 38 facts, zero permission codes, and zero literal markdown **', () => {
    const byId = new Map(listBuiltinGuides().map(item => [item.id, item]));

    // 1. builtin:approval-authorities
    const authGuide = byId.get('builtin:approval-authorities');
    expect(authGuide).toBeTruthy();
    expect(authGuide!.content).toContain('首次采购/委外加工合同承诺审批严禁申请人自审');
    expect(authGuide!.content).toContain('仍有至少 1 人有效在职持权');
    expect(authGuide!.content).toContain('全员离职、停用或失权');
    expect(authGuide!.content).toContain('即时补位升为主待办（无需等待 24 小时）');

    // 2. builtin:approvals-workflow
    const flowGuide = byId.get('builtin:approvals-workflow');
    expect(flowGuide).toBeTruthy();
    expect(flowGuide!.content).toContain('首次采购/委外加工合同承诺审批严禁申请人自审');
    expect(flowGuide!.content).toContain('全员失活');
    expect(flowGuide!.content).toContain('仍有至少 1 人有效在职持权');
    expect(flowGuide!.content).toContain('即时补位升为主待办，无需等待 24 小时');
    expect(flowGuide!.content).toContain('服务端写侧实时复核操作人的当前有效审批资格');
    expect(flowGuide!.content).toContain('共 10 类审批');

    // 3. builtin:customs-export-rebate
    const customsGuide = byId.get('builtin:customs-export-rebate');
    expect(customsGuide).toBeTruthy();
    expect(customsGuide!.content).toContain('售后实物退货');
    expect(customsGuide!.content).toContain('净出口数量为 0');
    expect(customsGuide!.content).toContain('缺失订单明细行关联');

    // 4. builtin:rebate-split-allocation
    const splitGuide = byId.get('builtin:rebate-split-allocation');
    expect(splitGuide).toBeTruthy();
    expect(splitGuide!.content).toContain('净出口数量 / max(采购量, 原总出运量)');
    expect(splitGuide!.content).toContain('不抬高同合同其他批次额度');
    expect(splitGuide!.content).toContain('净出口数量为 0');

    // 5. builtin:finance-receipts-fx-close
    const financeGuide = byId.get('builtin:finance-receipts-fx-close');
    expect(financeGuide).toBeTruthy();
    expect(financeGuide!.content).toContain('精确整数分位计算');
    expect(financeGuide!.content).toContain('付款方关系依据');
    expect(financeGuide!.content).toContain('订单净可收上限');
    expect(financeGuide!.content).toContain('改登回客户余额或释放');
    expect(financeGuide!.content).toContain('应收待核销');

    // 6. builtin:team-privacy-scope
    const teamGuide = byId.get('builtin:team-privacy-scope');
    expect(teamGuide).toBeTruthy();
    expect(teamGuide!.content).toContain('本公司当前岗位授权部门为唯一准绳');
    expect(teamGuide!.content).toContain('调至「公司顶层」不回退旧部门归属');
    expect(teamGuide!.content).toContain('自动卸任非目标部门的主管及小组长职务');
    expect(teamGuide!.content).toContain('原子清空其在本公司的全部部门主管与小组长职务');
    expect(teamGuide!.content).toContain('无订单应收发票');

    // 7. builtin:remember-me-and-xiaozhu-stream
    const authStreamGuide = byId.get('builtin:remember-me-and-xiaozhu-stream');
    expect(authStreamGuide).toBeTruthy();
    expect(authStreamGuide!.content).toContain('即时触发 30 天滑动续期');
    expect(authStreamGuide!.content).toContain('正式云端公开入口默认直连服务端');
    expect(authStreamGuide!.content).toContain('公共或共享设备请勿勾选「保持登录」');
    expect(authStreamGuide!.content).toContain('不落盘写入持久本地存储');
    expect(authStreamGuide!.content).toContain('重置 60 秒冷却锁');

    // Retrieval checks via searchManualGuides
    const approvalHits = searchManualGuides('首次采购承诺审批能不能自审？审批人全员失活或首顺位失活怎么接替补位？', {
      currentView: 'approvals',
      limit: 3,
    });
    expect(approvalHits.some(h => h.id === 'builtin:approvals-workflow' || h.id === 'builtin:approval-authorities')).toBe(true);

    const rebateHits = searchManualGuides('出口退税遇售后实物退货怎么扣减净出口数量？全额退货为什么阻断？', {
      currentView: 'customs',
      limit: 3,
    });
    expect(rebateHits.some(h => h.id === 'builtin:rebate-split-allocation' || h.id === 'builtin:customs-export-rebate')).toBe(true);

    const financeHits = searchManualGuides('预收归属订单净可收上限和套牢改登客户余额怎么处理？异名第三方代付付款方关系依据怎么填？', {
      currentView: 'payment-vouchers',
      limit: 3,
    });
    expect(financeHits.some(h => h.id === 'builtin:finance-receipts-fx-close')).toBe(true);

    const scopeHits = searchManualGuides('跨部门调岗自动卸任部门主管和小组长怎么生效？无订单应收发票关联风险谁能看到？', {
      currentView: 'hr',
      limit: 3,
    });
    expect(scopeHits.some(h => h.id === 'builtin:team-privacy-scope')).toBe(true);

    const rememberHits = searchManualGuides('保持登录 30 天启动唤醒滑动续期和公共设备不勾选有什么区别？邮件发送失败 60 秒冷却怎么重置？', {
      currentView: 'account',
      limit: 3,
    });
    expect(rememberHits.some(h => h.id === 'builtin:remember-me-and-xiaozhu-stream')).toBe(true);

    // Zero internal permission codes and zero literal ** across all 7 synced builtin guides
    for (const id of [
      'builtin:approval-authorities',
      'builtin:approvals-workflow',
      'builtin:customs-export-rebate',
      'builtin:rebate-split-allocation',
      'builtin:finance-receipts-fx-close',
      'builtin:team-privacy-scope',
      'builtin:remember-me-and-xiaozhu-stream',
    ]) {
      const entry = byId.get(id)!;
      expect(entry.content, `${id} leaked internal permission code`).not.toMatch(PERM_CODE_RE);
      expect(entry.content, `${id} contains literal markdown **`).not.toContain('**');
    }
  });

  it('maintains anti-blinding discipline on Wave 38 business queries without touching GUIDE_INTENT_RE', () => {
    const antiBlindingQueries = [
      '查一下采购合同 CG-2612-001 现在的审批人名单是谁',
      '帮我看看本月有哪些出口退税因为售后实物退货被扣减了多少',
      '订单 SO-2612-008 的预收归属净可收上限还剩多少美元',
      '查一下今天有哪些异名付款方水单还没填付款方关系依据',
      '列出当前所有逾期未收的无订单开发打样费发票风险有哪些',
      '帮我查一下张伟调岗后目前还担任哪个部门的主管',
      '上个月有几笔审批是全员失活后自动接替处理的',
      '今天首页应收待核销一共还有多少钱几张发票',
      '把这笔水单 BR-2612-005 改登回客户余额',
      '查一下有哪些已停用账号还挂着小组长职务',
    ];
    const views = ['home', 'approvals', 'customs', 'payment-vouchers', 'risks', 'hr', 'account'] as const;

    for (const q of antiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified business query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} misclassified business query: ${q}`).toBe(false);
      }
    }

    // Positive pure software-guide queries still match existing GUIDE_INTENT_RE
    expect(isPureSoftwareGuideQuestion('首次采购合同审批为什么不能自审？怎么配置审批人？', 'approvals')).toBe(true);
    expect(isPureSoftwareGuideQuestion('跨币种核销怎么填付款方关系依据？', 'payment-vouchers')).toBe(true);
    expect(isPureSoftwareGuideQuestion('公共电脑上保持登录 30 天怎么保护会话？', 'account')).toBe(true);
  });

  it('W3-C P0-2: aligns drifted module labels, counts (76/421) and step limit (200) to live source truth across wiki files with zero permission codes', () => {
    expect(AGENT_OBJECT_TYPES.length).toBe(76);
    expect(MIST_COMMAND_CATALOG.length).toBe(421);
    expect(agentTaskLimits().steps).toBe(200);

    const wikiReadme = readRepoFile('wiki/README.md');
    const salesMgr = readRepoFile('wiki/roles/sales_manager.md');
    const admin = readRepoFile('wiki/roles/admin.md');
    const finance = readRepoFile('wiki/roles/finance.md');
    const indexGuide = readRepoFile('wiki/pages/00-阅读指引.md');
    const platformAi = readRepoFile('wiki/sop/platform-ai.md');
    const agentTasks = readRepoFile('wiki/sop/agent-tasks.md');
    const agentConnections = readRepoFile('wiki/sop/agent-connections.md');

    expect(salesMgr).toContain('业务全景');
    expect(salesMgr).not.toContain('全景看板');
    expect(admin).toContain('业务全景');
    expect(admin).not.toContain('全景看板');
    expect(admin).toContain('印章');
    expect(admin).toContain('设置记录');
    expect(admin).toContain('审计日志');
    expect(finance).toContain('账户与余额 → 应付与账务 → 凭证导出');
    expect(indexGuide).toContain('数字档案');
    expect(indexGuide).toContain('公司管理 → 印章');
    expect(wikiReadme).toContain('76 类');
    expect(wikiReadme).toContain('421 条');
    expect(wikiReadme).not.toContain('62 类');
    expect(platformAi).toContain('76 类');
    expect(platformAi).toContain('421 条');
    expect(platformAi).not.toContain('73 类');
    expect(platformAi).not.toContain('444 条');
    expect(platformAi).toContain('待我确认的 Agent 提议');
    expect(agentTasks).toContain('76 类');
    expect(agentTasks).toContain('421 条');
    expect(agentTasks).not.toContain('73 类');
    expect(agentTasks).not.toContain('444 条');
    expect(agentTasks).toContain('默认最多 200 次业务步骤/工具调用（可按服务端配置调整）');
    expect(agentTasks).not.toContain('四十次');
    expect(agentTasks).toContain('待我确认的 Agent 提议');
    expect(agentConnections).toContain('76 类');
    expect(agentConnections).toContain('421 条');
    expect(agentConnections).not.toContain('73 类');
    expect(agentConnections).not.toContain('444 条');

    for (const [name, content] of [
      ['wiki/README.md', wikiReadme],
      ['wiki/roles/sales_manager.md', salesMgr],
      ['wiki/roles/admin.md', admin],
      ['wiki/roles/finance.md', finance],
      ['wiki/pages/00-阅读指引.md', indexGuide],
      ['wiki/sop/platform-ai.md', platformAi],
      ['wiki/sop/agent-tasks.md', agentTasks],
      ['wiki/sop/agent-connections.md', agentConnections],
    ]) {
      expect(content, `${name} leaked internal permission code`).not.toMatch(PERM_CODE_RE);
    }
  });
});
