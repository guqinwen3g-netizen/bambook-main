import { describe, expect, it } from 'vitest';
import { prepareTrimTaskNotice, trimTaskReadKeys } from './mistGarmentTrimTasks';
import { applyMarketCommand } from './mistMarket';
import { cancelReviewEntity } from './mistOrderGovernance';
import { isBomOrderTerminated } from './mistPlatform';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistFile } from './mistWorkspace';

function trimFixture(now = '2026-10-14T04:00:00.000Z') {
  let serial = 0;
  const ctx: MistContext = {
    id: () => `w37-trim-${++serial}`,
    now,
    actorName: '业务员',
    actorId: 'sales',
    can: () => true,
  };
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand, actor = ctx) => {
    const applied = applyMistCommand(state, command, actor);
    state = applied.state;
    return applied.result;
  };
  const addFile = (id: string, name: string, mimeType = 'text/plain'): MistFile => ({
    id,
    name,
    mimeType,
    createdAt: ctx.now,
    uploadedBy: 'sales',
    storageKey: 'company/' + id,
    size: 120,
  });
  state.files.push(
    addFile('req-file', '辅料要求.txt'),
    addFile('ret-file', '辅料确认样.txt'),
  );
  state.settings.companyProfile = {
    legalName: '测试服装有限公司',
    address: '上海',
    phone: '021-00000000',
  } as NonNullable<typeof state.settings.companyProfile>;
  state.customers.push({
    id: 'cust-1',
    name: '测试客户',
    code: 'C-01',
    country: 'DE',
    city: 'Berlin',
    industry: 'Apparel',
    owner: '业务员',
    ownerId: 'sales',
    grade: 'A',
    currency: 'USD',
    terms: 'T/T',
    incoterm: 'FOB',
    categories: '外套',
    creditLimit: 10000,
    since: '2026-01-01',
  });

  const activeSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '常青拉链厂', type: '辅料' } } }).id);
  const futurePausedSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '未来暂停纽扣厂', type: '辅料' } } }).id);
  run({
    type: 'market.supplier.status',
    payload: { id: futurePausedSupId, status: 'paused', reason: '月底搬迁', effectiveDate: '2026-10-25' },
  });
  const futureBlockedSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '未来停用织带厂', type: '辅料' } } }).id);
  run({
    type: 'market.supplier.status',
    payload: { id: futureBlockedSupId, status: 'blocked', reason: '下月退出', effectiveDate: '2026-10-30' },
  });
  const pausedNowSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '已暂停五金厂', type: '辅料' } } }).id);
  run({
    type: 'market.supplier.status',
    payload: { id: pausedNowSupId, status: 'paused', reason: '色牢度整改', effectiveDate: '2026-10-14' },
  });
  const blockedNowSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '已停用商标厂', type: '辅料' } } }).id);
  run({
    type: 'market.supplier.status',
    payload: { id: blockedNowSupId, status: 'blocked', reason: '合规退出', effectiveDate: '2026-10-14' },
  });
  const serviceSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '申江国际货代', type: '服务商' } } }).id);
  const heldSupId = String(run({ type: 'market.supplier.save', payload: { input: { name: '冻结往来辅料厂', type: '辅料' } } }).id);
  const heldRel = state.market.relations.find(r => r.supplierId === heldSupId)!;
  run({ type: 'market.relation.hold', payload: { id: heldRel.id, frozen: true, reason: '对账争议核查中' } });

  const factoryId = String(run({ type: 'market.supplier.save', payload: { input: { name: '样衣主工厂', type: '成衣加工' } } }).id);
  const devId = String(run({
    type: 'development.submit',
    payload: {
      values: {
        domain: 'garment',
        name: '双排扣风衣',
        customer: 'cust-1',
        style: 'TR-001',
        season: 'AW26',
        category: '风衣',
        kind: 'new',
        requestType: 'design',
        fabric: '防风斜纹',
        color: '卡其',
        target: '',
        sizeBase: 'M',
        goal: '辅料齐套',
        factories: [factoryId],
        due: '2026-11-20',
        collaborators: [],
        sampleQuantity: 1,
      },
      fileIds: [],
    },
  }).devId);

  const baseReq = (supplierId: string) => ({
    devId,
    supplierId,
    contact: '林工',
    requirements: '5号哑黑拉链，防刮处理',
    quantity: '50',
    unit: '条',
    dueDate: '2026-10-28',
    fileIds: ['req-file'],
  });

  const confirmTask = (taskId: string) => {
    const target = { devId, taskId };
    const snapshot = prepareTrimTaskNotice(state, target, ctx);
    run({ type: 'development.trimTask.notice', payload: target }, {
      ...ctx,
      trimTaskNotice: { snapshot, file: addFile(`pdf-${taskId}`, `${snapshot.noticeNo}.pdf`, 'application/pdf') },
    });
    run({
      type: 'development.trimTask.confirm',
      payload: { ...target, name: '哑黑金属拉链', specification: '5# 闭尾 55cm 哑黑', color: '哑黑', fileIds: ['ret-file'] },
    });
  };

  return {
    ctx,
    run,
    devId,
    activeSupId,
    futurePausedSupId,
    futureBlockedSupId,
    pausedNowSupId,
    blockedNowSupId,
    serviceSupId,
    heldSupId,
    heldRelId: heldRel.id,
    baseReq,
    confirmTask,
    state: () => state,
  };
}

describe('W37 Track 3: garment trim task supplier guards & catalog deadlock unlock', () => {
  it('aligns create and reassignment supplier validation with business-day status, service block, and relation hold', () => {
    const f = trimFixture();

    // 1. 预约未来日期暂停/停用且当前有效、未冻结的生产供应商：允许新建
    const futurePausedTaskId = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.futurePausedSupId) }).id);
    expect(futurePausedTaskId).toBeTruthy();
    const futureBlockedTaskId = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.futureBlockedSupId) }).id);
    expect(futureBlockedTaskId).toBeTruthy();

    // 2. 生效日到达后，同一未来暂停供应商被拦截且不污染状态
    const afterPause: MistContext = { ...f.ctx, now: '2026-10-25T04:00:00.000Z' };
    const beforeAfterPause = structuredClone(f.state());
    expect(() => f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.futurePausedSupId) }, afterPause)).toThrow('已暂停合作：月底搬迁');
    expect(f.state()).toEqual(beforeAfterPause);

    // 3. 当前已暂停、已停用、服务商、关系智库冻结往来：新建全部拦截且零状态改动
    const beforeReject = structuredClone(f.state());
    expect(() => f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.pausedNowSupId) })).toThrow('已暂停合作：色牢度整改');
    expect(() => f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.blockedNowSupId) })).toThrow('已停用：合规退出');
    expect(() => f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.serviceSupId) })).toThrow('服务商不能作为生产供应商');
    expect(() => f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.heldSupId) })).toThrow('往来已冻结：对账争议核查中');
    expect(f.state()).toEqual(beforeReject);

    // 4. 改派既有任务供应商：同样严格拦截服务商/冻结/已暂停/已停用，放行未来暂停有效供应商
    const taskId = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.activeSupId) }).id);
    const beforeReassign = structuredClone(f.state());
    expect(() => f.run({ type: 'development.trimTask.save', payload: { ...f.baseReq(f.serviceSupId), taskId } })).toThrow('服务商不能作为生产供应商');
    expect(() => f.run({ type: 'development.trimTask.save', payload: { ...f.baseReq(f.heldSupId), taskId } })).toThrow('往来已冻结：对账争议核查中');
    expect(() => f.run({ type: 'development.trimTask.save', payload: { ...f.baseReq(f.pausedNowSupId), taskId } })).toThrow('已暂停合作：色牢度整改');
    expect(() => f.run({ type: 'development.trimTask.save', payload: { ...f.baseReq(f.blockedNowSupId), taskId } })).toThrow('已停用：合规退出');
    expect(f.state()).toEqual(beforeReassign);

    f.run({ type: 'development.trimTask.save', payload: { ...f.baseReq(f.futurePausedSupId), taskId } });
    expect(f.state().devs.find(d => d.id === f.devId)!.trimTasks!.find(t => t.id === taskId)!.supplierId).toBe(f.futurePausedSupId);

    // 5. 保留原绑定生产供应商修改需求：即便原供应商随后被停用，编辑需求仍可保存
    f.run({ type: 'market.supplier.status', payload: { id: f.futurePausedSupId, status: 'blocked', reason: '临时整改', effectiveDate: '2026-10-14' } });
    f.run({
      type: 'development.trimTask.save',
      payload: { ...f.baseReq(f.futurePausedSupId), taskId, requirements: '改长为 60cm' },
    });
    expect(f.state().devs.find(d => d.id === f.devId)!.trimTasks!.find(t => t.id === taskId)!.requirements).toBe('改长为 60cm');

    // 6. 关系解冻后恢复放行，且 readKeys 覆盖对应供应商关系键
    const readKeys = trimTaskReadKeys(f.state(), { type: 'development.trimTask.save', payload: f.baseReq(f.heldSupId) });
    expect(readKeys).toContainEqual(['k:market', 'k:relations', 'i:' + f.heldRelId]);
    f.run({ type: 'market.relation.hold', payload: { id: f.heldRelId, frozen: false, reason: '核查通过' } });
    const unheldTaskId = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.heldSupId) }).id);
    expect(unheldTaskId).toBeTruthy();
  });

  it('unlocks cataloging confirmed trim tasks after supplier pause/block without opening any backdoor on market.product.save', () => {
    const f = trimFixture();

    // 场景 A：任务确认后供应商被暂停 -> 转档成功
    const taskPaused = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.activeSupId) }).id);
    f.confirmTask(taskPaused);
    f.run({ type: 'market.supplier.status', payload: { id: f.activeSupId, status: 'paused', reason: '工艺整改', effectiveDate: '2026-10-14' } });
    const catalogPaused = f.run({ type: 'development.trimTask.catalog', payload: { devId: f.devId, taskId: taskPaused, sku: 'TRM-PAUSED-01' } });
    const archivedPausedProduct = f.state().market.products.find(p => p.id === catalogPaused.productId)!;
    expect(archivedPausedProduct).toMatchObject({
      sku: 'TRM-PAUSED-01',
      category: 'trimming',
      supplierId: f.activeSupId,
      name: '哑黑金属拉链',
    });

    // 场景 B：任务确认后供应商被停用 -> 转档成功
    const taskBlocked = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.futurePausedSupId) }).id);
    f.confirmTask(taskBlocked);
    f.run({ type: 'market.supplier.status', payload: { id: f.futurePausedSupId, status: 'blocked', reason: '永久淘汰', effectiveDate: '2026-10-14' } });
    const catalogBlocked = f.run({ type: 'development.trimTask.catalog', payload: { devId: f.devId, taskId: taskBlocked, sku: 'TRM-BLOCKED-01' } });
    expect(f.state().market.products.find(p => p.id === catalogBlocked.productId)).toMatchObject({
      sku: 'TRM-BLOCKED-01',
      category: 'trimming',
      supplierId: f.futurePausedSupId,
    });

    // 安全红线 1：普通新建产品（即便 category=trimming 或伪造 payload 字段）严禁绕过已暂停/已停用供应商校验
    const beforeBypass = structuredClone(f.state());
    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        input: {
          sku: 'BYPASS-PAUSED',
          name: '尝试绕过暂停供应商',
          category: 'trimming',
          season: '',
          supplierId: f.activeSupId,
          supplierCode: '',
          composition: '',
          specification: '',
          color: '',
          unit: '条',
          cost: '0',
          currency: 'CNY',
          sourceDevId: '',
          sourceVersionId: '',
        },
        confirmedTrimTask: { devId: f.devId, taskId: taskPaused },
        allowInactiveSupplier: true,
      } as any,
    })).toThrow('已暂停合作：工艺整改');
    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        input: {
          sku: 'BYPASS-BLOCKED',
          name: '尝试绕过停用供应商',
          category: 'trimming',
          season: '',
          supplierId: f.futurePausedSupId,
          supplierCode: '',
          composition: '',
          specification: '',
          color: '',
          unit: '条',
          cost: '0',
          currency: 'CNY',
          sourceDevId: '',
          sourceVersionId: '',
        },
      },
    })).toThrow('已停用：永久淘汰');
    expect(f.state()).toEqual(beforeBypass);

    // 安全红线 2：服务端内部 options 仍严守“未转档 + 已确认 + 匹配原任务供应商 + trimming + 非服务商”
    const unconfirmedTaskId = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(f.futureBlockedSupId) }).id);
    f.run({ type: 'market.supplier.status', payload: { id: f.futureBlockedSupId, status: 'blocked', reason: '立即停用', effectiveDate: '2026-10-14' } });
    const directBase = {
      sku: 'INTERNAL-CHECK',
      name: '测试',
      category: 'trimming' as const,
      season: '',
      supplierId: f.futureBlockedSupId,
      supplierCode: '',
      composition: '',
      specification: '',
      color: '',
      unit: '条',
      cost: '0',
      currency: 'CNY',
      sourceDevId: '',
      sourceVersionId: '',
    };
    // 2a: 未确认任务不可放行
    expect(() => applyMarketCommand(f.state(), { type: 'market.product.save', payload: { input: directBase } }, f.ctx, {
      confirmedTrimTask: { devId: f.devId, taskId: unconfirmedTaskId },
    })).toThrow('已停用：立即停用');
    // 2b: 已转档任务不可复用放行
    expect(() => applyMarketCommand(f.state(), {
      type: 'market.product.save',
      payload: { input: { ...directBase, sku: 'REUSE-CATALOGED', supplierId: f.activeSupId } },
    }, f.ctx, { confirmedTrimTask: { devId: f.devId, taskId: taskPaused } })).toThrow('已暂停合作');
    // 2c: 确认任务但传入非本任务绑定供应商或非 trimming 类别不可放行
    const tempSupId = String(f.run({ type: 'market.supplier.save', payload: { input: { name: '临时辅料厂', type: '辅料' } } }).id);
    const taskMismatch = String(f.run({ type: 'development.trimTask.save', payload: f.baseReq(tempSupId) }).id);
    f.confirmTask(taskMismatch);
    f.run({ type: 'market.supplier.status', payload: { id: tempSupId, status: 'paused', reason: '停产', effectiveDate: '2026-10-14' } });
    expect(() => applyMarketCommand(f.state(), {
      type: 'market.product.save',
      payload: { input: { ...directBase, sku: 'WRONG-SUP', supplierId: f.blockedNowSupId } },
    }, f.ctx, { confirmedTrimTask: { devId: f.devId, taskId: taskMismatch } })).toThrow('已停用：合规退出');
    expect(() => applyMarketCommand(f.state(), {
      type: 'market.product.save',
      payload: { input: { ...directBase, sku: 'WRONG-CAT', category: 'garment', supplierId: tempSupId } },
    }, f.ctx, { confirmedTrimTask: { devId: f.devId, taskId: taskMismatch } })).toThrow('已暂停合作：停产');

    // 安全红线 3：编辑既有产品保留自身原历史已暂停/停用供应商放行，切换为其他已停用或服务商仍拦截
    f.run({
      type: 'market.product.save',
      payload: {
        id: archivedPausedProduct.id,
        input: {
          sku: archivedPausedProduct.sku,
          name: '哑黑金属拉链（修订说明）',
          category: 'trimming',
          season: '',
          supplierId: f.activeSupId,
          supplierCode: '',
          composition: '',
          specification: archivedPausedProduct.specification,
          color: archivedPausedProduct.color,
          unit: archivedPausedProduct.unit,
          cost: '1.50',
          currency: 'CNY',
          sourceDevId: '',
          sourceVersionId: '',
        },
      },
    });
    expect(f.state().market.products.find(p => p.id === archivedPausedProduct.id)?.cost).toBe('1.50');
    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        id: archivedPausedProduct.id,
        input: {
          sku: archivedPausedProduct.sku,
          name: archivedPausedProduct.name,
          category: 'trimming',
          season: '',
          supplierId: f.blockedNowSupId,
          supplierCode: '',
          composition: '',
          specification: archivedPausedProduct.specification,
          color: archivedPausedProduct.color,
          unit: archivedPausedProduct.unit,
          cost: '1.50',
          currency: 'CNY',
          sourceDevId: '',
          sourceVersionId: '',
        },
      },
    })).toThrow('已停用：合规退出');
    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        id: archivedPausedProduct.id,
        input: {
          sku: archivedPausedProduct.sku,
          name: archivedPausedProduct.name,
          category: 'trimming',
          season: '',
          supplierId: f.serviceSupId,
          supplierCode: '',
          composition: '',
          specification: archivedPausedProduct.specification,
          color: archivedPausedProduct.color,
          unit: archivedPausedProduct.unit,
          cost: '1.50',
          currency: 'CNY',
          sourceDevId: '',
          sourceVersionId: '',
        },
      },
    })).toThrow('服务商不能作为生产供应商');
  });
});

function bomFixture() {
  let serial = 0;
  const ctx: MistContext = {
    id: () => `w37-bom-${++serial}`,
    now: '2026-10-14T04:00:00.000Z',
    actorName: '成本专员',
    actorId: 'cost-user',
    can: () => true,
    authority: {
      supplier: {},
      orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
    },
  };
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand, actor = ctx) => {
    const applied = applyMistCommand(state, command, actor);
    state = applied.state;
    return applied.result;
  };
  state.customers.push({
    id: 'cust-bom',
    name: 'BOM测试客户',
    code: 'CB-1',
    country: 'CN',
    city: '上海',
    industry: 'Apparel',
    owner: '成本专员',
    ownerId: 'cost-user',
    grade: 'A',
    currency: 'USD',
    terms: 'T/T',
    incoterm: 'FOB',
    categories: '外套',
    creditLimit: 50000,
    since: '2026-01-01',
  });
  run({
    type: 'files.add',
    payload: {
      file: { id: 'po-file', name: 'po.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'f/po', createdAt: ctx.now },
    },
  });

  const makeOrder = (style: string) => {
    const orderId = String(run({
      type: 'order.create',
      payload: {
        type: 'garment',
        customerId: 'cust-bom',
        season: 'AW26',
        currency: 'USD',
        due: '2026-12-20',
        ownerId: 'cost-user',
        lines: [{ fulfillmentMode: 'cmt', cmtIncludedItems: [], name: '风衣', style, img: 'coat', qty: 100, unit: '件', price: 30 }],
      },
    }).orderId);
    const lineId = state.orderLines.find(l => l.orderId === orderId)!.id;
    return { orderId, lineId };
  };

  const approveOrder = (orderId: string) => {
    run({
      type: 'order.governance.saveDraft',
      payload: {
        orderId,
        input: {
          kind: 'external',
          poNumber: 'PO-' + orderId,
          confirmationFileIds: ['po-file'],
          internalPurpose: '',
          receiver: '',
          paymentMethod: 'TT',
          depositPercent: 30,
          preShipmentPercent: 70,
          paymentNote: 'T/T',
          incoterm: 'FOB',
          deliveryPlace: '上海',
        },
      },
    });
    run({ type: 'order.governance.submit', payload: { orderId } });
    run(
      { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准' } },
      { ...ctx, actorId: 'reviewer', actorName: '审批人' },
    );
  };

  const cancelOrder = (orderId: string) => {
    run({ type: 'order.governance.requestCancel', payload: { orderId, reason: '客户取消订单' } });
    const cancelId = state.orders.find(o => o.id === orderId)!.governance!.cancellation!.id;
    run(
      { type: 'order.governance.decide', payload: { id: cancelReviewEntity(orderId, cancelId), decision: 'approved', note: '确认取消' } },
      { ...ctx, actorId: 'reviewer', actorName: '审批人' },
    );
  };

  const activeOrder = makeOrder('ST-ACTIVE');
  approveOrder(activeOrder.orderId);

  const cancelledOrder = makeOrder('ST-CANCEL');
  approveOrder(cancelledOrder.orderId);

  const voidedOrder = makeOrder('ST-VOID');
  run({ type: 'order.governance.void', payload: { orderId: voidedOrder.orderId, reason: '录入错误作废' } });

  const activeProductId = String(run({
    type: 'market.product.save',
    payload: {
      input: {
        sku: 'BOM-ACT-01',
        name: '在用羊毛大衣',
        category: 'garment',
        season: 'AW26',
        supplierId: '',
        supplierCode: '',
        composition: '100% 羊毛',
        specification: 'M',
        color: '驼色',
        unit: '件',
        cost: '120',
        currency: 'CNY',
        sourceDevId: '',
        sourceVersionId: '',
      },
    },
  }).id);
  const archivedProductId = String(run({
    type: 'market.product.save',
    payload: {
      input: {
        sku: 'BOM-ARC-01',
        name: '已归档旧款大衣',
        category: 'garment',
        season: 'AW25',
        supplierId: '',
        supplierCode: '',
        composition: '100% 羊毛',
        specification: 'M',
        color: '灰色',
        unit: '件',
        cost: '110',
        currency: 'CNY',
        sourceDevId: '',
        sourceVersionId: '',
      },
    },
  }).id);

  const factoryId = String(run({ type: 'market.supplier.save', payload: { input: { name: '打样厂', type: '成衣加工' } } }).id);
  const devId = String(run({
    type: 'development.submit',
    payload: {
      values: {
        domain: 'garment',
        name: '新款大衣开发',
        customer: 'cust-bom',
        style: 'DEV-BOM-1',
        season: 'AW26',
        category: '大衣',
        kind: 'new',
        requestType: 'design',
        fabric: '毛呢',
        color: '黑色',
        target: '',
        sizeBase: 'M',
        goal: '参考核算',
        factories: [factoryId],
        due: '2026-11-20',
        collaborators: [],
        sampleQuantity: 1,
      },
      fileIds: [],
    },
  }).devId);
  const versionId = state.devs.find(d => d.id === devId)!.currentVersionId!;

  const bomLines = [{ description: '主面料', quantity: 2, unit: '米', wastagePercent: 5, unitCost: 30 }];

  return {
    ctx,
    run,
    activeOrder,
    cancelledOrder,
    voidedOrder,
    cancelOrder,
    activeProductId,
    archivedProductId,
    devId,
    versionId,
    bomLines,
    state: () => state,
  };
}

describe('W37 Track 3: BOM reference cost new-anchor guard & historical draft retention', () => {
  it('blocks new BOMs on cancelled/voided orders and archived products while preserving historical draft edits', () => {
    const f = bomFixture();

    // 在订单取消和产品归档之前，先建立 2 份历史草稿 BOM
    const draftOnOrderId = String(f.run({
      type: 'platform.bom.save',
      payload: {
        orderId: f.cancelledOrder.orderId,
        lineId: f.cancelledOrder.lineId,
        description: '取消前建立的历史订单 BOM',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 20,
        overhead: 5,
      },
    }).id);
    const draftOnProductId = String(f.run({
      type: 'platform.bom.save',
      payload: {
        productId: f.archivedProductId,
        description: '归档前建立的历史产品 BOM',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 18,
        overhead: 4,
      },
    }).id);

    // 取消订单 + 归档产品
    f.cancelOrder(f.cancelledOrder.orderId);
    f.run({ type: 'market.product.status', payload: { id: f.archivedProductId, status: 'archived' } });

    expect(isBomOrderTerminated(f.state().orders.find(o => o.id === f.activeOrder.orderId)!)).toBe(false);
    expect(isBomOrderTerminated(f.state().orders.find(o => o.id === f.cancelledOrder.orderId)!)).toBe(true);
    expect(isBomOrderTerminated(f.state().orders.find(o => o.id === f.voidedOrder.orderId)!)).toBe(true);

    // 1. 新建 BOM 严格拦截：已取消订单、已取消订单条目、已作废订单、已作废订单条目、已归档产品
    const beforeBlocked = structuredClone(f.state());
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: { orderId: f.cancelledOrder.orderId, description: '尝试绑定已取消订单', currency: 'CNY', lines: f.bomLines, labor: 10, overhead: 0 },
    })).toThrow('来源订单已取消，不能关联参考成本');
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: { orderId: f.cancelledOrder.orderId, lineId: f.cancelledOrder.lineId, description: '尝试绑定已取消订单行', currency: 'CNY', lines: f.bomLines, labor: 10, overhead: 0 },
    })).toThrow('来源订单已取消，不能关联参考成本');
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: { orderId: f.voidedOrder.orderId, description: '尝试绑定已作废订单', currency: 'CNY', lines: f.bomLines, labor: 10, overhead: 0 },
    })).toThrow('来源订单已作废，不能关联参考成本');
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: { orderId: f.voidedOrder.orderId, lineId: f.voidedOrder.lineId, description: '尝试绑定已作废订单行', currency: 'CNY', lines: f.bomLines, labor: 10, overhead: 0 },
    })).toThrow('来源订单已作废，不能关联参考成本');
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: { productId: f.archivedProductId, description: '尝试绑定已归档产品', currency: 'CNY', lines: f.bomLines, labor: 10, overhead: 0 },
    })).toThrow('来源产品档案已归档，不能关联参考成本');
    expect(f.state()).toEqual(beforeBlocked);

    // 2. 新建 BOM 绑定有效订单、在用产品、开发版本全部正常放行
    const okOrderBomId = String(f.run({
      type: 'platform.bom.save',
      payload: { orderId: f.activeOrder.orderId, lineId: f.activeOrder.lineId, description: '在用订单参考成本', currency: 'CNY', lines: f.bomLines, labor: 10, overhead: 2 },
    }).id);
    const okProdBomId = String(f.run({
      type: 'platform.bom.save',
      payload: { productId: f.activeProductId, description: '在用产品参考成本', currency: 'CNY', lines: f.bomLines, labor: 12, overhead: 3 },
    }).id);
    const okVerBomId = String(f.run({
      type: 'platform.bom.save',
      payload: { devId: f.devId, versionId: f.versionId, description: '开发版本参考成本', currency: 'CNY', lines: f.bomLines, labor: 15, overhead: 5 },
    }).id);
    expect(f.state().platform.boms.find(b => b.id === okOrderBomId)).toMatchObject({ orderId: f.activeOrder.orderId, lineId: f.activeOrder.lineId });
    expect(f.state().platform.boms.find(b => b.id === okProdBomId)).toMatchObject({ productId: f.activeProductId, orderId: '' });
    expect(f.state().platform.boms.find(b => b.id === okVerBomId)).toMatchObject({ devId: f.devId, versionId: f.versionId, orderId: '' });

    // 3. 编辑既有草稿保留原历史锚点（已取消订单 / 已归档产品）：放行，且不丢失历史绑定
    f.run({
      type: 'platform.bom.save',
      payload: {
        id: draftOnOrderId,
        orderId: f.cancelledOrder.orderId,
        lineId: f.cancelledOrder.lineId,
        description: '修订历史订单 BOM 说明',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 25,
        overhead: 5,
      },
    });
    expect(f.state().platform.boms.find(b => b.id === draftOnOrderId)).toMatchObject({
      orderId: f.cancelledOrder.orderId,
      lineId: f.cancelledOrder.lineId,
      labor: 25,
      description: '修订历史订单 BOM 说明',
    });
    f.run({
      type: 'platform.bom.save',
      payload: {
        id: draftOnProductId,
        productId: f.archivedProductId,
        description: '修订历史归档产品 BOM 说明',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 22,
        overhead: 4,
      },
    });
    expect(f.state().platform.boms.find(b => b.id === draftOnProductId)).toMatchObject({
      productId: f.archivedProductId,
      orderId: '',
      labor: 22,
    });

    // 4. 编辑既有草稿改绑到其他已取消/已作废订单或已归档产品：严格拦截
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: {
        id: okProdBomId,
        orderId: f.cancelledOrder.orderId,
        description: '尝试改绑已取消订单',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 12,
        overhead: 3,
      },
    })).toThrow('来源订单已取消，不能关联参考成本');
    expect(() => f.run({
      type: 'platform.bom.save',
      payload: {
        id: okOrderBomId,
        productId: f.archivedProductId,
        description: '尝试改绑已归档产品',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 10,
        overhead: 2,
      },
    })).toThrow('来源产品档案已归档，不能关联参考成本');

    // 5. 编辑既有草稿合法切换锚点类型时，清理旧锚点字段不残留串台
    f.run({
      type: 'platform.bom.save',
      payload: {
        id: okProdBomId,
        orderId: f.activeOrder.orderId,
        description: '改挂在用订单',
        currency: 'CNY',
        lines: f.bomLines,
        labor: 12,
        overhead: 3,
      },
    });
    const switched = f.state().platform.boms.find(b => b.id === okProdBomId)!;
    expect(switched.orderId).toBe(f.activeOrder.orderId);
    expect(switched.productId).toBeUndefined();
    expect(switched.versionId).toBeUndefined();
  });
});
