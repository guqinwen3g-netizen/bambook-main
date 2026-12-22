import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPureSoftwareGuideQuestion, listBuiltinGuides, needsSoftwareGuide, preloadManualGuidesForQuestion, resetManualKnowledgeCache, sanitizeGuideContentForStaff, searchManualGuides, viewDisplayLabel } from './manualKnowledge';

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

  it('retrieves all 5 newly added builtin guides (domestic VAT, split rebate, order confirmation email, company bank audit, shipping sample basis)', () => {
    const domestic = searchManualGuides('纯内销订单怎么开具国内含税发票 DVI？内销核算怎么算毛利？', { currentView: 'invoices' });
    expect(domestic[0]?.id).toBe('builtin:domestic-trade-vat-invoice');
    expect(domestic[0]?.content).toContain('DVI-*');

    const splitRebate = searchManualGuides('一票专票分批出运怎么拆配多张报关单退税？首批未建二批前怎么防超报？', { currentView: 'customs' });
    expect(splitRebate[0]?.id).toBe('builtin:rebate-split-allocation');
    expect(splitRebate[0]?.content).toContain('最大余数法');

    const confirmMail = searchManualGuides('订单没有 PO 原件怎么用确认邮件提交审批？确认邮件为什么不能彻底删除？', { currentView: 'orders/detail' });
    expect(confirmMail[0]?.id).toBe('builtin:order-confirmation-email');
    expect(confirmMail[0]?.content).toContain('email.purge');

    const bankAudit = searchManualGuides('修改公司资料与单据抬头里的收款银行信息为什么必须填银行信息变更原因？审计里怎么看？', { currentView: 'company-settings' });
    expect(bankAudit[0]?.id).toBe('builtin:company-bank-audit');
    expect(bankAudit[0]?.content).toContain('公司资料与单据抬头');
    expect(bankAudit[0]?.content).toContain('只读预览');
    expect(bankAudit[0]?.content).toContain('银行信息变更原因');

    const shippingSample = searchManualGuides('船样数量口径默认选什么？怎么在出运页原地修改、原地签发 CI/PL 和一键建报关草稿？', { currentView: 'shipments' });
    expect(shippingSample[0]?.id).toBe('builtin:shipping-sample-basis-and-inline-docs');
    expect(shippingSample[0]?.content).toContain('默认选中');
    expect(shippingSample[0]?.content).toContain('原地修改数量口径');
    expect(shippingSample[0]?.content).toContain('一键建报关草稿');
  });

  it('covers Wave 4 updates: inline handwritten approval bar, production inline sample/QC, shipment inline docs consistency, domestic shipping, and new intent keywords', () => {
    for (const q of [
      '哪些页面支持原地审批？',
      '手写审批条在哪？',
      '一键建报关草稿怎么用？',
      '多张核销按到期日顺次填满',
      '部门主管调岗会自动卸任吗？',
    ]) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }

    const inlineApproval = searchManualGuides('哪 6 处单据详情页支持顶部原地手写审批条？7 类合同资金手写签字要求变了吗？', { currentView: 'approvals' });
    expect(inlineApproval[0]?.id).toBe('builtin:inline-handwritten-approval');
    expect(inlineApproval[0]?.content).toContain('销售订单');
    expect(inlineApproval[0]?.content).toContain('库存批次盘点');
    expect(inlineApproval[0]?.content).toContain('7 类');

    const production = searchManualGuides('生产进度分支详情页能不能原地登记产前样和查看最新 QC 报告并确认？', { currentView: 'production-board' });
    expect(production[0]?.id).toBe('builtin:garment-production-qc');
    expect(production[0]?.content).toContain('原地快捷登记产前样');
    expect(production[0]?.content).toContain('原地查看最新 QC 报告');

    const shipmentFlow = searchManualGuides('按批次货运出运装箱后怎么原地签发 CI/PL 并一键建报关草稿后离港？', { currentView: 'shipments' });
    expect(shipmentFlow.some(h => h.id === 'builtin:shipment-docs-departure')).toBe(true);
    const dep = shipmentFlow.find(h => h.id === 'builtin:shipment-docs-departure')!;
    expect(dep.content).toContain('在出运详情原地生成、预览并加盖电子公章签发 CI/PL');
    expect(dep.content).toContain('一键建报关草稿');

    const domestic = searchManualGuides('纯内销国内发运走什么流程？要填国际贸易术语和起运港吗？', { currentView: 'shipments' });
    expect(domestic[0]?.id).toBe('builtin:domestic-trade-vat-invoice');
    expect(domestic[0]?.content).toContain('国内发货签收流程');
    expect(domestic[0]?.content).toContain('免填国际贸易术语及起运/目的港');
    expect(domestic[0]?.content).toContain('禁止内外销混装同票出运');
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

  it('covers Track N guides: shipping plans, multi-due/orderDate/consigneePerShipment/externalRef/batch drafts, and intent keywords', () => {
    for (const q of [
      '出运计划',
      '发货计划',
      '条目交期',
      '下单日期',
      '多收货方',
      '批量确认草稿',
      '外部发票号',
    ]) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }

    const plans = searchManualGuides('货运管理出运计划怎么跨同客户多PO排期并一键转正式出运？对应命令和MCP对象是什么？', { currentView: 'shipments' });
    expect(plans[0]?.id).toBe('builtin:shipping-plans');
    expect(plans[0]?.content).toContain('待发余量池');
    expect(plans[0]?.content).toContain('SHP-*');
    expect(plans[0]?.content).toContain('fulfillment.shippingPlans.save');
    expect(plans[0]?.content).toContain('fulfillment.shippingPlans.cancel');
    expect(plans[0]?.content).toContain('shipping_plan');

    const multi = searchManualGuides('订单怎么设下单日期和条目独立交期？多收货方、外部发票号和批量确认草稿怎么用？', { currentView: 'orders/detail' });
    expect(multi[0]?.id).toBe('builtin:multi-due-consignee-batch-drafts');
    expect(multi[0]?.content).toContain('orderDate');
    expect(multi[0]?.content).toContain('consigneePerShipment');
    expect(multi[0]?.content).toContain('externalRef');
    expect(multi[0]?.content).toContain('一键批量确认');

    for (const q of ['面料核价', '工艺核价', '核价标准', '用毛率', '原料单价', '偏差比价']) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }
    const costing = searchManualGuides('面料工艺核价标准和原料单价在哪配置？小竹服务端算价工具怎么用？', { currentView: 'pricing' });
    expect(costing[0]?.id).toBe('builtin:fabric-costing-engine');
    expect(costing[0]?.content).toContain('服务端只读算价工具');
    expect(costing[0]?.content).not.toContain('bambook_fabric_cost_calc');
    expect(costing[0]?.content).toContain('核价管理权限');
    expect(costing[0]?.content).not.toContain('pricing:admin');
    expect(costing[0]?.content).toContain('绝不泄露');
  });

  it('covers Wave 6 updates: remember-me 30d 503 protection, 7 safe draft batch queue, SSE 15s keepalive', () => {
    for (const q of ['保持登录', '安全草稿', '保活心跳']) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }
    const remember = searchManualGuides('勾选保持登录 30 天遇 503 会掉登录吗？小竹 SSE 保活心跳是多少秒？', { currentView: 'assistant' });
    expect(remember[0]?.id).toBe('builtin:remember-me-and-xiaozhu-stream');
    expect(remember[0]?.content).toContain('503');
    expect(remember[0]?.content).toContain('15 秒');
    expect(remember[0]?.content).toContain('至多 25 条');
  });

  it('retrieves zero-knowledge onboarding, end-to-end order fulfillment next steps, deterministic Excel batch import, and colloquial fabric costing / shipping plan queries', () => {
    for (const q of [
      '我是新员工刚入职怎么上手？',
      '订单审批通过后下一步做什么？',
      '怎么用 Excel 批量导入订单？',
      '怎么算布价？',
      '大货没做完能先排船期合并发货吗？',
    ]) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }

    const onboarding = searchManualGuides('我是新员工刚入职，业务员和跟单每天打开系统先做什么怎么快速上手？', { currentView: 'home' });
    expect(onboarding[0]?.id).toBe('builtin:new-hire-role-quickstart');
    expect(onboarding[0]?.content).toContain('我的工作');
    expect(onboarding[0]?.content).toContain('跨页连续原地 AI 彩色流光引导');
    expect(onboarding[0]?.content).not.toContain('使用手册');
    expect(onboarding[0]?.content).not.toContain('点右下角');
    expect(onboarding[0]?.content).not.toContain('小竹');
    expect(onboarding[0]?.content).toContain('批量导入');

    const fullFlow = searchManualGuides('订单审批通过后下一步做什么？从报价转单到采购生产出运收款全链路怎么流转？', { currentView: 'orders/detail' });
    expect(fullFlow[0]?.id).toBe('builtin:order-fulfillment-next-step-map');
    expect(fullFlow[0]?.content).toContain('出运计划');
    expect(fullFlow[0]?.content).toContain('转正式出运');

    const excelImport = searchManualGuides('怎么用 Excel CSV 模板批量导入 30 单订单和批量导入面料原料参考价？', { currentView: 'orders' });
    expect(excelImport[0]?.id).toBe('builtin:excel-deterministic-batch-import');
    expect(excelImport[0]?.content).toContain('订单办理权限');
    expect(excelImport[0]?.content).toContain('核价管理权限');
    expect(excelImport[0]?.content).not.toContain('orders:write');
    expect(excelImport[0]?.content).not.toContain('pricing:admin');
    expect(excelImport[0]?.content).toContain('至多 25 条');

    const colloquialCost = searchManualGuides('新手问怎么算布价和算面料成本？', { currentView: 'pricing' });
    expect(colloquialCost[0]?.id).toBe('builtin:fabric-costing-engine');
    expect(colloquialCost[0]?.content).toContain('服务端只读算价工具');
    expect(colloquialCost[0]?.content).not.toContain('bambook_fabric_cost_calc');

    const colloquialPlan = searchManualGuides('大货还没做完能不能先排船期把多张单合并发货？', { currentView: 'shipments' });
    expect(colloquialPlan[0]?.id).toBe('builtin:shipping-plans');
    expect(colloquialPlan[0]?.content).toContain('待发余量池');
  });

  it('preloads pure software-guide questions (including colloquial onboarding and fabric costing path) without leaking technical permission codes', () => {
    const prodPrompt = '请简述面料工艺核价、维护原料参考价及生成报价的操作路径。';
    expect(needsSoftwareGuide(prodPrompt, 'manual')).toBe(true);
    expect(isPureSoftwareGuideQuestion(prodPrompt, 'manual')).toBe(true);
    const prodHits = preloadManualGuidesForQuestion(prodPrompt, { currentView: 'manual', limit: 3 });
    expect(prodHits.length).toBeGreaterThan(0);
    expect(prodHits[0]?.id).toBe('builtin:fabric-costing-engine');

    const newHirePrompt = '我是新来的面料业务员，客户刚发来询价，我在系统里从哪一步开始？';
    expect(needsSoftwareGuide(newHirePrompt, 'home')).toBe(true);
    expect(isPureSoftwareGuideQuestion(newHirePrompt, 'home')).toBe(true);
    const newHireHits = preloadManualGuidesForQuestion(newHirePrompt, { currentView: 'home', limit: 3 });
    expect(newHireHits.length).toBeGreaterThan(0);
    expect(newHireHits.some(h => h.id === 'builtin:new-hire-role-quickstart' || h.id === 'builtin:order-fulfillment-next-step-map')).toBe(true);

    // Business data lookup/write queries must NOT be classified as pure manual-only questions.
    expect(isPureSoftwareGuideQuestion('查一下 SO-26-001 的出运和报价状态')).toBe(false);
    expect(isPureSoftwareGuideQuestion('帮我盘点公司目前所有订单的营收、已收汇和履约风险')).toBe(false);
    expect(isPureSoftwareGuideQuestion('帮我新建一张面料报价草稿')).toBe(false);
    expect(preloadManualGuidesForQuestion('查一下 SO-26-001 怎么出运')).toEqual([]);

    // Verify no builtin guide content exposes internal technical permission codes.
    const allBuiltinHits = [
      ...searchManualGuides('批量导入 订单 原料参考价', { limit: 5 }),
      ...searchManualGuides('面料工艺核价 核价标准 报价', { limit: 5 }),
      ...searchManualGuides('收款 核销 结汇 信用证', { limit: 5 }),
      ...searchManualGuides('公司资料 银行信息 审计', { limit: 5 }),
      ...searchManualGuides('自动规则 立即试跑 预设模板', { limit: 5 }),
      ...searchManualGuides('撤销签字 手写签字 重签', { limit: 5 }),
    ];
    for (const hit of allBuiltinHits) {
      expect(hit.content).not.toMatch(/\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i);
    }
  });

  it('covers Wave 11–12 sync: 19-module AI guide, English PO import & duplicate PO links, order cost traceability, signature undo, and Xiaozhu automation presets/try-run', () => {
    for (const q of [
      '自动规则',
      '立即试跑',
      '撤销签字',
      '核价追溯',
      '来源报价',
      '英文PO',
      '重复PO',
      '流光引导',
    ]) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }

    const aiGuide = searchManualGuides('全站核心业务模块跨页流光引导怎么用？折叠的侧栏会自动展开吗？', { currentView: 'home' });
    expect(aiGuide[0]?.id).toBe('builtin:new-hire-role-quickstart');
    expect(aiGuide[0]?.content).toContain('自动展开折叠的侧栏导航分组');
    expect(aiGuide[0]?.content).not.toContain('使用手册');
    expect(aiGuide[0]?.content).not.toContain('小竹');

    const englishPo = searchManualGuides('客户发来的英文PO表（PO#、Style No.、Unit Price (USD)、Ship Date、ETD、Color）能直接批量导入吗？重复PO和补齐PO附件怎么操作？', { currentView: 'orders' });
    expect(englishPo[0]?.id).toBe('builtin:excel-deterministic-batch-import');
    expect(englishPo[0]?.content).toContain('PO#');
    expect(englishPo[0]?.content).toContain('Style No.');
    expect(englishPo[0]?.content).toContain('Unit Price (USD)');
    expect(englishPo[0]?.content).toContain('打开已有草稿');
    expect(englishPo[0]?.content).toContain('补齐 PO 附件与提审');

    const costTrace = searchManualGuides('订单详情页的来源报价与核价依据追溯卡片怎么看专业核算和退税定价快照？会输出到对外客户单据吗？', { currentView: 'orders/detail' });
    expect(costTrace[0]?.id).toBe('builtin:fabric-costing-engine');
    expect(costTrace[0]?.content).toContain('来源报价与核价依据');
    expect(costTrace[0]?.content).toContain('退税定价快照');
    expect(costTrace[0]?.content).toContain('查看来源报价');
    expect(costTrace[0]?.content).toContain('绝不泄露');

    const sigUndo = searchManualGuides('审批手写签字板写错最后一笔能撤销吗？不想全部清空重签怎么办？', { currentView: 'approvals' });
    expect(sigUndo[0]?.id).toBe('builtin:inline-handwritten-approval');
    expect(sigUndo[0]?.content).toContain('撤销');
    expect(sigUndo[0]?.content).toContain('逐笔撤回');

    const automations = searchManualGuides('小竹自动模式有哪些高频外贸预设模板？新建规则后怎么立即试跑？', { currentView: 'assistant' });
    expect(automations[0]?.id).toBe('builtin:xiaozhu-automations');
    expect(automations[0]?.content).toContain('新邮件整理');
    expect(automations[0]?.content).toContain('到账核对');
    expect(automations[0]?.content).toContain('交期临近提醒');
    expect(automations[0]?.content).toContain('每日工作汇总');
    expect(automations[0]?.content).toContain('立即试跑');
    expect(automations[0]?.content).not.toMatch(/\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i);
  });

  it('covers Wave 13–14 sync: packing range/assortment/tail-carton/weights, batch PO & payables 6-view/full-fill, safe CSV & BigInt voucher fx, and daily efficiency/unsaved guards', () => {
    for (const q of [
      '尾箱',
      '分色分码',
      '毛净重',
      '批量填单价',
      '合并采购',
      '应付待办',
      '未保存',
      '自然排序',
      '清除筛选',
      '增量同步',
      '公式注入',
      '整数分位',
    ]) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }

    const packing = searchManualGuides('装箱单按箱号段区间批量生成、分色分码、同时生成尾箱、卷号和必填毛净重校验怎么用？', { currentView: 'shipments' });
    expect(packing[0]?.id).toBe('builtin:shipment-docs-departure');
    expect(packing[0]?.content).toContain('同时生成尾箱');
    expect(packing[0]?.content).toContain('每箱统一分色分码');
    expect(packing[0]?.content).toContain('毛重不得小于净重');

    const batchPo = searchManualGuides('批量合并采购怎么按供应商自动带出默认币种和付款条件、批量填单价，以及应付待办 6 视图多字段搜索和全额快捷填入怎么用？', { currentView: 'procurement' });
    expect(batchPo[0]?.id).toBe('builtin:batch-procurement-and-payables-ux');
    expect(batchPo[0]?.content).toContain('默认币种');
    expect(batchPo[0]?.content).toContain('批量填单价');
    expect(batchPo[0]?.content).toContain('6 个视图');
    expect(batchPo[0]?.content).toContain('全额');
    expect(batchPo[0]?.content).toContain('未保存离开确认');

    const csvVoucher = searchManualGuides('财务台账和报表导出的安全 CSV 怎么防 Excel 乱码、防公式注入保留负金额与文件名清洗？月度会计凭证怎么避免 1 分尾差？', { currentView: 'payment-vouchers' });
    expect(csvVoucher[0]?.id).toBe('builtin:finance-receipts-fx-close');
    expect(csvVoucher[0]?.content).toContain('UTF-8 BOM');
    expect(csvVoucher[0]?.content).toContain('防公式注入');
    expect(csvVoucher[0]?.content).toContain('合法负金额');
    expect(csvVoucher[0]?.content).toContain('整数分位精确折算');

    const efficiency = searchManualGuides('日常效率与防误操作护栏有哪些？快捷键全局搜索多词直达、未保存离开确认、中文自然排序、清除筛选和增量同步怎么用？', { currentView: 'home' });
    expect(efficiency[0]?.id).toBe('builtin:daily-efficiency-and-guards');
    expect(efficiency[0]?.content).toContain('⌘K');
    expect(efficiency[0]?.content).toContain('未保存离开确认');
    expect(efficiency[0]?.content).toContain('自然排序');
    expect(efficiency[0]?.content).toContain('清除筛选');
    expect(efficiency[0]?.content).toContain('增量比对刷新');
  });

  it('covers Wave 15–16 sync: Cmd-K multi-word/IME/clear/today/toast-hover, company profile guard/seat quota/Chinese audit, approval quick-notes/shortcut/clear-filter, email guard/rate-limit, shipment wizard/packing guard/attachment download, and Xiaozhu stop/copy/clear/retry', () => {
    for (const q of [
      '订舱号',
      'SKU',
      '输入法',
      '一键今天',
      '悬停暂停',
      '席位配额',
      '操作审计',
      '常用审批意见',
      '快捷提交',
      '外发频率',
      '同步频率',
      '出运向导',
      '装箱编辑器',
      '附件下载',
      '停止生成',
      '清空对话',
      '一键复制',
      '连接中断',
      '重试此问题',
    ]) {
      expect(needsSoftwareGuide(q)).toBe(true);
    }

    const daily = searchManualGuides('⌘K 多词组合搜客户 PO 号、款号、SKU、订舱号和外部发票号时中文输入法回车会误跳吗？搜索框清空、日期一键今天和错误提示悬停暂停怎么用？', { currentView: 'home' });
    expect(daily[0]?.id).toBe('builtin:daily-efficiency-and-guards');
    expect(daily[0]?.content).toContain('订舱号');
    expect(daily[0]?.content).toContain('SKU');
    expect(daily[0]?.content).toContain('中文输入法选词回车不误跳');
    expect(daily[0]?.content).toContain('一键清空 ×');
    expect(daily[0]?.content).toContain('今天');
    expect(daily[0]?.content).toContain('悬停');

    const company = searchManualGuides('公司抬头和收款银行资料长表单未保存离开有防丢提示吗？新建和审批账号时席位配额保护和全中文操作审计怎么看？', { currentView: 'company-settings' });
    expect(company[0]?.id).toBe('builtin:company-bank-audit');
    expect(company[0]?.content).toContain('未保存离开确认框');
    expect(company[0]?.content).toContain('席位配额保护');
    expect(company[0]?.content).toContain('全中文操作名');

    const approvals = searchManualGuides('审批中心常用审批意见怎么快捷填入？改完意见或签名会自动清除旧提示吗？支持 Ctrl+Enter 快捷提交和筛选一键清除吗？', { currentView: 'approvals' });
    expect(approvals[0]?.id).toBe('builtin:inline-handwritten-approval');
    expect(approvals[0]?.content).toContain('常用审批意见快捷按钮');
    expect(approvals[0]?.content).toContain('自动清除旧校验提示');
    expect(approvals[0]?.content).toContain('Ctrl+Enter');
    expect(approvals[0]?.content).toContain('清除筛选');

    const mail = searchManualGuides('写信和回复邮件草稿未保存离开有防丢确认吗？邮件外发和手动同步频率保护提示怎么处理？', { currentView: 'emails' });
    expect(mail[0]?.id).toBe('builtin:email-setup-sync');
    expect(mail[0]?.content).toContain('未保存离开确认框');
    expect(mail[0]?.content).toContain('频率保护');
    expect(mail[0]?.content).toContain('过于频繁');

    const shipment = searchManualGuides('3 步出运向导和逐箱装箱编辑器未保存离开有防丢提醒吗？单据附件下载中文名兼容性怎么样？', { currentView: 'shipments' });
    expect(shipment[0]?.id).toBe('builtin:shipment-docs-departure');
    expect(shipment[0]?.content).toContain('3 步向导');
    expect(shipment[0]?.content).toContain('逐箱装箱编辑器');
    expect(shipment[0]?.content).toContain('RFC 5987');

    const xiaozhu = searchManualGuides('小竹悬浮窗生成中怎么点停止生成保留正文？怎么一键复制、清空对话，长回答连接中断怎么重试恢复？', { currentView: 'assistant' });
    expect(xiaozhu[0]?.id).toBe('builtin:remember-me-and-xiaozhu-stream');
    expect(xiaozhu[0]?.content).toContain('停止生成');
    expect(xiaozhu[0]?.content).toContain('保留已流式输出的全部正文');
    expect(xiaozhu[0]?.content).toContain('复制');
    expect(xiaozhu[0]?.content).toContain('清空对话');
    expect(xiaozhu[0]?.content).toContain('重试此问题');
  });

  it('covers Wave 17–20 sync: number paste/wheel guard, GB18030/multi-sheet/summary-row Excel import, post-departure customs amend & rebate CSV, workbench unsaved guards & BigInt minor precision, and 8 multipage PDF print layouts', () => {
    for (const q of [
      'GB18030',
      'GBK',
      '多工作表',
      'Sheet',
      '合计行',
      '小计行',
      '数字粘贴',
      '鼠标滚轮',
      '离港改单',
      '退税台账',
      '退税底单',
      '多页PDF',
      '表头重复',
      '页码',
      '断词换行',
      '跨币种核销',
      '出口抬头',
      '应付弹窗',
    ]) {
      expect(needsSoftwareGuide(q), `expected GUIDE_INTENT_RE match for ${q}`).toBe(true);
    }

    const numGuard = searchManualGuides('全站 145+ 处数字框粘贴货币符号千分位全角数字自动清洗和屏蔽鼠标滚轮误改怎么用？哪些长表单有未保存离开确认？', { currentView: 'home' });
    expect(numGuard[0]?.id).toBe('builtin:daily-efficiency-and-guards');
    expect(numGuard[0]?.content).toContain('145+ 处数字框');
    expect(numGuard[0]?.content).toContain('千分位逗号');
    expect(numGuard[0]?.content).toContain('屏蔽鼠标滚轮');
    expect(numGuard[0]?.content).toContain('QC 检验台');
    expect(numGuard[0]?.content).toContain('出口抬头');
    expect(numGuard[0]?.content).toContain('应付票据');

    const excelUp = searchManualGuides('Windows 中文 Excel 另存的 GB18030 GBK CSV 批量导入会乱码吗？多 Sheet 工作簿怎么切换工作表？末尾合计小计 Total 行会自动跳过吗？', { currentView: 'orders' });
    expect(excelUp[0]?.id).toBe('builtin:excel-deterministic-batch-import');
    expect(excelUp[0]?.content).toContain('GB18030/GBK CSV');
    expect(excelUp[0]?.content).toContain('多 Sheet');
    expect(excelUp[0]?.content).toContain('工作表');
    expect(excelUp[0]?.content).toContain('合计/小计/Total');
    expect(excelUp[0]?.content).toContain('有效品名行');

    const customsUp = searchManualGuides('出运已离港后报关单还能登记改单和补充附件传退税底单吗？退税页签导出的退税台账 CSV 有哪些列？', { currentView: 'customs' });
    expect(customsUp[0]?.id).toBe('builtin:customs-export-rebate');
    expect(customsUp[0]?.content).toContain('登记改单');
    expect(customsUp[0]?.content).toContain('补充附件');
    expect(customsUp[0]?.content).toContain('仅禁止「登记退关」');
    expect(customsUp[0]?.content).toContain('已取消');
    expect(customsUp[0]?.content).toContain('退税台账.csv');

    const qcGuard = searchManualGuides('QC 检验台填写 AQL 抽样和验布报告中途误点返回有未保存离开确认防丢吗？', { currentView: 'qc-workbench' });
    expect(qcGuard[0]?.id).toBe('builtin:garment-production-qc');
    expect(qcGuard[0]?.content).toContain('未保存离开确认框');

    const payablesUp = searchManualGuides('登记应付票据和付款申请弹窗未保存防丢怎么用？采购链和跨币种核销如何做到整数分位精算无 1 分尾差？', { currentView: 'payment-vouchers' });
    expect(payablesUp[0]?.id).toBe('builtin:batch-procurement-and-payables-ux');
    expect(payablesUp[0]?.content).toContain('登记应付票据');
    expect(payablesUp[0]?.content).toContain('整数分位精确计算');
    expect(payablesUp[0]?.content).toContain('1 分尾差');

    const pdfPrint = searchManualGuides('8 套外贸多页 PDF 打印单据（PI、商业发票、装箱单、采购合同、报价单、贷项通知单、客户对账单、开发与辅料任务单）支持多页表头重复、防跨页腰斩、超长英文品名断词换行和页脚第 X / Y 页码吗？', { currentView: 'document-center' });
    expect(pdfPrint[0]?.id).toBe('builtin:pdf-multipage-print-layout');
    expect(pdfPrint[0]?.content).toContain('8 套');
    expect(pdfPrint[0]?.content).toContain('多页表头自动重复');
    expect(pdfPrint[0]?.content).toContain('防跨页腰斩');
    expect(pdfPrint[0]?.content).toContain('超长英文品名');
    expect(pdfPrint[0]?.content).toContain('第 X / Y 页');
  });

  it('covers Wave 22 rules: L/C receipt full-chain mutual exclusion and split-warehouse return / warehouse guard', () => {
    for (const q of [
      '同一笔银行到账流水可以重复关联信用证交单吗？',
      '已关联信用证交单的流水能用于出口退税到账或工厂补偿吗？',
      '分仓调拨后怎么按来源库位把分仓库存调回原仓？',
      '仓库还有在途调拨单或分仓余量时为什么不能停用仓库或变更保管单位？',
    ]) {
      expect(needsSoftwareGuide(q), `expected GUIDE_INTENT_RE match for ${q}`).toBe(true);
    }

    // 反向回归断言：含信用证/分仓/保管单位等业务实体词的真实业务数据问句绝不可误判为纯软件问路
    for (const q of [
      '哪些信用证快到期了？',
      '信用证 LC2026-018 还剩多少可用金额',
      '美元信用证现在一共多少金额',
      '分仓的那批面料还剩多少米',
      '宁波仓的保管单位是谁',
      '最近关联到账的信用证有哪些',
      '信用证到账后客户还欠多少',
    ]) {
      expect(isPureSoftwareGuideQuestion(q), `business query must not be classified as pure software guide: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'customs'), `customs view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'inventory'), `inventory view misclassified business query: ${q}`).toBe(false);
    }

    const lcGuard = searchManualGuides('信用证关联到账全链互斥规则：同一笔到账流水能否重复关联多个交单或多张信用证？已关联信用证还能用于出口退税或工厂补偿吗？', { currentView: 'customs' });
    expect(lcGuard[0]?.id).toBe('builtin:lc-receipt-mutual-exclusion');
    expect(lcGuard[0]?.content).toContain('拒绝重复关联');
    expect(lcGuard[0]?.content).toContain('出口退税到账勾稽');
    expect(lcGuard[0]?.content).toContain('工厂索赔补偿');
    expect(lcGuard[0]?.content).toContain('到账币种与信用证不同');

    const stockGuard = searchManualGuides('分仓调拨后怎么选择调出位置把分仓库存调回原仓？为什么仓库有分仓余量或在途调拨单时禁止停用和变更保管单位？', { currentView: 'inventory' });
    expect(stockGuard[0]?.id).toBe('builtin:inventory-split-transfer-warehouse-guard');
    expect(stockGuard[0]?.content).toContain('调出位置');
    expect(stockGuard[0]?.content).toContain('调回原仓');
    expect(stockGuard[0]?.content).toContain('分仓余量');
    expect(stockGuard[0]?.content).toContain('在途调拨单');
    expect(stockGuard[0]?.content).toContain('禁止停用该仓库');
    expect(stockGuard[0]?.content).toContain('变更该仓库的保管单位');
  });

  it('covers Wave 23 sync: atomic CI externalRef prefill, SSE 45s idle reconnect & poll shedding, and duplicate displayName login safety without false positives on business queries', () => {
    for (const q of [
      '登录提示存在重名账号怎么处理？应该优先用邮箱登录吗？',
      '小竹进度流 SSE 45 秒空闲断流会自动重连吗？健康时会暂停高频轮询吗？',
      '生成或重开 CI 时外部发票号会原子写入并按版本自动预填吗？',
    ]) {
      expect(needsSoftwareGuide(q), `expected GUIDE_INTENT_RE match for ${q}`).toBe(true);
    }

    // 反向回归断言：严禁误将含邮箱/账号/发票/CI/登录等词的真实业务数据问句判为纯软件问路
    for (const q of [
      '查一下 Maison Lune 客户的联系邮箱是什么',
      '帮我看看本月一共开了多少张 CI 发票',
      '有哪些外贸发票还没收款',
      '公司目前有多少活跃账号',
      '帮我查一下张伟名下有哪些在手订单',
      '列出所有关联了确认邮件的订单',
      '最近收到的银行水单有几笔',
    ]) {
      expect(isPureSoftwareGuideQuestion(q), `business query misclassified as pure software guide: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'invoices'), `invoices view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'company-settings'), `company-settings view misclassified business query: ${q}`).toBe(false);
    }

    const loginAndSse = searchManualGuides('存在重名账号为什么提示用邮箱登录？小竹 SSE 45 秒空闲断流自动重连和健康时暂停高频轮询怎么工作？', { currentView: 'assistant' });
    expect(loginAndSse[0]?.id).toBe('builtin:remember-me-and-xiaozhu-stream');
    expect(loginAndSse[0]?.content).toContain('45 秒');
    expect(loginAndSse[0]?.content).toContain('暂停高频轮询');
    expect(loginAndSse[0]?.content).toContain('存在重名账号，请使用邮箱登录');
    expect(loginAndSse[0]?.content).toContain('优先使用完整工作邮箱登录');

    const ciRef = searchManualGuides('生成或重开 CI 时外部发票号 externalRef 是怎么原子写入和按版本自动预填的？', { currentView: 'shipments' });
    expect(ciRef[0]?.id).toBe('builtin:multi-due-consignee-batch-drafts');
    expect(ciRef[0]?.content).toContain('原子写入');
    expect(ciRef[0]?.content).toContain('版本号倒序');
    expect(ciRef[0]?.content).toContain('自动预填');
  });

  it('covers Wave 24 sync: credit refund reversal balance release & zero-payout close guard, credit cross-offset on opening/dev AR, domestic DVI claims/replacement, and email visible-only bulk purge without false positives on business queries', () => {
    for (const q of [
      '贷项通知单现金退款凭证冲回后会自动释放贷项余额吗？余额未清零前能零赔付提前结案吗？',
      '贷项现金退款凭证冲回后余额会恢复吗？',
      '客户名下贷项通知单可以跨票抵扣期初未结应收和开发打样费应收吗？',
      '纯内销订单客诉关联国内含税发票多批次合并开票和跨票累计退货不超已离港总量怎么校验？如何走免报关补发？',
      '邮箱搜索或切换分类时会自动清理勾选吗？多选全选和彻底删除会影响屏幕外隐藏邮件吗？',
    ]) {
      expect(needsSoftwareGuide(q), `expected GUIDE_INTENT_RE match for ${q}`).toBe(true);
      expect(isPureSoftwareGuideQuestion(q), `expected pure software guide question for ${q}`).toBe(true);
    }

    // 反向回归断言：严禁误将真实业务数据问句判为纯软件问路（含裸业务名词边界与红队 18 条回归句）
    for (const q of [
      '这单纯内销退货还剩多少',
      '纯内销退货还剩几件',
      'DVI 发票未收款多少钱',
      '客户期初应收还欠多少',
      '这张贷项通知单退了多少钱',
      '帮我查下昨天彻底删除了什么邮件',
      '某客户名下贷项通知单余额还有多少',
      '开发打样费应收还有几笔未收',
      '昨天彻底删除了哪些邮件',
      '本月纯内销换货补发单有几张',
      'CN-2612-001 退款凭证冲回了吗',
      'RT-2612-001 退货入库完成了吗',
      '已离港总量是多少',
      '跨票累计退货数量是多少',
      '免报关补发的订单有哪些',
      '有哪些免报关补发单还没发货',
      '哪些贷项做了跨票抵扣',
      '跨票抵扣了哪些发票',
      '抵扣期初应收的记录有哪些',
      '抵扣开发打样费的贷项有哪些',
      '刚冲回的退款释放贷项余额了吗',
      '退款凭证冲回后余额恢复了没有',
      '冲回的那笔付款恢复额度了吗',
      'PV-2026-0001 冲回后释放贷项余额了吗',
      '纯内销退货有哪些还没入库',
      '纯内销退货一共退了几单',
      '上个月纯内销退货金额是多少',
      '华东客户纯内销退货处理完了吗',
      '纯内销订单已离港总量是多少',
      '谁彻底删除了客户确认邮件',
    ]) {
      expect(isPureSoftwareGuideQuestion(q), `business query misclassified as pure software guide: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'claims'), `claims view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'invoices'), `invoices view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'payment-vouchers'), `payment-vouchers view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'emails'), `emails view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'orders'), `orders view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'shipments'), `shipments view misclassified business query: ${q}`).toBe(false);
    }

    const creditReversal = searchManualGuides('贷项通知单 CN 现金退款付款凭证冲回后会自动释放贷项余额吗？未清零前为什么禁止零赔付提前结案？', { currentView: 'claims' });
    expect(creditReversal[0]?.id).toBe('builtin:claims-quote-order-change');
    expect(creditReversal[0]?.content).toContain('自动释放对应贷项余额');
    expect(creditReversal[0]?.content).toContain('零赔付提前结案');
    expect(creditReversal[0]?.content).toContain('贷项通知单尚未结清');

    const creditOffset = searchManualGuides('客户名下贷项通知单 CN 怎么跨票抵扣同客户同币种的期初未结应收和开发打样费应收？', { currentView: 'payment-vouchers' });
    expect(creditOffset[0]?.id).toBe('builtin:finance-receipts-fx-close');
    expect(creditOffset[0]?.content).toContain('期初未结应收');
    expect(creditOffset[0]?.content).toContain('开发打样费应收');
    expect(creditOffset[0]?.content).toContain('自动释放');

    const domesticClaim = searchManualGuides('纯内销订单客诉怎么关联国内含税发票 DVI？多批次合并开票和跨票累计退货不超已离港总量保护及纯内销换货补发单怎么走？', { currentView: 'claims' });
    const domesticCombined = domesticClaim.map(h => h.content).join('\n');
    expect(domesticClaim.some(h => h.id === 'builtin:domestic-trade-vat-invoice' || h.id === 'builtin:claims-quote-order-change')).toBe(true);
    expect(domesticCombined).toContain('多批次同商品发运合并开票');
    expect(domesticCombined).toContain('实际已离港总量');
    expect(domesticCombined).toContain('退货入库');
    expect(domesticCombined).toContain('报废');
    expect(domesticCombined).toContain('纯内销换货补发单');
    expect(domesticCombined).toContain('免报关国内发运闭环');

    const emailBulk = searchManualGuides('邮箱搜索或切换分类时被筛选隐藏的勾选状态会自动清理吗？多选全选和彻底删除是否仅作用于当前列表可见邮件防误删屏幕外邮件？', { currentView: 'emails' });
    expect(emailBulk[0]?.id).toBe('builtin:email-setup-sync');
    expect(emailBulk[0]?.content).toContain('自动清理被筛选隐藏的勾选状态');
    expect(emailBulk[0]?.content).toContain('当前列表可见邮件');
    expect(emailBulk[0]?.content).toContain('误删屏幕外邮件与附件');
  });

  it('covers Wave 25 sync: held-bill cross-month three-ledger unification & amendment guards, customer alias SOA & active credit, and offline safe SVG preview without false positives on business queries', () => {
    for (const q of [
      '先票后结的暂挂供应商票据跨月关联已确认结算后，凭证、期末调汇和月末结账怎么按关联入账日三账合一？',
      '暂挂期间禁付款、禁索赔扣款和禁退税吗？',
      '索赔扣款怎么按时点参与期末调汇不篡改历史？',
      '采购合同变更防最终结算、待复核结算和净持有预付倒挂门禁有哪些校验规则？',
      '客户英文名称缩写与关系智库别名自动匹配未归属外币水单生成正式客户对账单（SOA）和有效贷项统一口径怎么生效？',
      '附件 .svg 矢量图离线安全预览会自动剥离脚本、外链和危险样式吗？超过 2 MB 上限保护怎么查看？',
    ]) {
      expect(needsSoftwareGuide(q), `expected GUIDE_INTENT_RE match for ${q}`).toBe(true);
      expect(isPureSoftwareGuideQuestion(q), `expected pure software guide question for ${q}`).toBe(true);
    }

    // 反向回归断言：严禁将含暂挂票/采购变更/预付/索赔扣款/对账单/SOA/别名/SVG 等真实业务问句误判为纯软件问路（20 条覆盖）
    for (const q of [
      '这张暂挂票什么时候能退税',
      '某某供应商采购变更还剩多少预付',
      '对账单里那笔未归属水单是多少美元',
      '华东面料厂的暂挂票什么时候能退税',
      '宏达染厂采购变更还剩多少预付',
      'ABC Trading 对账单里未归属水单是多少美元',
      '哪几笔暂挂票还没关联结算',
      '公司目前有哪些暂挂票据还没关联',
      'AP-2612-001 暂挂票现在能申请付款吗',
      'ST-2612-001 结算确认了吗',
      '上月哪些暂挂票跨月关联了',
      '这笔索赔扣款冲回后调汇差了多少钱',
      'DD-2612-001 索赔扣款有没有被冲回',
      '哪些采购合同已经有待复核结算',
      '这家客户关系智库别名配上了哪几笔水单',
      '这个客户本月对账单有效贷项抵扣了多少',
      'SOA-2026-0008 里未归属水单是哪笔',
      '某客户英文名水单还有几笔没核销',
      '刚才上传的 logo.svg 附件有没有被拦截',
      '帮我看看最新上传的唛头 SVG 图有多大',
    ]) {
      expect(isPureSoftwareGuideQuestion(q), `business query misclassified as pure software guide: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'payment-vouchers'), `payment-vouchers view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'procurement'), `procurement view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'customs'), `customs view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'crm'), `crm view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'document-center'), `document-center view misclassified business query: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'invoices'), `invoices view misclassified business query: ${q}`).toBe(false);
    }

    const heldAndAmend = searchManualGuides(
      '先票后结暂挂供应商票据跨月关联已确认结算怎么按关联入账日三账合一并跨月结账解阻？索赔扣款怎么按时点参与期末调汇不篡改历史？采购合同变更防最终结算、待复核结算和净持有预付倒挂门禁是什么？',
      { currentView: 'payment-vouchers' },
    );
    expect(heldAndAmend[0]?.id).toBe('builtin:held-bill-cross-month-and-amendment-guards');
    expect(heldAndAmend[0]?.content).toContain('暂挂期间不形成可付应付');
    expect(heldAndAmend[0]?.content).toContain('关联入账日');
    expect(heldAndAmend[0]?.content).toContain('无需反结账历史月份');
    expect(heldAndAmend[0]?.content).toContain('绝不篡改历史已结月份的期末调汇头寸');
    expect(heldAndAmend[0]?.content).toContain('净持有预付款');
    expect(heldAndAmend[0]?.content).toContain('待复核结算');

    const soaAlias = searchManualGuides(
      '客户英文名称缩写和关系智库别名怎么自动匹配未归属外币水单生成正式客户对账单 SOA？有效贷项统一口径覆盖哪些场景？',
      { currentView: 'crm' },
    );
    expect(soaAlias[0]?.id).toBe('builtin:customer-alias-soa-and-active-credit');
    expect(soaAlias[0]?.content).toContain('关系智库');
    expect(soaAlias[0]?.content).toContain('Limited/Ltd');
    expect(soaAlias[0]?.content).toContain('SOA-YYYY-NNNN');
    expect(soaAlias[0]?.content).toContain('有效贷项抵扣口径');

    const svgSafe = searchManualGuides(
      '附件 .svg 矢量图离线安全在线预览怎么剥离脚本外链危险样式？2 MB 上限保护超限后怎么查看？',
      { currentView: 'document-center' },
    );
    expect(svgSafe[0]?.id).toBe('builtin:svg-offline-safe-preview');
    expect(svgSafe[0]?.content).toContain('白名单清洗');
    expect(svgSafe[0]?.content).toContain('2 MB');
    expect(svgSafe[0]?.content).toContain('下载原件');
  });

  it('covers Wave 27 sync: closed-month PAY open-month allocation, held-bill 3-view/cost/rebate alignment, domestic over-ship DVI, SR-* credit & refund bank account, 48MP/64MP image task handling, and 20x7 negative business intent guards', () => {
    for (const q of [
      '已结账历史月的未分配供应商付款怎么在后续开放月直接分配到票据？冲回分配仍锁定分配所在月吗？',
      '暂挂票据为什么不计入供应商对账单、付款展望和应付账龄？为什么退税提示暂无可配专票？',
      '纯内销订单在合同合法溢装范围内怎么按实际发运离港货值开具国内含税发票 DVI？',
      '售后索赔贷项通知单能跨票抵扣客户索样样品费应收 SR 吗？登记退款怎么选公司付款银行账户？',
      '小竹交办支持 48MP 64MP 1 亿像素高清实拍图吗？提示随附图片像素超过处理上限怎么处理？',
    ]) {
      expect(needsSoftwareGuide(q), q).toBe(true);
      expect(isPureSoftwareGuideQuestion(q), q).toBe(true);
    }

    const negativeBusinessQueries = [
      'PAY-2610-003 还有多少未分配金额',
      '上个月已结账的供应商付款还有几笔没分配完',
      '帮我查一下有哪些暂挂票据被排除在应付账龄外面',
      '这笔暂挂专票现在关联完结算了吗',
      '示例供应商目前供应商对账单期末余额是多少',
      '下周付款展望里有哪些供应商票据快到期',
      'SO-2612-009 这张纯内销单实际离港溢装了多少米',
      'DVI-2612-004 已经按实发离港货值开票了吗',
      'SR-2612-002 客户索样样品费应收还有多少没收',
      'CN-2612-001 贷项通知单还能抵扣哪些样品费发票',
      'CLM-2612-003 登记退款是从哪个公司银行账户扣的款',
      '这家客户目前有几张样品费应收可以用贷项抵扣',
      '本月退款从美元户扣了多少钱',
      '刚才我发给小竹的那张 48MP 面料照片看清色号了吗',
      '帮我看看这张 64MP 实拍图里的码单总米数是多少',
      '查一下订单 SO-2612-008 的已到票采购成本现在是多少',
      'RB-2612-001 退税申报缺哪张专票',
      '这个月纯内销订单一共开了多少张国内含税发票',
      '把刚才那笔供应商付款分配到 AP-2612-005',
      '帮我把这张 48MP 图片里的 PO 号提取出来建个草稿',
      '开放月直接分配给某织厂的付款成功了吗',
      '按合法溢装开票的那单客户付款了吗',
      '合法溢装范围内开票的纯内销订单利润率偏低',
      '合法溢装实发开票的订单名单发给我',
      '48MP实拍图处理完结果出来了吗',
      '随附图片无法解析的那条任务是谁发起的',
      '退税申报缺专票的报关单有哪些',
    ];
    const views = ['payment-vouchers', 'procurement', 'customs', 'claims', 'invoices', 'reports', 'assistant'] as const;
    expect(negativeBusinessQueries.length).toBeGreaterThanOrEqual(15);
    for (const q of negativeBusinessQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified business query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} view misclassified business query: ${q}`).toBe(false);
      }
    }

    const heldAndOpenAlloc = searchManualGuides(
      '已结账历史月的未分配供应商付款 PAY 怎么在后续开放月直接分配？暂挂票据进不进供应商对账单、付款展望、应付账龄和订单已到票成本？',
      { currentView: 'payment-vouchers' },
    );
    expect(heldAndOpenAlloc[0]?.id).toBe('builtin:held-bill-cross-month-and-amendment-guards');
    expect(heldAndOpenAlloc[0]?.content).toContain('供应商对账单、付款展望（付款计划总览）、应付账龄三视图及订单已到票采购成本');
    expect(heldAndOpenAlloc[0]?.content).toContain('后续开放月份直接分配');
    expect(heldAndOpenAlloc[0]?.content).toContain('冲回该笔分配时仍锁定分配发生所在月份');

    const rebateHeld = searchManualGuides(
      '为什么登记退税申报按钮灰色提示暂无可配专票？暂挂待关联结算的专票能配吗？',
      { currentView: 'customs' },
    );
    expect(rebateHeld[0]?.id).toBe('builtin:customs-export-rebate');
    expect(rebateHeld[0]?.content).toContain('暂挂待关联结算');
    expect(rebateHeld[0]?.content).toContain('关联结算');

    const domesticOver = searchManualGuides(
      '纯内销订单在合同合法溢装或已批溢装范围内怎么按实际发运离港货值开具国内含税发票 DVI？',
      { currentView: 'invoices' },
    );
    expect(domesticOver[0]?.id).toBe('builtin:domestic-trade-vat-invoice');
    expect(domesticOver[0]?.content).toContain('合同合法溢装比例');
    expect(domesticOver[0]?.content).toContain('实际发运离港货值');

    const claimsSrRefund = searchManualGuides(
      '售后索赔贷项通知单能跨票抵扣客户索样样品费应收 SR 吗？登记实际退款怎么选同币种在用公司付款银行账户扣减余额？',
      { currentView: 'claims' },
    );
    expect(claimsSrRefund[0]?.id).toBe('builtin:claims-quote-order-change');
    expect(claimsSrRefund[0]?.content).toContain('客户索样样品费应收 SR-*');
    expect(claimsSrRefund[0]?.content).toContain('公司付款银行账户');
    expect(claimsSrRefund[0]?.content).toContain('扣减对应公司银行账户余额');

    const highResImage = searchManualGuides(
      '小竹交办支持 48MP 64MP 1 亿像素高清实拍图吗？随附图片像素超过处理上限或无法解析怎么办？',
      { currentView: 'assistant' },
    );
    expect(highResImage[0]?.id).toBe('builtin:remember-me-and-xiaozhu-stream');
    expect(highResImage[0]?.content).toContain('48MP/64MP');
    expect(highResImage[0]?.content).toContain('1 亿像素');
    expect(highResImage[0]?.content).toContain('随附图片像素超过处理上限');
    expect(highResImage[0]?.content).toContain('随附图片无法解析');

    const fxBuy = searchManualGuides(
      '财务怎么登记人民币购汇 CNY 买外币和外币互换？期末调汇怎么核算已实现汇兑损益？',
      { currentView: 'payment-vouchers' },
    );
    expect(fxBuy.some(h => h.id === 'builtin:finance-receipts-fx-close')).toBe(true);
    const fxGuide = fxBuy.find(h => h.id === 'builtin:finance-receipts-fx-close')!;
    expect(fxGuide.content).toContain('人民币购汇');
    expect(fxGuide.content).toContain('外币互换');
    expect(fxGuide.content).toContain('人民币价值守恒');
  });

  it('guarantees zero internal permission codes and zero dead links across all builtin guides and synced wiki chapters', () => {
    const internalPermRe = /\b[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const builtins = listBuiltinGuides();
    expect(builtins.length).toBeGreaterThanOrEqual(24);

    const repoRoot = path.resolve(__dirname, '../../..');
    const wikiPagesDir = path.join(repoRoot, 'wiki/pages');
    const wikiRolesDir = path.join(repoRoot, 'wiki/roles');
    const wikiSopDir = path.join(repoRoot, 'wiki/sop');
    const wikiLessonsDir = path.join(repoRoot, 'wiki/lessons');
    const validSlugs = new Set<string>([
      'start',
      'sop-overview',
      ...fs.readdirSync(wikiPagesDir).filter(f => f.endsWith('.md')).map(f => f.replace(/\.md$/, '')),
      ...(fs.existsSync(wikiRolesDir)
        ? fs.readdirSync(wikiRolesDir).filter(f => f.endsWith('.md')).map(f => `role-${f.replace(/\.md$/, '')}`)
        : []),
      ...(fs.existsSync(wikiSopDir)
        ? fs.readdirSync(wikiSopDir).filter(f => f.endsWith('.md')).map(f => `sop-${f.replace(/\.md$/, '')}`)
        : []),
      ...(fs.existsSync(wikiLessonsDir)
        ? fs.readdirSync(wikiLessonsDir).filter(f => f.endsWith('.json')).map(f => {
            try { return String(JSON.parse(fs.readFileSync(path.join(wikiLessonsDir, f), 'utf8')).id || ''); } catch { return ''; }
          }).filter(Boolean)
        : []),
    ]);
    const mdLinkRe = /\[[^\]]+\]\(([^)]+)\)/g;

    for (const guide of builtins) {
      expect(guide.title.trim().length).toBeGreaterThan(0);
      expect(guide.content.trim().length).toBeGreaterThan(0);
      expect(guide.content, `builtin ${guide.id} leaked internal permission code`).not.toMatch(internalPermRe);
      for (const m of guide.content.matchAll(mdLinkRe)) {
        const target = m[1].trim();
        if (target.startsWith('#')) {
          expect(validSlugs.has(target.slice(1)), `dead anchor ${target} in ${guide.id}`).toBe(true);
        }
      }
    }

    const syncedChapters = [
      '00-阅读指引.md',
      '10-公司初始化组织与多小组权限.md',
      '20-我的工作审批与日程.md',
      '30-客户关系智库与供应商管理.md',
      '42-QC抽样来料检验与巡检.md',
      '47-库存批次调拨盘点与预留.md',
      '48-单据生成与发送.md',
      '49-邮件与业务往来.md',
      '50-报价版本与订单变更.md',
      '60-装箱出运报关与信用证.md',
      '70-采购结算票据与付款.md',
      '71-定价试算与市场参考.md',
      '72-财务核销结账与报表.md',
      '75-风险合规与售后索赔.md',
    ];
    for (const file of syncedChapters) {
      const fullPath = path.join(wikiPagesDir, file);
      const text = fs.readFileSync(fullPath, 'utf8');
      expect(text, `wiki/pages/${file} leaked internal permission code`).not.toMatch(internalPermRe);

      // Verify all markdown chapter cross-links (#slug) and relative file links resolve to real files
      for (const m of text.matchAll(mdLinkRe)) {
        const target = m[1].trim();
        if (target.startsWith('#')) {
          expect(validSlugs.has(target.slice(1)), `dead link ${target} in wiki/pages/${file}`).toBe(true);
        } else if (!/^https?:\/\//i.test(target)) {
          const relTarget = target.split('#')[0];
          expect(fs.existsSync(path.resolve(wikiPagesDir, relTarget)), `dead relative link ${target} in wiki/pages/${file}`).toBe(true);
        }
      }

      // Verify all front-matter sources point to existing files in the repository
      const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(fmMatch, `missing front-matter in wiki/pages/${file}`).toBeTruthy();
      expect(
        fmMatch?.[1],
        `expected valid verifiedCommit in wiki/pages/${file}`,
      ).toMatch(/^verifiedCommit:\s*[0-9a-f]{7,40}$/m);
      const sourceLines = [...(fmMatch?.[1].matchAll(/^\s+-\s+(.+)$/gm) ?? [])].map(x => x[1].trim());
      for (const src of sourceLines) {
        expect(fs.existsSync(path.join(repoRoot, src)), `dead source ${src} in wiki/pages/${file}`).toBe(true);
      }
    }

    const syncedSops = ['platform-ai.md', 'agent-tasks.md'];
    for (const file of syncedSops) {
      const fullPath = path.join(wikiSopDir, file);
      const text = fs.readFileSync(fullPath, 'utf8');
      expect(text, `wiki/sop/${file} leaked internal permission code`).not.toMatch(internalPermRe);
      for (const m of text.matchAll(mdLinkRe)) {
        const target = m[1].trim();
        if (!/^https?:\/\//i.test(target) && !target.startsWith('#')) {
          const relTarget = target.split('#')[0];
          expect(fs.existsSync(path.resolve(wikiSopDir, relTarget)), `dead link ${target} in wiki/sop/${file}`).toBe(true);
        }
      }
    }
  });

  it('covers Wave 28 sync: shipping plan order lifecycle, closed claim refund guard, approval escalation isolation, relation archive blockers, and 25+ anti-blinding business queries across 8 views', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const wiki50 = fs.readFileSync(path.join(repoRoot, 'wiki/pages/50-报价版本与订单变更.md'), 'utf8');
    expect(wiki50).not.toContain('不自动改动下游记录');
    expect(wiki50).toContain('活跃出运计划');
    const agentSop = fs.readFileSync(path.join(repoRoot, 'wiki/sop/agent-tasks.md'), 'utf8');
    expect(agentSop).toContain('48MP / 64MP');
    expect(agentSop).toContain('1 亿像素');

    const plans = searchManualGuides('订单改单取消拆分合并和条目结案时对活跃出运计划有什么限制和待办？', { currentView: 'shipments' });
    expect(plans.some(h => h.id === 'builtin:shipping-plans')).toBe(true);
    const planHit = plans.find(h => h.id === 'builtin:shipping-plans')!;
    expect(planHit.content).toContain('活跃出运计划');
    expect(planHit.content).toContain('自动取消');
    expect(planHit.content).toContain('拆分或合并');

    const claims = searchManualGuides('已关闭的售后索赔客诉贷项现金退款付款凭证为什么不能冲回？订单改单取消怎么联动出运计划？', { currentView: 'claims' });
    expect(claims[0]?.id).toBe('builtin:claims-quote-order-change');
    expect(claims[0]?.content).toContain('客诉案件已关闭');
    expect(claims[0]?.content).toContain('禁止被冲回');
    expect(claims[0]?.content).not.toContain('不自动改下游单据');

    const approvals = searchManualGuides('多级审批中间级通过进入下一级后提级状态怎么处理？退回重提新轮审批为什么隔离旧提级横幅？', { currentView: 'approvals' });
    expect(approvals.some(h => h.id === 'builtin:approvals-workflow')).toBe(true);
    const approvalHit = approvals.find(h => h.id === 'builtin:approvals-workflow')!;
    expect(approvalHit.content).toContain('自动清理');
    expect(approvalHit.content).toContain('24 小时超时自动提级');

    const archive = searchManualGuides('关系智库客户或供应商归档停用为什么被拦截？已寄出收费索样未开票和暂挂应付票据会拦吗？', { currentView: 'crm' });
    expect(archive.some(h => h.id === 'builtin:relations-and-archive')).toBe(true);
    const archiveHit = archive.find(h => h.id === 'builtin:relations-and-archive')!;
    expect(archiveHit.content).toContain('样品费发票');
    expect(archiveHit.content).toContain('暂挂待关联结算');

    const qc = searchManualGuides('QC 报告只填了缺陷没填抽检件数为什么被拦截？测量点填负数报错怎么处理？', { currentView: 'qc-workbench' });
    expect(qc.some(h => h.id === 'builtin:garment-production-qc')).toBe(true);
    const qcHit = qc.find(h => h.id === 'builtin:garment-production-qc')!;
    expect(qcHit.content).toContain('静默丢弃');
    expect(qcHit.content).toContain('非负有限数值');

    const fin = searchManualGuides('人民币购汇保存后在锁汇与结汇记录显示什么状态？银行期初已结账锁定和费用台账日历日怎么校验？', { currentView: 'payment-vouchers' });
    expect(fin.some(h => h.id === 'builtin:finance-receipts-fx-close')).toBe(true);
    const finHit = fin.find(h => h.id === 'builtin:finance-receipts-fx-close')!;
    expect(finHit.content).toContain('已入账');
    expect(finHit.content).toContain('真实日历日');

    const antiBlindingQueries = [
      '帮我查一下目前有哪些活跃出运计划关联了 SO-2612-001',
      '这笔订单取消后有几份拼单出运计划还没调整',
      '上个月已关闭客诉的现金退款凭证一共付了多少钱',
      'CLM-2612-008 的退款凭证是不是已经冲回了',
      '帮我列出这家客户还没开票的收费索样有哪些',
      'SR-2612-005 寄出后开过样品费发票了没有',
      '查一下本周有哪些待我审批的订单变更已经超 24 小时提级',
      '帮我看下刚才那笔订单重提审批现在轮到谁批',
      '目前有哪些供应商因为还有暂挂应付票据还没归档',
      '这家客户还有几张非订单开发打样费发票没收清',
      '帮我统计本月人民币购汇一共买了多少美元',
      '查一下美元账户 0009 现在的期末余额是多少',
      '帮我列出本月所有已入账的锁汇与结汇记录',
      '订单 SO-2612-003 的费用台账转了多少应付票据',
      '今天有几条 QC 检验报告还没提交',
      '这家供应商目前是停用还是冻结状态',
      '把 SO-2612-002 拆分成两张订单草稿',
      '帮我把这笔费用转为应付票据',
      '查一下哪些订单条目还挂在出运计划里没转出运',
      '昨天退回的采购合同重新提交审批了吗',
      '目前全公司还有多少未结汇余额',
      '查一下本周有几张供应商对账单还没核对',
      '这家客户的期初应收发票还欠多少钱',
      '帮我看看这批来料检验的致命缺陷记录有几件',
      '列出本月所有被冻结的客户名单',
      '帮我查一下已寄出待开票的收费索样总金额是多少',
      '目前处于活跃出运计划里的订单条目有哪些，能不能按实际结案',
      '看看纯内销订单合法溢装实发后还能开多少国内含税增值税发票',
      '活跃出运计划有哪些已经临近船期',
      '已寄出未开票的收费索样有哪些',
      '看看剩余多少未结汇余额',
      '客户目前最多能抵多少贷项通知单余额',
    ];
    const views = [
      'home', 'orders', 'orders/detail', 'shipments', 'approvals', 'crm', 'suppliers',
      'claims', 'invoices', 'payment-vouchers', 'qc-workbench', 'reports', 'assistant',
    ] as const;
    expect(antiBlindingQueries.length).toBeGreaterThanOrEqual(25);
    for (const q of antiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified business query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} view misclassified business query: ${q}`).toBe(false);
      }
    }
  });

  it('covers Wave 29 customs amendment/rebate interlock and inventory reserve/shipping-plan readiness without GUIDE_INTENT_RE false blinding', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const wiki60 = fs.readFileSync(path.join(repoRoot, 'wiki/pages/60-装箱出运报关与信用证.md'), 'utf8');
    expect(wiki60).toContain('与出口退税申报的回程互锁');
    expect(wiki60).toContain('排除客诉退货残次品库存');
    expect(wiki60).toContain('已取消/已结案订单及已关闭条目禁止锁库');
    const wiki72 = fs.readFileSync(path.join(repoRoot, 'wiki/pages/72-财务核销结账与报表.md'), 'utf8');
    expect(wiki72).toContain('与报关改单及退关的双向互锁');
    expect(wiki72).toContain('自动向财务派发复核待办');

    const customsHit = searchManualGuides('报关单已经申报或收到出口退税后为什么不能登记改单？退税草稿状态改单会怎样？', { currentView: 'customs' })
      .find(h => h.id === 'builtin:customs-export-rebate');
    expect(customsHit).toBeTruthy();
    expect(customsHit!.content).toContain('已申报');
    expect(customsHit!.content).toContain('已收退税');
    expect(customsHit!.content).toContain('自动派发财务复核待办');

    const planHit = searchManualGuides('出运计划就绪度怎么计算库存真实可用量？客诉退货和质检冻结数量会计入吗？', { currentView: 'shipments' })
      .find(h => h.id === 'builtin:shipping-plans');
    expect(planHit).toBeTruthy();
    expect(planHit!.content).toContain('排除客诉退货残次品隔离库存');
    expect(planHit!.content).toContain('优先精准匹配该生产分支对应批次');

    const invHit = searchManualGuides('已取消或已结案的订单条目还能办理库存预留锁库吗？', { currentView: 'inventory' })
      .find(h => h.id === 'builtin:inventory-split-transfer-warehouse-guard');
    expect(invHit).toBeTruthy();
    expect(invHit!.content).toContain('已取消订单、已结案订单及已关闭的订单条目严禁锁库预留');

    const w29AntiBlindingQueries = [
      '帮我查一下报关单 CD-2612-001 关联的退税申报单是什么状态',
      '目前有哪些已放行报关单还没申报出口退税',
      '上个月一共收到了多少出口退税款',
      '查一下本周有几票报关单做过改单',
      '帮我列出所有草稿状态的出口退税申报单',
      '这票出运 SHP-2612-008 的退税申报撤回了吗',
      '出口退税台账里还有多少张报关单缺专票',
      '订单 SO-2612-005 现在的可用库存还剩多少米',
      '查一下仓库里目前有多少客诉退货隔离库存',
      '这批库存 LOT-2612-01 被预留锁定了多少件',
      '帮我统计一下目前所有未释放的库存预留记录有哪些',
      '哪些出运计划现在已经全部完工就绪可以转出运',
      '出运计划 SP-2612-003 对应生产分支实际可用量还差多少件',
      '查一下目前有多少商业借样占用的库存还没归还',
      '帮我看下这批面料在质检冻结中的数量是多少',
      '今天有几票报关改单待财务复核',
      '把这票报关单提交改单申请并附上海关回执',
      '帮我把这批可用库存预留给订单 SO-2612-009',
      '看看 SO-2612-002 下哪些订单条目还有可分配现货',
      '目前所有已申报但未收款的出口退税单总金额是多少',
      '这家客户今年累计办理了多少次报关改单',
      '查一下哪些已结案订单下面还有残留未释放预留',
      '帮我列出当前所有在手出运计划的就绪进度',
      '这笔退税申报 REB-2612-004 税务核准通过了没有',
      '看看这批成衣库存还能分出多少件给 SP-2612-006',
      '本月有几张报关单关联了多张增值税专用发票',
      '查一下哪个仓库的隔离待处置库存最多',
      '目前有哪些草稿退税单需要财务复核',
      '帮我算一下 SO-2612-011 这单能退多少出口退税',
      '列出上周所有已离港但未登记出口退税的出运单',
      '这票出运计划 SP-2612-007 关联的生产分支完工多少了',
      '查一下已撤回的出口退税申报单有哪些',
      '帮我查一下有哪些库存批次呆滞超过 90 天',
      '今天有几票出运计划待转正式出运',
      '看看这批客诉退货库存现在放在哪个仓库',
      '帮我导出本月所有已收款的出口退税明细',
      '查询所有出运计划里就绪度低于 100% 的订单行明细',
      '查下出运计划就绪度低于 80% 的明细',
      '帮我核对一下报关改单派发的财务复核待办现在谁在跟进',
      '对比一下 QUO-2026-015 的内部面料核价快照和供应商实报价差额',
    ];
    const views = [
      'home', 'orders', 'orders/detail', 'shipments', 'customs', 'inventory', 'approvals',
      'crm', 'suppliers', 'claims', 'invoices', 'payment-vouchers', 'reports',
    ] as const;
    expect(w29AntiBlindingQueries.length).toBeGreaterThanOrEqual(40);
    for (const q of w29AntiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified Wave 29 business query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} view misclassified Wave 29 business query: ${q}`).toBe(false);
      }
    }
    expect(isPureSoftwareGuideQuestion('怎么查询报关单进度？')).toBe(true);
    expect(isPureSoftwareGuideQuestion('怎么查询报关单进度？', 'customs')).toBe(true);
  });

  it('covers Wave 30 finance conservation rules (domestic VAT credit refund, cross-month reversal vouchers, L/C dedicated proceeds) without GUIDE_INTENT_RE false blinding', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const wiki72 = fs.readFileSync(path.join(repoRoot, 'wiki/pages/72-财务核销结账与报表.md'), 'utf8');
    expect(wiki72).toContain('信用证（L/C）承付收汇专款保护');
    expect(wiki72).toContain('不可跨客户使用，也不可超额挪用至非本证订单或发票');
    expect(wiki72).toContain('历史已发生月份仍完整保留原正向分录不被抹除，而在冲回发生所在月份生成对称反向红冲凭证');
    expect(wiki72).toContain('售后贷项现金退款（及退款冲回）');
    expect(wiki72).toContain('2221.01.02');

    const wiki75 = fs.readFileSync(path.join(repoRoot, 'wiki/pages/75-风险合规与售后索赔.md'), 'utf8');
    expect(wiki75).toContain('关联纯内销国内含税发票（`DVI-*`）的贷项办理现金退款（及未关闭案件退款冲回）');
    expect(wiki75).toContain('2221.01.02');

    const domesticHit = searchManualGuides('纯内销国内含税发票 DVI 售后贷项现金退款怎么拆冲销项税 2221.01.02？订单实际核算会重复扣税吗？', { currentView: 'claims' })
      .find(h => h.id === 'builtin:domestic-trade-vat-invoice' || h.id === 'builtin:claims-quote-order-change');
    expect(domesticHit).toBeTruthy();
    expect(domesticHit!.content).toContain('2221.01.02');
    expect(domesticHit!.content).toContain('不含税');

    const finHit = searchManualGuides('跨月冲回银行扣费或核销的凭证怎么出？会抹除历史月吗？信用证承付收汇能不能挪用到非本证订单？', { currentView: 'payment-vouchers' })
      .find(h => h.id === 'builtin:finance-receipts-fx-close');
    expect(finHit).toBeTruthy();
    expect(finHit!.content).toContain('历史月完整保留原正向分录不被抹除');
    expect(finHit!.content).toContain('对称反向红冲凭证');
    expect(finHit!.content).toContain('不可跨客户使用，也不可超额挪用至非本证订单或发票');

    for (const hit of listBuiltinGuides()) {
      expect(hit.content, hit.id).not.toMatch(/\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i);
    }

    const w30AntiBlindingQueries = [
      '帮我查一下国内含税发票 DVI-2612-001 对应的贷项现金退款冲了多少销项税',
      '上个月内销全额退货订单 SO-2612-012 的不含税净收入现在是多少',
      '查一下本周有几笔跨月冲回的银行扣费凭证',
      '帮我列出本月生成的全部反向红冲凭证明细',
      '这笔银行扣费 BR-2612-009 冲回后历史月凭证有没有变化',
      '查一下信用证承付到账 BR-2612-015 还有多少余额可以核销本证发票',
      '订单 SO-2612-018 关联的信用证收汇目前核销了多少美元',
      '帮我看看上个月 2221.01.02 销项税一共冲减了多少钱',
      '这笔贷项通知单 CN-2612-004 现金退款冲回了没有',
      '目前有哪些未结清的内销含税贷项通知单还没办现金退款',
      '查一下本月 6001 主营业务收入贷项退款冲减了多少人民币',
      '这家客户今年国内含税发票一共开了多少张',
      '帮我统计上个月所有已冲回的收款核销记录有哪些',
      '这笔收款核销记录是什么时候被冲回的',
      '查一下 2026-11 月的期末结账现在是已结账还是重开状态',
      '哪些信用证交单已经承付到账但还没完成发票核销',
      '帮我核对一下 BR-2612-021 这笔水单是不是属于信用证专款',
      '这个客户名下目前还有多少未归属的银行到账余额',
      '查一下本月财务导出的凭证里有没有借贷不平的记录',
      'CLM-2612-011 这起内销客诉的现金退款凭证付出去多少钱',
      '帮我算一下 SO-2612-019 扣除内销贷项后的实际毛利率是多少',
      '目前有哪些订单的信用证承付金额还没收齐',
      '查一下上个月有哪些应收红冲更正同步恢复了销项税',
      '把这笔信用证到账核销到发票 CI-2612-007 上',
      '帮我导出 2026-11 月的建议会计凭证明细',
      '查一下今天有几笔供应商付款申请还在等我审批',
      '帮我看下这批库存 LOT-2612-08 的库存金额是多少',
      '目前有哪些采购订单已经超过要求交期还没收货',
      '这家供应商上个月的应付票据一共付了多少钱',
      '查一下本月有没有跨月冲回的收款核销影响结账锁',
      '看看 SO-2612-022 这张纯内销单的销项税额是多少',
      '哪些内销含税发票已经收清但还没结案',
      '帮我列出当前所有未核销的外币银行到账流水',
      '这笔银行水单 BR-2612-030 归属给哪个订单了',
      '查一下本月一共登记了多少笔银行扣费',
      '帮我对比一下 2026-10 和 2026-11 两个月的汇兑损益',
      '这家客户目前还有多少待核销预收余额',
      '昨天冲回的那笔国内含税发票红冲更正现在谁在跟进',
      '查一下目前有多少张国内含税发票还在待财务确认状态',
      '帮我查一下本周有哪些已关闭的售后索赔案件',
      '这笔 L/C 承付到账还能给本证订单分出多少美元',
      '查一下当前哪些外币月份还没维护月末汇率',
    ];
    const views = [
      'home', 'orders', 'orders/detail', 'procurement', 'inventory', 'shipments', 'customs',
      'approvals', 'crm', 'suppliers', 'claims', 'invoices', 'payment-vouchers', 'reports', 'assistant',
    ] as const;
    expect(w30AntiBlindingQueries.length).toBeGreaterThanOrEqual(40);
    for (const q of w30AntiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified Wave 30 business query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} view misclassified Wave 30 business query: ${q}`).toBe(false);
      }
    }
    expect(isPureSoftwareGuideQuestion('国内含税发票贷项现金退款凭证怎么冲减销项税？')).toBe(true);
    expect(isPureSoftwareGuideQuestion('跨月冲回银行扣费凭证怎么处理？', 'payment-vouchers')).toBe(true);
  });

  it('covers Wave 31–32 sync (8 topics): coldstart 5/6-step wizard, floating copilot modal coexistence, external MCP clients, 4-dec purchase pricing, fabric needsManualReview & material delete guard, multi-currency bank PDF & CI externalRef, 4 handover objects & risk withdraw, and H2 QC attachment hiding with zero GUIDE_INTENT_RE false blinding', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const readWiki = (name: string) => fs.readFileSync(path.join(repoRoot, 'wiki/pages', name), 'utf8');

    // 1. 数据中心一站式 5/6 步迁入向导与「本公司无历史未结旧账」确认/撤销
    const wiki00 = readWiki('00-阅读指引.md');
    const wiki10 = readWiki('10-公司初始化组织与多小组权限.md');
    expect(wiki00).toContain('迁入与期初');
    expect(wiki00).toContain('本公司无历史未结旧账');
    expect(wiki10).toContain('数据中心一站式迁入向导');
    expect(wiki10).toContain('本公司无历史未结旧账');
    expect(wiki10).toContain('撤销确认');
    const coldStartHit = searchManualGuides('新公司怎么在数据中心迁入与期初走 5 步迁入向导？零旧账怎么开启或撤销本公司无历史未结旧账确认？', { currentView: 'data-center' })
      .find(h => h.id === 'builtin:cold-start');
    expect(coldStartHit).toBeTruthy();
    expect(coldStartHit!.content).toContain('迁入与期初');
    expect(coldStartHit!.content).toContain('本公司无历史未结旧账');
    expect(coldStartHit!.content).toContain('撤销确认');

    // 2. 右下角悬浮伴侣与模态弹窗/业务抽屉无遮罩共存（含 Esc 分层与 ⌘K 自动避让，无自指句）
    expect(wiki00).toContain('模态弹窗或业务详情抽屉');
    expect(wiki00).toContain('不会穿透关闭底层的模态弹窗或业务抽屉');
    expect(wiki00).toContain('自动避让');
    expect(wiki00).not.toMatch(/去查手册|点小竹|问小竹/);
    const copilotHit = searchManualGuides('打开模态弹窗或业务抽屉时右下角悬浮伴侣怎么无遮罩共存？按 Esc 会关闭底层抽屉吗？和 ⌘K 冲突吗？', { currentView: 'assistant' })
      .find(h => h.id === 'builtin:remember-me-and-xiaozhu-stream');
    expect(copilotHit).toBeTruthy();
    expect(copilotHit!.content).toContain('无遮罩共存');
    expect(copilotHit!.content).toContain('同时点击、打字提问');
    expect(copilotHit!.content).toContain('不会穿透关闭底层的模态弹窗或业务抽屉');
    expect(copilotHit!.content).toContain('自动避让');
    expect(copilotHit!.content).not.toMatch(/去查手册|点小竹|问小竹/);

    // 3. 外部 MCP 多客户端（Claude Code / Codex / Cursor / 通用 HTTP `"type": "http"` Streamable HTTP、90 天长期密钥与短期连接）
    const mcpHit = searchManualGuides('外部 MCP 客户端 Claude Code、Codex、Cursor 和通用 HTTP type http Streamable HTTP 怎么配置？90 天长期密钥和 2 小时短期连接有什么区别？', { currentView: 'account' })
      .find(h => h.id === 'builtin:external-mcp-clients');
    expect(mcpHit).toBeTruthy();
    expect(mcpHit!.content).toContain('Claude Code');
    expect(mcpHit!.content).toContain('Codex');
    expect(mcpHit!.content).toContain('Cursor');
    expect(mcpHit!.content).toContain('"type": "http"');
    expect(mcpHit!.content).toContain('Streamable HTTP');
    expect(mcpHit!.content).toContain('90 天');
    expect(mcpHit!.content).toContain('2 小时');
    expect(mcpHit!.content).toContain('x-bambook-agent-key');
    expect(mcpHit!.content).toContain('/api/mist/mcp');

    // 4. 采购合同 3–4 位小数单价精显 vs 销售订单 2 位小数约束
    const wiki48 = readWiki('48-单据生成与发送.md');
    const wiki70 = readWiki('70-采购结算票据与付款.md');
    expect(wiki70).toContain('3–4 位小数单价精显');
    expect(wiki70).toContain('2 位分位（分）精确半入舍入');
    expect(wiki70).toContain('最多 2 位小数');
    expect(wiki48).toContain('2–4 位小数精显');
    expect(wiki48).toContain('最多 2 位小数');
    const purchaseDecHit = searchManualGuides('采购合同怎么录入 3 到 4 位小数单价？PO PDF 和结算应付页保留几位小数？行小计怎么舍入？销售订单也能录 4 位小数吗？', { currentView: 'procurement' })
      .find(h => h.id === 'builtin:batch-procurement-and-payables-ux');
    expect(purchaseDecHit).toBeTruthy();
    expect(purchaseDecHit!.content).toContain('最多 4 位小数');
    expect(purchaseDecHit!.content).toContain('PO PDF');
    expect(purchaseDecHit!.content).toContain('保留 2–4 位小数精显');
    expect(purchaseDecHit!.content).toContain('2 位分位（分）精确半入舍入');
    expect(purchaseDecHit!.content).toContain('最多 2 位小数');

    // 5. 面料工艺核价人工复核标记传递至退税定价试算与报价主管审批 + 被启用标准引用的原料禁删保护
    const wiki50 = readWiki('50-报价版本与订单变更.md');
    const wiki71 = readWiki('71-定价试算与市场参考.md');
    expect(wiki71).not.toContain('needsManualReview');
    expect(wiki71).toContain('需人工复核标记');
    expect(wiki71).toContain('被引用原料禁删保护');
    expect(wiki71).toContain('需人工复核');
    expect(wiki50).toContain('需人工复核');
    const fabricHit = searchManualGuides('面料工艺核价超克重上限或特殊加工触发需人工复核后怎么传递到退税定价试算和报价主管审批？为什么删除被启用核价标准引用的原料会被拦截？', { currentView: 'pricing' })
      .find(h => h.id === 'builtin:fabric-costing-engine');
    expect(fabricHit).toBeTruthy();
    expect(fabricHit!.content).not.toContain('needsManualReview');
    expect(fabricHit!.content).not.toContain('bambook_fabric_cost_calc');
    expect(fabricHit!.content).toContain('需人工复核');
    expect(fabricHit!.content).toContain('拦截删除');
    expect(fabricHit!.content).toContain('启用中的供应商面料核价标准');

    // 6. PI / SC / 常规收费 CI / SOA 自动优先注入同币种在用公司收款银行账户及 CI externalRef 写入 PDF 与重签校验
    expect(wiki10).toContain('自动优先注入「财务管理 → 账户与余额」中同币种、未销户的在用公司收款银行账户');
    expect(wiki48).toContain('自动优先注入「财务管理 → 账户与余额」中同币种、未销户的在用公司收款银行账户');
    expect(wiki48).toContain('外部发票号写入 PDF 与重签校验');
    const bankInjectHit = searchManualGuides('PI、SC、常规收费 CI 和 SOA 怎么自动优先注入同币种在用公司收款银行账户？无匹配时怎么回退公司默认抬头？CI 的 externalRef 怎么写入 PDF 与重签校验？', { currentView: 'document-center' })
      .find(h => h.id === 'builtin:company-bank-audit');
    expect(bankInjectHit).toBeTruthy();
    expect(bankInjectHit!.content).toContain('同币种、未销户的在用公司收款银行账户');
    expect(bankInjectHit!.content).toContain('回退至公司默认抬头');
    expect(bankInjectHit!.content).toContain('externalRef');
    expect(bankInjectHit!.content).toContain('重签一致性校验');

    // 7. 员工离职/调岗与客户交接新增 4 类在途对象 + 待批风险升级由现负责人撤回解死锁
    const wiki30 = readWiki('30-客户关系智库与供应商管理.md');
    const wiki75 = readWiki('75-风险合规与售后索赔.md');
    expect(wiki30).not.toContain('可一键交接该组织下的在手订单与商机');
    expect(wiki30).toContain('未关闭风险');
    expect(wiki30).toContain('面料核价快照');
    expect(wiki30).toContain('未结索样申请');
    expect(wiki30).toContain('计划中出运计划');
    expect(wiki75).toContain('接手后的当前风险现负责人');
    expect(wiki75).toContain('撤回');
    const handoverHit = searchManualGuides('员工离职调岗和客户交接新增移交哪 4 类在途对象？原申请人离职后待批风险升级怎么由现负责人撤回解死锁？', { currentView: 'risks' })
      .find(h => h.id === 'builtin:handover-and-risk-withdraw');
    expect(handoverHit).toBeTruthy();
    expect(handoverHit!.content).toContain('未关闭风险');
    expect(handoverHit!.content).toContain('面料核价快照');
    expect(handoverHit!.content).toContain('未结索样申请');
    expect(handoverHit!.content).toContain('计划中出运计划');
    expect(handoverHit!.content).toContain('当前风险现负责人');
    expect(handoverHit!.content).toContain('撤回');

    // 8. H2 供应商回签合同、线下发出凭据与合同变更附件对 QC 原件级隐藏（保留技术资料包）
    expect(wiki10).toContain('供应商回签合同、线下发出凭据、合同变更附件');
    expect(wiki10).toContain('原件级隐藏');
    expect(wiki10).toContain('收货交接凭证与检验报告附件');
    expect(wiki70).toContain('供应商回签合同、线下发出凭据、合同变更附件');
    expect(wiki70).toContain('原件级隐藏');
    expect(wiki70).toContain('收货交接凭证与 QC 检验报告附件');
    const h2Hit = searchManualGuides('H2 规则下供应商回签合同、线下发出凭据和合同变更附件对 QC 为什么原件级隐藏？技术资料包还能看吗？', { currentView: 'qc-workbench' })
      .find(h => h.id === 'builtin:team-privacy-scope');
    expect(h2Hit).toBeTruthy();
    expect(h2Hit!.content).toContain('供应商回签合同');
    expect(h2Hit!.content).toContain('线下发出凭据');
    expect(h2Hit!.content).toContain('合同变更附件');
    expect(h2Hit!.content).toContain('原件级隐藏');
    expect(h2Hit!.content).toContain('技术资料包');

    // 零内部英文权限码全量扫描
    for (const hit of listBuiltinGuides()) {
      expect(hit.content, hit.id).not.toMatch(/\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i);
    }

    // 对抗查数负向回归矩阵：Waves 31–32 新领域真实业务数据查改问句绝不可误盲为纯软件问路
    const w3132AntiBlindingQueries = [
      '帮我查一下本公司数据中心现在导入了多少个客户和供应商',
      '公司目前有哪些期初应收发票还没收清',
      '帮我看看数据中心还有几条关联完整性问题没处理',
      '查一下本周有谁创建了新的外部 MCP 连接',
      '公司目前有哪些已启用的长期 Agent 服务身份即将到期',
      '帮我列出本月通过 Claude Code 连接执行了多少条操作记录',
      '查一下采购合同 CG-2612-008 的四位小数单价和合同总额是多少',
      '上个月单价含 4 位小数的辅料采购单有哪些',
      '帮我核对一下 CG-2612-012 结算单的小计金额对不对',
      '这家供应商目前还有几张未结算的加工合同',
      '查一下报价单 QUO-2026-022 关联的面料核价快照有没有触发人工复核',
      '目前有哪些待审批的报价单带着需人工复核标记',
      '帮我列出公司常用原料参考单价表里羊绒现在的含税单价是多少',
      '哪些启用中的面料核价标准引用了桑蚕丝原料',
      '查一下这批面料核价快照的供应商实报价偏差率是多少',
      '帮我查一下订单 SO-2612-025 生成的 PI 和 SC 印的是哪个美元银行账户',
      '这票出运 SHP-2612-014 商业发票的外部发票号 externalRef 是多少',
      '本月有几张商业发票签发前改过外部发票号',
      '帮我看看客户对账单 SOA-2026-0019 上列的是哪个收款账户',
      '查一下欧元在用公司银行账户目前期末余额是多少',
      '张明离职交接后还有几条未关闭风险没转给新负责人',
      '帮我列出李芳名下所有未结索样申请和计划中出运计划',
      '这家客户交接给王强之后名下还有几张在手订单',
      '查一下目前有哪些待批风险升级申请卡在已离职员工名下',
      '帮我看看风险台账里本周新增了几条高风险预警',
      '这笔索样申请 SR-2612-010 现在寄出去了没有',
      '帮我查一下 QC 账号能不能下载 CG-2612-015 的供应商回签合同',
      '这笔采购合同 CG-2612-018 上传了几份合同变更附件',
      '帮我看看订单 SO-2612-028 的技术资料包里有哪些工艺单附件',
      '查一下本月一共上传了多少份线下发出凭据',
      '帮我把这笔采购合同的单价改成 0.0825 美元',
      '帮我新建一条面向华东客户的面料工艺核价草稿',
      '查一下今天有几笔待我审批的报价单超过 24 小时',
      '帮我统计一下本公司目前一共建立了多少份数字产品档案',
      '这家供应商近 30 天新增的收款账户是哪一个',
      '查一下上个月国内贸易纯内销订单的总营收是多少',
      '帮我列出所有尚未关联到账流水的信用证交单',
      '这批库存 LOT-2612-15 在分仓里还剩多少米',
      '帮我导出本月应付票据台账发给我',
      '查一下目前有多少条面料核价快照关联到了已成交订单',
      '把这笔待批风险升级申请撤回',
      '帮我查询一下当前所有未确认的 Agent 提议有哪些',
    ];
    const views = [
      'home', 'data-center', 'account', 'company-settings', 'orders', 'orders/detail',
      'quotations', 'pricing', 'procurement', 'qc-workbench', 'shipments',
      'document-center', 'invoices', 'payment-vouchers', 'crm', 'risks', 'assistant',
    ] as const;
    expect(w3132AntiBlindingQueries.length).toBeGreaterThanOrEqual(40);
    for (const q of w3132AntiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified Wave 31-32 business query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} view misclassified Wave 31-32 business query: ${q}`).toBe(false);
      }
    }

    // 纯软件操作问路正向确认（依赖既有 GUIDE_INTENT_RE 动作/疑问词，不新增裸业务词）
    expect(isPureSoftwareGuideQuestion('数据中心迁入与期初怎么操作？')).toBe(true);
    expect(isPureSoftwareGuideQuestion('外部 MCP 客户端 Claude Code 和 Cursor 怎么配置？', 'account')).toBe(true);
    expect(isPureSoftwareGuideQuestion('采购合同单价最多能填几位小数？怎么和销售订单区分？', 'procurement')).toBe(true);
    expect(isPureSoftwareGuideQuestion('员工离职交接怎么移交未关闭风险和计划中出运计划？', 'risks')).toBe(true);
  });

  it('covers Wave 35 wiki sync across 6 chapters with zero internal permission codes', () => {
    const readWiki = (file: string) => fs.readFileSync(path.resolve(process.cwd(), '..', 'wiki', 'pages', file), 'utf8');
    const wiki10 = readWiki('10-公司初始化组织与多小组权限.md');
    const wiki46 = readWiki('46-面料分段委外-坯布送染厂.md');
    const wiki47 = readWiki('47-库存批次调拨盘点与预留.md');
    const wiki48 = readWiki('48-单据生成与发送.md');
    const wiki71 = readWiki('71-定价试算与市场参考.md');
    const wiki75 = readWiki('75-风险合规与售后索赔.md');

    expect(wiki10).toContain('公司顶层');
    expect(wiki10).toContain('平台移出公司成员');
    expect(wiki10).toContain('平台停用公司后，全员访问立即生效拦截');

    expect(wiki46).toContain('高精度定点核定');
    expect(wiki46).toContain('不再经四舍五入后的展示百分比二次反算');

    expect(wiki47).toContain('存在未离港出运预留或待审批盘点单时，跨仓调拨不自动改写原归属仓');

    expect(wiki48).toContain('装箱单子箱号原样保留');
    expect(wiki48).toContain('应用内弹出 PDF 预览窗口');

    expect(wiki71).toContain('需填复合材料价');
    expect(wiki71).toContain('核价查看权限');

    expect(wiki75).toContain('成品面料直采订单');
    expect(wiki75).toContain('先锋样、匹头样与船样');

    for (const [name, content] of [
      ['10', wiki10],
      ['46', wiki46],
      ['47', wiki47],
      ['48', wiki48],
      ['71', wiki71],
      ['75', wiki75],
    ]) {
      expect(content, `wiki/${name} leaked internal permission code`).not.toMatch(
        /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i,
      );
    }
  });

  it('covers Wave 36–37 sync across 6 wiki chapters and BUILTIN_GUIDES with zero GUIDE_INTENT_RE changes and zero anti-blinding false positives', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const readWiki = (file: string) => fs.readFileSync(path.join(repoRoot, 'wiki/pages', file), 'utf8');
    const wiki00 = readWiki('00-阅读指引.md');
    const wiki60 = readWiki('60-装箱出运报关与信用证.md');
    const wiki70 = readWiki('70-采购结算票据与付款.md');
    const wiki71 = readWiki('71-定价试算与市场参考.md');
    const wiki72 = readWiki('72-财务核销结账与报表.md');
    const wiki75 = readWiki('75-风险合规与售后索赔.md');

    // 1. 60-装箱出运报关与信用证 + builtin:shipping-plans
    expect(wiki60).not.toContain('草稿 / 已确认 / 已转出运 / 已取消');
    expect(wiki60).toContain('计划中 / 已转出运 / 已取消');
    expect(wiki60).toContain('余量计划');
    expect(wiki60).toContain('剩余可排上限封顶');
    expect(wiki60).toContain('纯内销计划自动隐藏海空运选项');
    expect(wiki60).toContain('前后端共用同一套就绪度');
    expect(wiki60).toContain('跨厂');
    const planHit = searchManualGuides('出运计划状态有哪些？部分转单怎么自动保留余量计划？前后端就绪度怎么排除客诉退货和跨厂分支？', { currentView: 'shipments' })
      .find(h => h.id === 'builtin:shipping-plans');
    expect(planHit).toBeTruthy();
    expect(planHit!.content).toContain('计划中 / 已转出运 / 已取消');
    expect(planHit!.content).toContain('余量计划');
    expect(planHit!.content).toContain('剩余可排上限封顶');
    expect(planHit!.content).toContain('纯内销计划自动隐藏海空运选项');
    expect(planHit!.content).toContain('跨厂');

    // 2. 72/70/75 + builtin:finance-receipts-fx-close
    expect(wiki72).toContain('6601 销售费用');
    expect(wiki72).toContain('6603 财务费用');
    expect(wiki72).toContain('不落入 `1405 库存商品`');
    expect(wiki72).toContain('无需反结账已结历史月');
    expect(wiki72).toContain('对称反向');
    expect(wiki70).toContain('6601 销售费用');
    expect(wiki70).toContain('6603 财务费用');
    expect(wiki70).toContain('无需反结账已结历史月');
    expect(wiki75).toContain('无需反结账已结历史月');
    expect(wiki75).toContain('对称反向分录');
    const finHit = searchManualGuides('订单费用转应付票据记 6601 销售费用还是 6603 财务费用？供应商索赔扣款和含预付抵扣结算跨月冲回要反结账吗？', { currentView: 'payment-vouchers' })
      .find(h => h.id === 'builtin:finance-receipts-fx-close');
    expect(finHit).toBeTruthy();
    expect(finHit!.content).toContain('6601 销售费用');
    expect(finHit!.content).toContain('6603 财务费用');
    expect(finHit!.content).toContain('不落入 1405 库存商品');
    expect(finHit!.content).toContain('无需反结账已结历史月');
    expect(finHit!.content).toContain('对称反向红冲凭证');

    // 3. 71-定价试算与市场参考 + builtin:fabric-costing-engine
    expect(wiki71).toContain('高风险基线变更');
    expect(wiki71).toContain('本人登录密码');
    const costHit = searchManualGuides('通过小竹或 Personal Agent 提议维护原料参考单价或供应商面料核价标准为什么要求输入本人登录密码复验？', { currentView: 'pricing' })
      .find(h => h.id === 'builtin:fabric-costing-engine');
    expect(costHit).toBeTruthy();
    expect(costHit!.content).toContain('高风险基线变更');
    expect(costHit!.content).toContain('本人登录密码');

    // 4. 00-阅读指引 + builtin:daily-efficiency-and-guards & builtin:cold-start
    expect(wiki00).toContain('Electron');
    expect(wiki00).toContain('原生窗口按钮');
    expect(wiki00).toContain('原生窗口控制框');
    expect(wiki00).toContain('渲染异常退出');
    expect(wiki00).toContain('重新加载');
    expect(wiki00).not.toMatch(/去查手册|点小竹|问小竹/);
    const electronHits = searchManualGuides('Electron 桌面端 macOS 原生窗口按钮避让和顶栏拖拽怎么用？渲染异常退出自救页怎么重新加载？', { currentView: 'home', limit: 3 });
    expect(electronHits.some(h => h.id === 'builtin:daily-efficiency-and-guards' || h.id === 'builtin:cold-start')).toBe(true);
    const electronText = electronHits.map(h => h.content).join('\n');
    expect(electronText).toContain('原生窗口按钮');
    expect(electronText).toContain('原生窗口控制框');
    expect(electronText).toContain('重新加载');

    // Zero internal permission codes across all 6 updated chapters and all builtin guides
    for (const [name, content] of [
      ['00', wiki00],
      ['60', wiki60],
      ['70', wiki70],
      ['71', wiki71],
      ['72', wiki72],
      ['75', wiki75],
    ]) {
      expect(content, `wiki/${name} leaked internal permission code`).not.toMatch(
        /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i,
      );
    }
    for (const hit of listBuiltinGuides()) {
      expect(hit.content, hit.id).not.toMatch(/\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i);
    }

    // Wave 36–37 anti-blinding matrix: real business queries must NEVER be misclassified as pure software guide
    const w37AntiBlindingQueries = [
      '帮我查一下出运计划 SP-2612-001 部分转单后自动生成的余量计划编号是多少',
      '目前有哪些计划中的出运计划还没有转为正式出运',
      '帮我核对一下本月订单费用转应付票据记入 6601 销售费用的总金额是多少',
      '查一下上个月银行手续费转应付记入 6603 财务费用的票据有哪些',
      '这笔供应商索赔扣款 DD-2612-003 跨月冲回后的反向凭证生成了没有',
      '帮我查一下含预付抵扣的结算单上个月冲回了几笔',
      '帮我修改羊毛原料参考单价为 128 元每公斤',
      '查一下本周有谁通过小竹提议修改了供应商面料核价标准',
      '把这笔订单的运费转成应付票据发给财务',
      '列出今天所有已转出运和已取消的出运计划',
    ];
    const views = ['home', 'shipments', 'payment-vouchers', 'pricing', 'claims', 'assistant'] as const;
    for (const q of w37AntiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified Wave 37 query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} misclassified Wave 37 query: ${q}`).toBe(false);
      }
    }

    // Positive pure software-guide checks (using untouched GUIDE_INTENT_RE)
    expect(isPureSoftwareGuideQuestion('出运计划部分转单怎么保留余量计划？', 'shipments')).toBe(true);
    expect(isPureSoftwareGuideQuestion('订单费用转应付票据凭证怎么记科目？', 'payment-vouchers')).toBe(true);
    expect(isPureSoftwareGuideQuestion('桌面端渲染异常退出怎么恢复重新加载？', 'home')).toBe(true);
  });

  it('covers Wave 40 Track 2 sync of Wave 39 rules across wiki/pages (10, 20, 40, 60) and BUILTIN_GUIDES with zero GUIDE_INTENT_RE changes and anti-blinding regression', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const readWiki = (file: string) => fs.readFileSync(path.join(repoRoot, 'wiki/pages', file), 'utf8');
    const wiki10 = readWiki('10-公司初始化组织与多小组权限.md');
    const wiki20 = readWiki('20-我的工作审批与日程.md');
    const wiki40 = readWiki('40-数字档案产品开发与寻样.md');
    const wiki60 = readWiki('60-装箱出运报关与信用证.md');

    const PERM_CODE_RE = /\b[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;

    // 1. Preserve verifiedCommit frontmatter & zero internal permission codes
    for (const [name, content] of [
      ['10', wiki10],
      ['20', wiki20],
      ['40', wiki40],
      ['60', wiki60],
    ]) {
      expect(content, `wiki/${name} missing verifiedCommit`).toMatch(/^verifiedCommit:\s*[0-9a-f]{7,40}$/m);
      expect(content, `wiki/${name} leaked internal permission code`).not.toMatch(PERM_CODE_RE);
    }

    // 2. 40-数字档案产品开发与寻样.md
    expect(wiki40).toContain('产品开发编辑权与样品间办理双权');
    expect(wiki40).toContain('未冻结/未停用');
    expect(wiki40).toContain('自动重开开票待办');
    expect(wiki40).toContain('冻结附件增删');
    expect(wiki40).toContain('冻结供应来源移除');
    expect(wiki40).toContain('克重（g/m²）与门幅（cm）须填写大于 0');
    expect(wiki40).toContain('保留其原有历史已归档产品');
    expect(wiki40).toContain('替换为在用产品');

    // 3. 60-装箱出运报关与信用证.md
    expect(wiki60).toContain('作废商业发票（CI）前须先作废同票同订单已签发的汇票（DFT）');
    expect(wiki60).toContain('提单（BL）仅允许关联本票有效未作废的提单补料单（SI）');
    expect(wiki60).toContain('解绑清空');
    expect(wiki60).toContain('锁死申报商品项编辑与调整');
    expect(wiki60).toContain('退回草稿');
    expect(wiki60).toContain('并列展示不符点处理摘要与银行水单号');
    expect(wiki60).toContain('已注销的信用证冻结附件追加');
    expect(wiki60).toContain('每次改证日期不得早于前次修改书日期');

    // 4. 10 & 20 chapters
    expect(wiki10).toContain('客户跟进与商机写操作与客户档案维护权及管辖范围同源');
    expect(wiki20).toContain('客户跟进与商机的写操作与客户档案维护权及管辖范围同源');
    expect(wiki20).toContain('仅向具备产品开发编辑权的账号展示「开发草稿」结果');
    expect(wiki20).toContain('仅向公司管理员显示「通知订阅 / 去设置」入口');

    // 5. BUILTIN_GUIDES content, retrieval, zero ** and zero permission codes
    const byId = new Map(listBuiltinGuides().map(item => [item.id, item]));
    const relArchive = byId.get('builtin:relations-and-archive')!;
    expect(relArchive.content).toContain('产品开发编辑与样品间办理双权');
    expect(relArchive.content).toContain('自动重开开票待办');
    expect(relArchive.content).toContain('冻结附件增删');
    expect(relArchive.content).toContain('冻结供应来源移除');
    expect(relArchive.content).toContain('克重（g/m²）与门幅（cm）须大于 0');
    expect(relArchive.content).toContain('替换为在用产品');

    const shipDocs = byId.get('builtin:shipment-docs-departure')!;
    expect(shipDocs.content).toContain('作废商业发票（CI）前须先作废同票同订单已签发汇票（DFT）');
    expect(shipDocs.content).toContain('提单（BL）仅允许关联本票有效未作废提单补料单（SI）并支持解绑清空');

    const customs = byId.get('builtin:customs-export-rebate')!;
    expect(customs.content).toContain('锁死申报商品项编辑与调整');
    expect(customs.content).toContain('退回草稿');

    const lcGuide = byId.get('builtin:lc-receipt-mutual-exclusion')!;
    expect(lcGuide.content).toContain('并列展示不符点处理摘要与银行水单号');
    expect(lcGuide.content).toContain('已注销信用证冻结附件追加');
    expect(lcGuide.content).toContain('改证日期不得早于前次修改书日期');

    const teamScope = byId.get('builtin:team-privacy-scope')!;
    expect(teamScope.content).toContain('客户跟进与商机写操作与客户档案维护权及管辖范围同源');

    const dailyGuards = byId.get('builtin:daily-efficiency-and-guards')!;
    expect(dailyGuards.content).toContain('开发草稿仅向具备产品开发编辑权的账号展示');
    expect(dailyGuards.content).toContain('仅向公司管理员显示「通知订阅 / 去设置」入口');

    for (const id of [
      'builtin:relations-and-archive',
      'builtin:shipment-docs-departure',
      'builtin:customs-export-rebate',
      'builtin:lc-receipt-mutual-exclusion',
      'builtin:team-privacy-scope',
      'builtin:daily-efficiency-and-guards',
    ]) {
      const entry = byId.get(id)!;
      expect(entry.content, `${id} leaked internal permission code`).not.toMatch(PERM_CODE_RE);
      expect(entry.content, `${id} contains literal markdown **`).not.toContain('**');
    }

    // Retrieval verification
    expect(
      searchManualGuides('索样据单寄出需要什么权限？样品费发票被财务驳回后会自动重开开票待办吗？', { currentView: 'samples', limit: 3 })
        .some(h => h.id === 'builtin:relations-and-archive'),
    ).toBe(true);
    expect(
      searchManualGuides('作废商业发票 CI 前为什么必须先作废汇票 DFT？提单 BL 怎么关联和解绑提单补料 SI？', { currentView: 'document-center', limit: 3 })
        .some(h => h.id === 'builtin:shipment-docs-departure'),
    ).toBe(true);
    expect(
      searchManualGuides('信用证不符点承付后怎么展示处理摘要和银行水单号？改证日期为什么不能早于前次修改书？', { currentView: 'customs', limit: 3 })
        .some(h => h.id === 'builtin:lc-receipt-mutual-exclusion'),
    ).toBe(true);
    expect(
      searchManualGuides('全局搜索为什么看不到开发草稿？通知中心为什么看不到通知订阅去设置？', { currentView: 'home', limit: 3 })
        .some(h => h.id === 'builtin:daily-efficiency-and-guards'),
    ).toBe(true);

    // Anti-blinding negative regression: real business queries about Wave 39 entities must NEVER be classified as pure software guide
    const w40AntiBlindingQueries = [
      '查一下索样 SR-2612-001 的样品费发票被财务驳回后重开的待办处理完了吗',
      '帮我看看出运 SHP-2612-002 下还有哪些已签发汇票没作废',
      '提单 BL-2612-003 现在关联的是哪张提单补料单',
      '查一下报关单 CD-2612-004 是不是已经退回草稿可以改商品项了',
      '帮我看看信用证 LC-2612-005 不符点承付后关联的银行水单号是多少',
      '列出当前所有暂停活动里还挂着已归档产品的记录有哪些',
      '帮我查一下客户 Northwind Atelier 本月有哪些跟进和商机记录',
      '查一下今天全局搜索里有哪些开发草稿还没有提交',
    ];
    const views = ['home', 'samples', 'products', 'document-center', 'customs', 'crm', 'notifications'] as const;
    for (const q of w40AntiBlindingQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view misclassified Wave 40 query: ${q}`).toBe(false);
      for (const view of views) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view} misclassified Wave 40 query: ${q}`).toBe(false);
      }
    }

    // Positive pure software-guide queries (using untouched GUIDE_INTENT_RE)
    expect(isPureSoftwareGuideQuestion('为什么不能作废商业发票提示先作废汇票？', 'document-center')).toBe(true);
    expect(isPureSoftwareGuideQuestion('全局搜索为什么看不到开发草稿？', 'home')).toBe(true);
    expect(isPureSoftwareGuideQuestion('已申报的报关单为什么不能编辑商品项？', 'customs')).toBe(true);
  });

  it('loads all 6 wiki/roles/*.md role quickstart manuals and syncs W48–W56 UI-Agent & voice guide with zero permission leaks', () => {
    resetManualKnowledgeCache();
    const PERM_CODE_RE = /\b[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;

    // 1. Dynamically validate every wiki/roles/*.md currently present on disk (smoothly supports both pre- and post-Track-59B 6-role files)
    const wikiRolesDir = path.resolve(__dirname, '../../../wiki/roles');
    const diskRoleFiles = fs.existsSync(wikiRolesDir)
      ? fs.readdirSync(wikiRolesDir).filter(f => f.endsWith('.md')).sort()
      : [];
    expect(diskRoleFiles.length).toBeGreaterThanOrEqual(6);

    const ROLE_QUERY_MAP: Record<string, { query: string; currentView: string }> = {
      'sales.md': { query: '我是新来的业务员，外贸内销跟单第一天怎么做？', currentView: 'crm' },
      'sales_manager.md': { query: '我是新来的部门主管，本组审批手写签字和带风险放行第一天怎么做？', currentView: 'approvals' },
      'qc.md': { query: '我是新来的质检 QC，产前样和大货尾查第一天怎么做？', currentView: 'qc-workbench' },
      'logistics.md': { query: '我是新来的后勤船务单证，出运计划和报关第一天怎么做？', currentView: 'shipments' },
      'finance.md': { query: '我是新来的财务会计，收款核销和付款结账第一天怎么做？', currentView: 'payment-vouchers' },
      'admin.md': { query: '我是新来的总经理管理员，建厂初始化和审批授权第一天怎么做？', currentView: 'company-settings' },
    };

    for (const file of diskRoleFiles) {
      const probe = ROLE_QUERY_MAP[file];
      expect(probe, `unregistered wiki/roles file: ${file}`).toBeTruthy();
      expect(needsSoftwareGuide(probe.query, probe.currentView), probe.query).toBe(true);
      expect(isPureSoftwareGuideQuestion(probe.query, probe.currentView), probe.query).toBe(true);
      const hits = searchManualGuides(probe.query, { currentView: probe.currentView, limit: 3 });
      const expectedFile = `wiki:roles/${file}`;
      const roleHit = hits.find(h => h.id.startsWith(expectedFile));
      expect(roleHit, `expected ${expectedFile} hit for "${probe.query}", got ${hits.map(h => h.id).join(', ')}`).toBeTruthy();
      expect(roleHit!.source).toContain('岗位实战手册');
      expect(roleHit!.content).not.toMatch(PERM_CODE_RE);
    }

    // Even from home view without explicit view hint, specific role onboarding query hits its role manual
    const homeLogisticsHits = searchManualGuides('我是新来的船务，第一天怎么做？', { currentView: 'home', limit: 3 });
    expect(homeLogisticsHits.some(h => h.id.startsWith('wiki:roles/logistics.md'))).toBe(true);
    const homeFinanceHits = searchManualGuides('我是新来的财务，第一天怎么做？', { currentView: 'home', limit: 3 });
    expect(homeFinanceHits.some(h => h.id.startsWith('wiki:roles/finance.md'))).toBe(true);

    // 2. Builtin guide builtin:xiaozhu-ui-agent-and-voice & updated builtin:new-hire-role-quickstart
    const byId = new Map(listBuiltinGuides().map(item => [item.id, item]));
    const uiAgentGuide = byId.get('builtin:xiaozhu-ui-agent-and-voice');
    expect(uiAgentGuide).toBeTruthy();
    expect(uiAgentGuide!.content).toContain('极光指针');
    expect(uiAgentGuide!.content).toContain('4 轮');
    expect(uiAgentGuide!.content).toContain('语音');
    expect(uiAgentGuide!.content).toContain('拖拽');
    expect(uiAgentGuide!.content).toContain('安全门禁');
    expect(uiAgentGuide!.content).toContain('图文图示动画手册');
    expect(uiAgentGuide!.content).not.toContain('**');
    expect(uiAgentGuide!.content).not.toMatch(PERM_CODE_RE);

    const uiAgentHits = searchManualGuides('小竹 UI-Agent 极光指针免点击自动执行、4 轮跨页续接、语音唤起界面演示和安全门禁怎么用？', { currentView: 'assistant', limit: 3 });
    expect(uiAgentHits[0]?.id).toBe('builtin:xiaozhu-ui-agent-and-voice');

    // Keep zero permission codes and no leaked internal fabric-costing identifiers across every builtin guide
    for (const hit of listBuiltinGuides()) {
      expect(hit.content, hit.id).not.toMatch(PERM_CODE_RE);
      expect(`${hit.title}\n${hit.module}\n${hit.source}\n${hit.content}`, hit.id).not.toMatch(/bambook_fabric_cost_calc|needsManualReview/);
    }

    // Anti-blinding: business queries mentioning role words must NOT become pure software guides
    for (const q of [
      '帮我查一下船务今天有哪些出运计划待发',
      '财务本月已经收款多少美元',
      '查一下业务员张伟手上有几张待审批订单',
    ]) {
      expect(isPureSoftwareGuideQuestion(q), q).toBe(false);
    }
  });

  it('sanitizes extended and multi-segment permission codes without corrupting times or URLs', () => {
    const raw = [
      '导出日志需要 `audit:export` 或 data:export:full 权限，删除需要 orders:delete。',
      '报关放行需要 `customs:clear`，船务办理需要 logistics:handle，小竹对话需要 ai:chat。',
      '查看薪资需要 `hr:salary:read` 或 sensitive:salary，大额审批需要 vouchers:approve:pay_gt5（invoices:approve:writeoff）。',
      '每日 12:30 与 09:00:00 定时汇总，访问 http://example.com 或 https://bambook.sylway.cloud/app，联系 mailto:support@example.com。',
    ].join('\n');
    const clean = sanitizeGuideContentForStaff(raw);
    expect(clean).not.toMatch(/audit:export|data:export:full|orders:delete|customs:clear|logistics:handle|ai:chat|hr:salary:read|sensitive:salary|vouchers:approve:pay_gt5|invoices:approve:writeoff/);
    expect(clean).toContain('对应业务权限');
    expect(clean).toContain('12:30');
    expect(clean).toContain('09:00:00');
    expect(clean).toContain('http://example.com');
    expect(clean).toContain('https://bambook.sylway.cloud/app');
    expect(clean).toContain('mailto:support@example.com');
  });

  it('W176: guards VIEW_LABELS against Object.prototype keys, normalizes view aliases, and includes cockpit on all home builtin guides', () => {
    // 1. Prototype keys never return Object.prototype functions
    for (const protoKey of ['toString', 'valueOf', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(viewDisplayLabel(protoKey)).toBeUndefined();
      const hits = searchManualGuides('unmatched_xyz_999', { currentView: protoKey, limit: 3 });
      expect(hits).toEqual([]);
    }

    // 2. Canonical alias normalization matches display labels and search scoring identically
    expect(viewDisplayLabel('home')).toBe('我的工作');
    expect(viewDisplayLabel('cockpit')).toBe('我的工作');
    expect(viewDisplayLabel('documents')).toBe(viewDisplayLabel('document-center'));
    expect(viewDisplayLabel('tools')).toBe(viewDisplayLabel('business-tools'));
    expect(viewDisplayLabel('cost-accounting')).toBe(viewDisplayLabel('bom'));
    expect(viewDisplayLabel('DOCUMENTS')).toBe(viewDisplayLabel('document-center'));
    expect(viewDisplayLabel('cockpit:section')).toBe('我的工作');
    expect(viewDisplayLabel('documents:archive')).toBe(viewDisplayLabel('document-center'));
    expect(viewDisplayLabel(':section')).toBeUndefined();

    const homeHits = searchManualGuides('审批与放行', { currentView: 'home', limit: 5 });
    const cockpitHits = searchManualGuides('审批与放行', { currentView: 'cockpit', limit: 5 });
    expect(cockpitHits.map(h => h.id)).toEqual(homeHits.map(h => h.id));

    const docAliasHits = searchManualGuides('单据中心', { currentView: 'documents', limit: 5 });
    const docCanonHits = searchManualGuides('单据中心', { currentView: 'document-center', limit: 5 });
    expect(docAliasHits.map(h => h.id)).toEqual(docCanonHits.map(h => h.id));

    const toolAliasHits = searchManualGuides('汇率', { currentView: 'tools', limit: 5 });
    const toolCanonHits = searchManualGuides('汇率', { currentView: 'business-tools', limit: 5 });
    expect(toolAliasHits.map(h => h.id)).toEqual(toolCanonHits.map(h => h.id));

    const costAliasHits = searchManualGuides('利润', { currentView: 'cost-accounting', limit: 5 });
    const costCanonHits = searchManualGuides('利润', { currentView: 'bom', limit: 5 });
    expect(costAliasHits.map(h => h.id)).toEqual(costCanonHits.map(h => h.id));

    // 3. Every builtin guide previously tied to 'home' is now also discoverable via 'cockpit'
    const homeSource = fs.readFileSync(path.resolve(__dirname, 'manualKnowledge.ts'), 'utf8');
    const viewsLines = homeSource
      .split('\n')
      .filter(line => /^\s*views:\s*\[.*'home'/.test(line));
    expect(viewsLines.length).toBeGreaterThanOrEqual(8);
    for (const line of viewsLines) {
      expect(line, line).toContain("'cockpit'");
    }
  });

  it('Track A: adds builtin:xiaozhu-identity-and-modes, cleans staff-facing jargon, aligns platform-ai.md, and maps extended PERMISSION_CODE_LABELS', () => {
    const byId = new Map(listBuiltinGuides().map(item => [item.id, item]));
    const identityGuide = byId.get('builtin:xiaozhu-identity-and-modes');
    expect(identityGuide).toBeTruthy();
    expect(identityGuide!.content).toContain('小竹');
    expect(identityGuide!.content).toContain('Xiaozhu');
    expect(identityGuide!.content).toContain('方式一');
    expect(identityGuide!.content).toContain('方式二');
    expect(identityGuide!.content).toContain('方式三');
    expect(identityGuide!.content).not.toContain('**');

    const hits = searchManualGuides('悬浮小竹和完整版小竹有什么区别？三种协作方式怎么选？', { currentView: 'assistant', limit: 3 });
    expect(hits.some(h => h.id === 'builtin:xiaozhu-identity-and-modes')).toBe(true);

    // Employee-facing title, module, and content of builtin guides contain zero Personal Agent / UI-Agent / 租户 jargon
    for (const guide of listBuiltinGuides()) {
      const visible = `${guide.title}\n${guide.module}\n${guide.content}`;
      expect(visible, `${guide.id} contains jargon`).not.toMatch(/Personal Agent|UI-Agent|租户/);
    }

    // All newly mapped permission codes translate to specific natural Chinese labels (not generic fallback)
    const mappedCodes: Array<[string, string]> = [
      ['ai:chat', '小竹助手使用权限'],
      ['sensitive:cost', '成本敏感信息查看权限'],
      ['sensitive:profit', '利润敏感信息查看权限'],
      ['vouchers:read', '财务凭证查看权限'],
      ['vouchers:write', '财务凭证办理权限'],
      ['risk:read', '风险中心查看权限'],
      ['tax:read', '税务与退税查看权限'],
      ['emails:read', '智能邮箱查看权限'],
      ['emails:write', '智能邮箱办理权限'],
      ['products:read', '产品档案查看权限'],
      ['suppliers:read', '供应商查看权限'],
    ];
    for (const [code, label] of mappedCodes) {
      const sanitized = sanitizeGuideContentForStaff(`该操作需要 ${code} 权限。`);
      expect(sanitized, code).toContain(label);
      expect(sanitized, code).not.toContain(code);
      expect(sanitized, code).not.toContain('对应业务权限');
    }

    // wiki/sop/platform-ai.md clearly separates floating Xiaozhu vs full-page Xiaozhu and avoids UI-Agent jargon
    const platformAiSop = fs.readFileSync(path.resolve(__dirname, '../../../wiki/sop/platform-ai.md'), 'utf8');
    expect(platformAiSop).toContain('右下角悬浮「小竹」');
    expect(platformAiSop).toContain('左侧完整版「小竹」');
    expect(platformAiSop).not.toContain('UI-Agent');
  });

  it('W2-C P0-3 & P1-2: prevents misrouting real business queries as pure manuals, aligns VIEW_LABELS, and adds 3 new builtin guides', () => {
    resetManualKnowledgeCache();
    const PERM_CODE_RE = /\b[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;

    // 1. P0-3 anti-blinding regression: real business queries with modifiers or operational verbs MUST NOT be treated as pure software guides
    const realBusinessQueries = [
      '哪些本组订单已过交期，逐张说明原因和下一步？',
      '有 3 张订单已过交期，逐张说明原因和下一步',
      '按岗位梳理待审批事项和超期未办任务',
      '帮我登记一笔银行到账',
      '帮我核对未匹配到账和即将到期应收',
      '全公司有哪些配置缺口和单证齐套阻塞项',
      '排程还没接手的出运单有哪些',
      '哪些在手订单和报价单毛利异常？',
    ];
    for (const q of realBusinessQueries) {
      expect(isPureSoftwareGuideQuestion(q), `no-view: ${q}`).toBe(false);
      for (const view of ['cockpit', 'orders', 'approvals', 'payment-vouchers', 'shipments', 'customs', 'dashboard']) {
        expect(isPureSoftwareGuideQuestion(q, view), `${view}: ${q}`).toBe(false);
      }
    }

    // 2. P1-2 VIEW_LABELS additions & alignment
    expect(viewDisplayLabel('dashboard')).toBe('业务全景');
    expect(viewDisplayLabel('relations')).toBe('关系智库');
    expect(viewDisplayLabel('seasons')).toBe('季节性与趋势');
    expect(viewDisplayLabel('products')).toBe('数字档案');
    expect(viewDisplayLabel('marketing')).toBe('营销推广');
    expect(viewDisplayLabel('invoices')).toBe('发票管理');

    // 3. P1-2 & W3-C updated builtin counts (aligned to source truth 76/421), entry points, and 3 new builtin fallback guides
    const byId = new Map(listBuiltinGuides().map(item => [item.id, item]));
    const modeGuide = byId.get('builtin:xiaozhu-identity-and-modes')!;
    expect(modeGuide.content).toContain('76 类');
    expect(modeGuide.content).toContain('待我确认的 Agent 提议');
    const mcpGuide = byId.get('builtin:external-mcp-clients')!;
    expect(mcpGuide.content).toContain('76 类');
    expect(mcpGuide.content).toContain('421 条');

    const newGuides: Array<{ id: string; query: string; view: string; expectedSnippet: string }> = [
      {
        id: 'builtin:dashboard-team-weekly-report',
        query: '业务全景团队周报和主管发出督办怎么操作？',
        view: 'dashboard',
        expectedSnippet: '业务全景',
      },
      {
        id: 'builtin:qc-preproduction-and-four-inspections',
        query: 'QC 产前样和四类检验任务以及异常暂停怎么做？',
        view: 'qc-workbench',
        expectedSnippet: '产前样',
      },
      {
        id: 'builtin:logistics-handoff-and-customs-docs',
        query: '后勤怎么接手本票、装箱分配、签发 CI/PL 和报关单证？',
        view: 'shipments',
        expectedSnippet: '接手本票',
      },
    ];
    for (const item of newGuides) {
      const entry = byId.get(item.id);
      expect(entry, item.id).toBeTruthy();
      expect(entry!.content).toContain(item.expectedSnippet);
      expect(entry!.content).not.toContain('**');
      expect(entry!.content).not.toMatch(PERM_CODE_RE);
      const hits = searchManualGuides(item.query, { currentView: item.view, limit: 3 });
      expect(hits.some(h => h.id === item.id), `${item.id} not retrieved`).toBe(true);
    }

    // 4. Red Team B-P1-3: compound business / calc / status prompts must never misroute to static manual
    for (const q of [
      '怎么核价，顺便按 260g 算一版',
      '报价单怎么还没审批通过',
      '客户星辰的订单为什么卡住了',
      '怎么解除客户星辰的冻结状态',
      '报关流程怎么走，顺便建一票报关单',
    ]) {
      expect(isPureSoftwareGuideQuestion(q), `compound: ${q}`).toBe(false);
      expect(isPureSoftwareGuideQuestion(q, 'pricing'), `compound(pricing): ${q}`).toBe(false);
    }
  });

  it('W5-A Wave 5C P1-5: adds builtin:quotation-cost-ai-advisor, upgrades excel batch import (.xls/30-row header/AI handoff), and extends GUIDE_INTENT_RE', () => {
    const PERM_CODE_RE = /\b(?:ai|orders|quotations|pricing|sensitive|invoices|suppliers|emails|vouchers|settings):[a-z_:]+\b/i;
    const byId = new Map(listBuiltinGuides().map(item => [item.id, item]));

    // 1) builtin:quotation-cost-ai-advisor exists, has zero English permission codes or markdown bold, and covers all key concepts
    const advisor = byId.get('builtin:quotation-cost-ai-advisor');
    expect(advisor).toBeTruthy();
    expect(advisor!.content).toContain('报价成本 AI 审阅');
    expect(advisor!.content).toContain('小竹助手使用权限');
    expect(advisor!.content).toContain('报价编辑');
    expect(advisor!.content).toContain('报价成本查看权限');
    expect(advisor!.content).toContain('跨币种');
    expect(advisor!.content).toContain('跨单位');
    expect(advisor!.content).toContain('人工策略草稿');
    expect(advisor!.content).toContain('不直接落库');
    expect(advisor!.content).not.toContain('**');
    expect(advisor!.content).not.toMatch(PERM_CODE_RE);

    const advisorHits = searchManualGuides('报价成本 AI 审阅怎么用？需要哪些权限，会直接修改落库吗？', { currentView: 'quotations', limit: 3 });
    expect(advisorHits[0]?.id).toBe('builtin:quotation-cost-ai-advisor');

    // 2) Strengthened builtin:excel-deterministic-batch-import covers .xls, 30-row header scan, multi-sheet switcher, and AI handoff
    const excel = byId.get('builtin:excel-deterministic-batch-import');
    expect(excel).toBeTruthy();
    expect(excel!.content).toContain('.xls');
    expect(excel!.content).toContain('前 30 行智能表头扫描');
    expect(excel!.content).toContain('工作表');
    expect(excel!.content).toContain('交给小竹 AI 解析此表格');
    expect(excel!.content).not.toMatch(PERM_CODE_RE);

    const xlsHits = searchManualGuides('支持旧版 .xls 表格解析吗？表头不在第一行怎么办，能不能交给小竹 AI 解析此表格？', { currentView: 'orders', limit: 3 });
    expect(xlsHits[0]?.id).toBe('builtin:excel-deterministic-batch-import');

    // 3) New GUIDE_INTENT_RE triggers match without breaking business-data query exclusion
    for (const q of [
      '支持 .xls 吗',
      '旧版 xls 能导入吗',
      '报价 AI 审阅在哪',
      '成本审阅怎么开启',
      '表格解析失败怎么办',
    ]) {
      expect(needsSoftwareGuide(q), `guide intent: ${q}`).toBe(true);
    }
    expect(isPureSoftwareGuideQuestion('帮我把这份 .xls 订单表解析建草稿')).toBe(false);
    expect(isPureSoftwareGuideQuestion('查一下 QT-2026-001 的成本审阅结果')).toBe(false);
  });

  it('Wave 6 W6B: 自动规则只读无污染试跑与跨模块协同新入口同步且无内部权限码泄露', () => {
    const autoGuide = listBuiltinGuides().find(g => g.id === 'builtin:xiaozhu-automations')!;
    expect(autoGuide).toBeDefined();
    expect(autoGuide.content).toContain('立即试跑');
    expect(autoGuide.content).toContain('只读试跑');
    expect(autoGuide.content).toContain('不推进');
    expect(autoGuide.content).toContain('配额');

    for (const q of [
      '自动规则立即试跑会推进水位吗',
      '退税缺专票怎么直达财务',
      '报关放行怎么直达出运离港',
      'QC放行后怎么去出运计划',
      '采购完工怎么去应付结算',
      '生产抽屉联动悬浮小竹怎么用',
      '纯内销优先怎么开国内发票 DVI',
    ]) {
      expect(needsSoftwareGuide(q), `guide intent: ${q}`).toBe(true);
      expect(searchManualGuides(q, { limit: 3 }).length, `hits for: ${q}`).toBeGreaterThan(0);
    }
  });
});
