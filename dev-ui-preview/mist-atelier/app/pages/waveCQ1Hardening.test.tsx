import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { PositionSummary } from './modules/fulfillmentKit';
import {
  repairRecordSpec,
  repairDispatchSpec,
  repairReturnSpec,
  repairHandbackSpec,
} from './modules/ClaimRepairWork';
import { maskSupplierLocation } from '../runtime/riskPrivacy';
import { today } from './modules/fulfillmentKit';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `cq1-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cq1' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-ok', code: 'C-OK', name: 'Nordic Buyer AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cq1' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', country: '中国', address: '盛泽织造工业区88号', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-svc', code: 'S-SVC', name: '华东三方物流', type: '服务商', country: '中国', address: '苏州工业园物流路1号', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停印染厂', type: '印染厂', country: '中国', address: '桐乡印染园6号', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改暂停', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c-ok', name: 'Nordic Buyer AB', category: 'Customer', customerId: 'c-ok', supplierId: '', status: 'active', aliases: [] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: [] } as any,
    { id: 'rel-s-svc', name: '华东三方物流', category: 'Supplier', customerId: '', supplierId: 's-svc', status: 'active', aliases: [] } as any,
  ];
  s.fulfillment.warehouses = [
    { id: 'wh-own', code: 'WH-01', name: '本公司杭州总仓', custodian: 'company', active: true, address: '杭州萧山' } as any,
    { id: 'wh-3pl', code: 'WH-02', name: '华东三方仓', custodian: 'third_party', active: true, address: '苏州工业园' } as any,
    { id: 'wh-sup', code: 'WH-03', name: '盛泽托管原料仓', custodian: 'supplier', supplierId: 's-ok', active: true, address: '盛泽织造工业区88号' } as any,
    { id: 'wh-svc', code: 'WH-04', name: '华东物流外修点', custodian: 'supplier', supplierId: 's-svc', active: true, address: '苏州工业园物流路1号' } as any,
  ];
  return s;
}

const pagePath = (rel: string) => resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages', rel);

describe('Wave CQ1 Frontend Hardening (CQ1-01..CQ1-10)', () => {
  it('CQ1-01: PositionSummary supports formatLocation masking while InventoryPage masks hosted locations, searchText, moveSpec, exportRows & otherReceipt derive', () => {
    const s = makeState();
    const multiPosStock: any = {
      id: 'stk-1',
      unit: '米',
      available: 150,
      location: '多个位置',
      positions: [
        { location: '盛泽托管原料仓 A区', available: 100 },
        { location: '本公司杭州总仓 1架', available: 50 },
      ],
    };
    const html = renderToStaticMarkup(
      <PositionSummary
        row={multiPosStock}
        formatLocation={loc => maskSupplierLocation(loc, s, false)}
      />,
    );
    expect(html).not.toContain('盛泽托管原料仓');
    expect(html).toContain('已隐藏');
    expect(html).toContain('本公司杭州总仓 1架');

    const invSrc = readFileSync(pagePath('modules/InventoryPage.tsx'), 'utf8');
    expect(invSrc).toContain('collectHiddenCounterpartyNames, maskSupplierLocation, replaceHiddenCounterpartyNames');
    expect(invSrc).toContain('searchableLoc(stock.location)');
    expect(invSrc).toContain('safeInitialWarehouseLocation');
    expect(invSrc).toContain('warehouseIdOfStockPosition(f.warehouses || [], stock, loc)');
    expect(invSrc).toContain('()=>liveSource.current.state ?? undefined');
  });

  it('CQ1-02: SamplesPage, ProductionPage & DevReferenceSamples mask confidential locations in search, presets, QC prefill & display, and pre-validate movement/reference dates and quantities', () => {
    const s = makeState();
    expect(maskSupplierLocation('盛泽托管原料仓 样衣室', s, false)).toBe('已隐藏');
    expect(maskSupplierLocation('盛泽织造工业区88号', s, false)).toBe('已隐藏');
    expect(maskSupplierLocation('样品间 A架', s, false)).toBe('样品间 A架');
    expect(maskSupplierLocation('A1-03', s, false)).toBe('A1-03');
    expect(maskSupplierLocation('华东三方仓 2楼', s, false)).toBe('华东三方仓 2楼');

    const samplesSrc = readFileSync(pagePath('modules/SamplesPage.tsx'), 'utf8');
    expect(samplesSrc).not.toContain("isFactorySite: Boolean(rawFactory === '已隐藏')");
    expect(samplesSrc).toContain('searchableSampleLoc(sample.location, sample)');
    expect(samplesSrc).toContain('initialQcLocation');
    expect(samplesSrc).toContain('按件计量的样品数量须为正整数');
    expect(samplesSrc).toContain('预计归还日不能早于今天');
    expect(samplesSrc).toContain('<PositionSummary row={sample} formatLocation={loc => formatSamplePositionLabel(maskDetailLocation(loc, sample))} />');

    const prodSrc = readFileSync(pagePath('ProductionPage.tsx'), 'utf8');
    expect(prodSrc).toContain('maskSupplierLocation(l,state,canReadSuppliersForLoc)');

    const refSrc = readFileSync(pagePath('DevReferenceSamples.tsx'), 'utf8');
    expect(refSrc).toContain('maskRefLoc(p.location)');
    expect(refSrc).toContain('实际寄送日不能晚于今天');
    expect(refSrc).toContain('预计归还日不能早于实际寄送日');
  });

  it('CQ1-03: ProcurementPage delegates location masking, enforces productionSupplierUnavailableReason on retained draft supplier, validates receive/return dates & decimals, and adds live transfer optionsOf', () => {
    const procSrc = readFileSync(pagePath('modules/ProcurementPage.tsx'), 'utf8');
    expect(procSrc).toContain("maskSupplierLocation(raw, state, canReadSuppliers, { factory: extraFactory })");
    expect(procSrc).toContain("maskSupplierLocation(raw, state, canReadSuppliers, { factory: p.supplier })");
    // Draft retaining p.supplierId still checks productionSupplierUnavailableReason before the hold/archive exemption block
    expect(procSrc).toMatch(/const unavail = productionSupplierUnavailableReason\(supplier, today\(\)\);\s*if \(unavail\) throw new Error\(unavail\);\s*if \(!p \|\| supplier\.id !== p\.supplierId\)/);
    expect(procSrc).toContain('实际交付日不能晚于今天');
    expect(procSrc).toContain('退回数量不能超过当前可退拒收数量');
    expect(procSrc).toContain('退回日期不能晚于今天');
    expect(procSrc).toContain('退回日期不能早于收货日期');
    expect(procSrc).toContain('optionsOf: buildTransferSupplierOptions');
    expect(procSrc).toContain('purchaseLineAmountMinor(current.quantity, parsedPrice)');
  });

  it('CQ1-04: ClaimRepairWork masks external place without leaking location, reads live state, blocks service/paused suppliers & invalid dates while exempting external dispatch completion; ClaimCoordination masks prose and uses live refs', async () => {
    const s = makeState();
    const curDay = today();
    const goods: any = {
      id: 'cg-1',
      claimId: 'clm-1',
      dispositionId: 'disp-1',
      source: { customerId: 'c-ok', productionId: 'p-1' },
      repairs: [],
      repairDispatches: [],
    };
    const record: any = {
      id: 'rec-1',
      goodsId: 'cg-1',
      batchNumber: 'B-001',
      quantity: 10,
      unit: '件',
      warehouseId: 'wh-own',
      location: 'A-1',
      receivedAt: '2026-06-10T02:00:00Z',
    };
    const runSpy = vi.fn(async () => ({ revision: 2 }));

    // 1) repairDispatchSpec filters out service supplier warehouse & uses live state when supplier gets paused
    let liveState = structuredClone(s);
    const dispatchSpec = repairDispatchSpec(s, goods, record, runSpy, 1, true, () => true, () => liveState);
    const whField = dispatchSpec.fields.find(f => f.key === 'warehouseId')!;
    const initialOpts = whField.optionsOf ? whField.optionsOf({}) : (whField.options ?? []);
    expect(initialOpts.some(o => o.value === 'wh-sup')).toBe(true);
    expect(initialOpts.some(o => o.value === 'wh-svc')).toBe(false);

    // Pause s-ok in live state while modal is open -> live optionsOf & submit must reject
    liveState.market.suppliers[0].status = 'paused';
    const nextOpts = whField.optionsOf!({});
    expect(nextOpts.some(o => o.value === 'wh-sup')).toBe(false);
    expect(() =>
      dispatchSpec.submit({
        warehouseId: 'wh-sup', location: '车间2', date: curDay, recipient: '王厂', reference: 'REF-1', basis: '返修', fileId: '',
      }),
    ).toThrow(/不可用|暂停|停用|归档|冻结/);

    // Future dispatch date rejected even for active supplier
    liveState = structuredClone(s);
    expect(() =>
      dispatchSpec.submit({
        warehouseId: 'wh-sup', location: '车间2', date: '2099-01-01', recipient: '王厂', reference: 'REF-1', basis: '返修', fileId: '',
      }),
    ).toThrow(/不能晚于今天/);

    // 2) repairRecordSpec with external dispatch masks entire place under !canReadSuppliers AND preserves external paused supplier exemption
    const extTrip: any = {
      id: 'trip-1',
      receivedEventId: 'rec-1',
      supplierId: 's-paused',
      supplierName: '暂停印染厂',
      warehouseId: 'wh-sup',
      warehouseName: '盛泽托管原料仓',
      location: '秘密分厂三号车间',
      date: '2026-06-11',
      returned: { date: '2026-06-14', warehouseId: 'wh-own', warehouseName: '本公司杭州总仓', location: 'A-1' },
    };
    const extGoods = { ...goods, repairDispatches: [extTrip] };
    const extRecordSpec = repairRecordSpec(s, extGoods, record, runSpy, 1, false, () => false, () => liveState);
    expect(extRecordSpec.initialValues.place).toBe('已隐藏');
    expect(String(extRecordSpec.initialValues.place)).not.toContain('秘密分厂三号车间');
    // Date earlier than dispatch date rejected
    expect(() =>
      extRecordSpec.submit({
        supplierId: 's-paused', technician: '李工', completedAt: '2026-06-10', basis: '修补', fileId: '',
      }),
    ).toThrow(/不能早于送修日期/);
    // Date later than return date rejected
    expect(() =>
      extRecordSpec.submit({
        supplierId: 's-paused', technician: '李工', completedAt: '2026-06-15', basis: '修补', fileId: '',
      }),
    ).toThrow(/不能晚于返库日期/);
    // Valid date succeeds even though s-paused is paused (external dispatch exemption!)
    await extRecordSpec.submit({
      supplierId: 's-paused', technician: '李工', completedAt: '2026-06-12', basis: '修补', fileId: '',
    });
    expect(runSpy).toHaveBeenCalledTimes(1);

    // 3) repairReturnSpec & repairHandbackSpec enforce chronological dates
    const retSpec = repairReturnSpec(s, extGoods, record, extTrip, runSpy, 1, false);
    expect(() => retSpec.submit({ date: '2026-06-10', recipient: '仓管', reference: 'R1', basis: '返库', fileId: '' })).toThrow(/不能早于送修日期/);
    const hbJob: any = { id: 'job-1', batchNumber: 'B-001', quantity: 10, unit: '件', completedAt: '2026-06-12', qc: { checkedAt: '2026-06-13', result: 'pass' } };
    const hbSpec = repairHandbackSpec(s, extGoods, hbJob, runSpy, 1, false);
    expect(hbSpec.initialValues.customer).toBe('已隐藏');
    expect(() => hbSpec.submit({ date: '2026-06-12', recipient: '客方', reference: 'H1', basis: '交还', fileId: '' })).toThrow(/不能早于复检日期/);

    // 4) ClaimCoordination masks prose & uses live canRef / actorIdRef / settle date check
    const coordSrc = readFileSync(pagePath('modules/ClaimCoordination.tsx'), 'utf8');
    expect(coordSrc).toContain('canReduceRecoveryLive');
    expect(coordSrc).toContain('落实日期不能晚于今天');
    expect(coordSrc).toContain('maskText(check.factoryResponse)');
    expect(coordSrc).toContain('maskText(notice.note || notice.internalNote)');
    expect(coordSrc).toContain('maskText(r.settledRef || r.waiveReason || r.agreedNote || r.basis)');
  });

  it('CQ1-05..CQ1-10: RebatePanel, CustomsPage, FinanceBankAccounts, SuppliersPage, ShipmentsPage, ShipmentDepartureDialog, OrderActualCostPanel, InvoicePage & FinancePage hardening invariants', () => {
    // CQ1-05
    const rebateSrc = readFileSync(pagePath('modules/RebatePanel.tsx'), 'utf8');
    expect(rebateSrc).toContain('请至少勾选一张增值税专票');
    expect(rebateSrc).toContain('申报日不能早于出口日期');
    expect(rebateSrc).toContain('退税核准须由非原申报人办理');
    expect(rebateSrc).toContain('核准退税额与应退额不同时须填写差异原因');
    expect(rebateSrc).toContain('仅税务已核准的退税申报才能少收结清');

    const customsSrc = readFileSync(pagePath('modules/CustomsPage.tsx'), 'utf8');
    expect(customsSrc).toContain('实际申报日不能晚于今天');
    expect(customsSrc).toContain('实际放行日不能晚于今天');
    expect(customsSrc).toContain('实际放行日不能早于实际申报日');

    // CQ1-06
    const bankSrc = readFileSync(pagePath('FinanceBankAccounts.tsx'), 'utf8');
    expect(bankSrc).toContain('请填写有效的期初日期。');
    expect(bankSrc).toContain('期初日期不能晚于今天。');
    expect(bankSrc).toContain('mistFxLocalMinor(sellMinor, lockRec.rate)');
    expect(bankSrc).toContain('结汇日期不能为空且不能晚于今天。');
    expect(bankSrc).toContain('卖出原币金额不能超过所选锁汇合同的剩余可交割额度。');
    expect(bankSrc).toContain('实际入账金额与锁定汇率折算金额存在差异，请在备注中写明原因。');
    expect(bankSrc).toContain('销户日期不能早于账户期初日期');
    expect(bankSrc).toContain('结账月份须早于当前月份');

    // CQ1-07
    const supSrc = readFileSync(pagePath('modules/SuppliersPage.tsx'), 'utf8');
    expect(supSrc).toContain('月产能须为 0–1,000,000,000 的整数');
    expect(supSrc).toContain('通常交付周期须为 0–365 天的整数');
    expect(supSrc).toContain('生效日不能早于今天');
    expect(supSrc).toContain('联系人邮箱格式无效');
    expect(supSrc).toContain('disabled={locked || Boolean(archived)} title={archived ? uiText(archived) : undefined} onClick={() => onContact()}');
    expect(supSrc).toContain('disabled={locked || Boolean(archived)} title={archived ? uiText(archived) : undefined} onClick={() => onContact(c)}');

    // CQ1-08
    const shipSrc = readFileSync(pagePath('modules/ShipmentsPage.tsx'), 'utf8');
    expect(shipSrc).toContain('optionsOf: buildForwarderOptions');
    expect(shipSrc).toContain('sessionRef.current');
    expect(shipSrc).toContain('预计到达日（ETA）不能早于预计出发日（ETD）');
    expect(shipSrc).toContain('更换已登记的订舱号时须写明原因');
    expect(shipSrc).toContain('assertShipmentInstant');

    const depSrc = readFileSync(pagePath('modules/ShipmentDepartureDialog.tsx'), 'utf8');
    expect(depSrc).toContain('实际离港时间不能晚于当前时间');
    expect(depSrc).toContain('实际离港时间不能早于单证对客发送时间');

    // CQ1-09
    const costSrc = readFileSync(pagePath('modules/OrderActualCostPanel.tsx'), 'utf8');
    expect(costSrc).toContain('费用日期须为有效日期且不能晚于今天');
    expect(costSrc).toContain('!isOrderTerminated(o)');
    expect(costSrc).toContain('maskCostText(e.ref)');
    expect(costSrc).toContain('canWriteRef.current || !canReadSuppliersRef.current');

    // CQ1-10
    const invSrc = readFileSync(pagePath('modules/InvoicePage.tsx'), 'utf8');
    expect(invSrc).toContain('parseBoundedMoneyMinor');
    expect(invSrc).toContain("if (!permAllowedRef.current('collect')) throw new Error('当前账号没有催收登记权限');");
    expect(invSrc).toContain('实际跟进时间不能晚于当前时间');
    expect(invSrc).toContain('客户承诺付款日与承诺金额须同时填写或同时留空');

    const finSrc = readFileSync(pagePath('FinancePage.tsx'), 'utf8');
    expect(finSrc).toContain('maskReceiptRef');
    expect(finSrc).toContain('maskPaymentRef');
    expect(finSrc).toContain('<Mono>{maskReceiptRef(item)}</Mono>');
    expect(finSrc).toContain('render: item => maskPaymentRef(item)');
  });
});
