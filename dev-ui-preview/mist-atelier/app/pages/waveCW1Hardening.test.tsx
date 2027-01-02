import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import { replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { marginFloorDraftProblem } from './modules/QuoteMarginFloorPanel';
import { pricingParamsDraftProblem } from './modules/PricingParamsPanel';
import { nudgeSpec } from './modules/TeamBoard';
import { hiddenSideContactData, messageTouchesHiddenSide } from './ConfirmationEmailPicker';

const readAppFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

describe('Wave CW1 Frontend Hardening (CW1-01..CW1-10)', () => {
  it('CW1-01: ProductsPage passes masked JSX detailDescription to ModuleWorkbench', () => {
    const src = readAppFile('pages/modules/ProductsPage.tsx');
    expect(src).toContain('detailDescription={r => <span>{maskProductText(r.name)}</span>}');
  });

  it('CW1-02: MailReviewPanel wires riskPrivacy across analysis/review/submissions/prompts and extends maskedReadOnly to counterparty gates', () => {
    const src = readAppFile('pages/modules/MailReviewPanel.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('replaceHiddenCounterpartyNames');
    expect(src).toContain('analysisHasHidden');
    expect(src).toContain('!canReadCustomers || !canReadSuppliers');
    expect(src).toContain('maskMailText(analysis.summary)');
    expect(src).toContain('maskMailText(f.value)');
    expect(src).toContain('maskMailText(f.quote)');
    expect(src).toContain('maskMailText(review!.note)');
    expect(src).toContain('maskMailText(s.resolution.note)');
    expect(src).toContain('maskMailText(a.name)');
  });

  it('CW1-03: DevDetailPage wraps all 11 raw renders with maskDevText, validates edit.due calendar day, and protects hidden dev.goal', () => {
    const src = readAppFile('pages/DevDetailPage.tsx');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('devGoalHasHidden');
    expect(src).toContain('devGoalHasHiddenRef');
    expect(src).toContain('if(trimmedDue&&!isCalendarDay(trimmedDue))throw Error');
    expect(src).toContain('maskDevText(dev.name)');
    expect(src).toContain('maskDevText(dev.style)');
    expect(src).toContain('maskDevText(sourceProduct.name)');
    expect(src).toContain('maskDevText(mediaFile.name)');
    expect(src).toContain('maskDevText(version?.fabric||dev.fabric)');
    expect(src).toContain('maskDevText(version.minor.change)');
    expect(src).toContain('maskDevText(version?.note)');
    expect(src).toContain('maskDevText(dev.goal)');
    expect(src).toContain('label={maskDevText(file!.name)}');
    expect(src).toContain('maskDevText(links.product.name)');
    expect(src).toContain('maskDevText(sample.name)');
  });

  it('CW1-04: OrderCreatePage & OrderDetailPage pass canReadSuppliers, mask orderChangeRows, and LinkedEmailsBlock blocks hidden-side contact emails', () => {
    const createSrc = readAppFile('pages/OrderCreatePage.tsx');
    expect(createSrc).toContain('confirmationEmailLabel(state,id,{canReadEmails,canReadCustomers,canReadSuppliers})');

    const detailSrc = readAppFile('pages/OrderDetailPage.tsx');
    expect(detailSrc).toContain('orderChangeRows(governance,state?.files||[],state,!canViewProfit,{canReadEmails,canReadCustomers,canReadSuppliers},maskOrderText)');
    expect(detailSrc).toContain('maskText(before.contract.deliveryPlace)');
    expect(detailSrc).toContain('maskText(found)');

    const linkedSrc = readAppFile('pages/modules/LinkedEmailsBlock.tsx');
    expect(linkedSrc).toContain('hiddenSideContactData');
    expect(linkedSrc).toContain('messageTouchesHiddenSide');
    expect(linkedSrc).toContain('!touchesHidden');

    const state = createMistState({ id: () => 'cw1-id', now: '2027-01-02T00:00:00Z', actorName: 'Tester' }, 'empty');
    state.market.suppliers = [{
      id: 's1',
      code: 'S1',
      name: 'Secret Factory Co',
      type: '面料厂',
      status: 'active',
      contacts: [{ id: 'sc1', name: 'Mill Boss', email: 'boss@secretfactory.test', primary: true }],
    } as any];
    const hidden = hiddenSideContactData(state, true, false);
    const hiddenMsg = {
      id: 'em-1',
      accountId: 'acc-1',
      folder: 'inbox',
      subject: 'Sample update',
      from: { name: 'Mill Boss', address: 'boss@secretfactory.test' },
      to: [],
      cc: [],
      links: [],
      at: '2027-01-02T01:00:00Z',
    } as any;
    expect(messageTouchesHiddenSide(state, hiddenMsg, true, false, hidden)).toBe(true);
  });

  it('CW1-05: DevNotices disables preview/download/ZIP/print under !canReadSuppliers with ref guard and masks blocker', () => {
    const src = readAppFile('pages/DevNotices.tsx');
    expect(src).toContain('canReadSuppliersRef');
    expect(src).toContain('if(busy||lock.current||!canReadSuppliersRef.current)return;');
    expect(src).toContain('disabled={busy || !canReadSuppliers}');
    expect(src).toContain('maskNoticeText(rawBlocker)');
  });

  it('CW1-06: agentProposalDisplay initializes global hidden counterparty literals, keeps descending length order, suppresses cross-side subtitles & redacts fallback titles', () => {
    // Verify overlapping short + long hidden counterparty names cannot suffer prefix shadowing
    expect(replaceHiddenCounterpartyNames('Nordic Retail Group', ['Nordic', 'Nordic Retail Group'], '已隐藏')).toBe('已隐藏');
    expect(stripHiddenCounterpartyNames('Nordic Retail Group OEM', ['Nordic', 'Nordic Retail Group'])).not.toContain('Retail');

    const state = createMistState({ id: () => 'cw1-prop', now: '2027-01-02T00:00:00Z', actorName: 'Tester' }, 'empty');
    state.customers = [
      { id: 'c0', code: 'C0', name: 'Nordic' } as any,
      { id: 'c1', code: 'C1', name: 'Nordic Retail Group' } as any,
    ];
    state.market.suppliers = [{
      id: 's1',
      code: 'S1',
      name: 'Shaoxing Secret Mill',
      type: '面料厂',
      address: 'Shaoxing Industrial Zone 88',
      status: 'active',
      contacts: [],
    } as any];

    const shipDisplay = formatProposalDisplay(
      {
        id: 'p1',
        command: {
          type: 'fulfillment.shippingPlans.save',
          payload: {
            consignee: 'Nordic Retail Group',
            portOfDischarge: 'Shaoxing Secret Mill Port',
            mode: 'sea',
            targetDate: '2027-03-01',
            lines: [{ orderId: 'o1', lineId: 'l1', quantity: 100 }],
          },
        },
        summary: ['保存出运计划', '目的地 Shaoxing Secret Mill'],
      } as any,
      state,
      { canReadCustomers: false, canReadSuppliers: false },
    );
    expect(shipDisplay.title).not.toContain('Nordic');
    expect(shipDisplay.title).not.toContain('Retail');
    expect(shipDisplay.title).not.toContain('Shaoxing Secret Mill');
    expect(shipDisplay.subtitleLines).toEqual([]);

    const shipSupMasked = formatProposalDisplay(
      {
        id: 'p1b',
        command: { type: 'fulfillment.shipments.update' as any, payload: {} },
        summary: ['更新出运', '货代 Shaoxing Secret Mill'],
      } as any,
      state,
      { canReadCustomers: true, canReadSuppliers: false },
    );
    expect(shipSupMasked.subtitleLines).toEqual([]);

    const procCustMasked = formatProposalDisplay(
      {
        id: 'p1c',
        command: { type: 'fulfillment.procurement.update' as any, payload: {} },
        summary: ['更新采购', '客户 Nordic Retail Group'],
      } as any,
      state,
      { canReadCustomers: false, canReadSuppliers: true, canReadProcurementPrice: true },
    );
    expect(procCustMasked.subtitleLines).toEqual([]);

    const fallbackDisplay = formatProposalDisplay(
      {
        id: 'p2',
        command: { type: 'custom.unknown.action' as any, payload: {} },
        summary: ['核对 Nordic Retail Group 与 Shaoxing Secret Mill 的合同'],
      } as any,
      state,
      { canReadCustomers: false, canReadSuppliers: false },
    );
    expect(fallbackDisplay.title).not.toContain('Nordic');
    expect(fallbackDisplay.title).not.toContain('Retail');
    expect(fallbackDisplay.title).not.toContain('Shaoxing Secret Mill');
  });

  it('CW1 Part A Polish: LinkedEmailsBlock Hooks order, OrderDetailPage 10 change fields, FileName tooltip/PreviewButton auto-close & SuppliersPage Search Oracle', () => {
    const linkedSrc = readAppFile('pages/modules/LinkedEmailsBlock.tsx');
    expect(linkedSrc.indexOf('const hiddenNames = React.useMemo')).toBeLessThan(linkedSrc.indexOf('if (!canReadEmails) return null;'));
    expect(linkedSrc).toContain('extractEmailTokens');
    expect(linkedSrc).toContain("const safeSubject = defaultSubject && maskText(defaultSubject) !== defaultSubject ? '' : defaultSubject;");

    const orderSrc = readAppFile('pages/OrderDetailPage.tsx');
    expect(orderSrc).toContain("add(id+'-name',`${label} · ${uiText('品名')}`,maskText(oldLine.name),maskText(newLine.name),oldLine.name!==newLine.name);");
    expect(orderSrc).toContain("add('po',uiText('PO / 合同号'),maskText(before.contract.poNumber),maskText(after.contract.poNumber),before.contract.poNumber!==after.contract.poNumber);");
    expect(orderSrc).toContain("add('season',uiText('季节'),maskText(before.season),maskText(after.orderPatch.season),before.season!==after.orderPatch.season);");

    const filesSrc = readAppFile('runtime/files.tsx');
    expect(filesSrc).toContain('title={ui`预览 ${displayName}`}');
    expect(filesSrc).toContain('if (disabled || !file) preview.close();');

    const supSrc = readAppFile('pages/modules/SuppliersPage.tsx');
    expect(supSrc).toContain('stripSupplierSearch(s.capabilities),stripSupplierSearch(s.address)');
    expect(supSrc).toContain('messageTouchesHiddenSide(state, m, canReadCustomers, true, hiddenSide)');

    const crwSrc = readAppFile('pages/modules/ClaimReplacementWork.tsx');
    expect(crwSrc).toContain('maskSupplierLocation(rawDeliveryPlace,state,canReadSuppliers)!==rawDeliveryPlace');
  });

  it('CW1-07: SuppliersPage validates certificate validUntil calendar day and masks customer names in CSV & detail', () => {
    const src = readAppFile('pages/modules/SuppliersPage.tsx');
    expect(src).toContain("if (!isCalendarDay(validUntil)) throw new Error('认证有效期日期无效')");
    expect(src).toContain('maskSupplierCustomerText');
    expect(src).toContain('maskCustomerText(p.description)');
    expect(src).toContain('maskCustomerText(p.name)');
  });

  it('CW1-08: GarmentTrimTasks & GarmentMaterials enforce riskPrivacy, positive finite numbers, valid calendar day, live refs, and optionsOf', () => {
    const trimSrc = readAppFile('pages/GarmentTrimTasks.tsx');
    expect(trimSrc).toContain('isCalendarDay');
    expect(trimSrc).toContain('collectHiddenCounterpartyNames');
    expect(trimSrc).toContain('liveCanWriteRef');
    expect(trimSrc).toContain('trimHasHidden');
    expect(trimSrc).toContain('maskTrimText(task.requirements)');

    const matSrc = readAppFile('pages/GarmentMaterials.tsx');
    expect(matSrc).toContain('collectHiddenCounterpartyNames');
    expect(matSrc).toContain('showOfferTerms');
    expect(matSrc).toContain('optionsOf:buildProductOptions');
    expect(matSrc).toContain('optionsOf:buildTrimTaskOptions');
    expect(matSrc).toContain('perPieceNum>1e6');
  });

  it('CW1-09: ClaimReplacementWork validates calendar day & incoterm, guards hidden deliveryPlace prefill, and adds optionsOf + live state check', () => {
    const src = readAppFile('pages/modules/ClaimReplacementWork.tsx');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('deliveryPlaceHidden');
    expect(src).toContain('optionsOf:()=>{');
    expect(src).toContain('if(liveRow.replacementOrderId||liveState.orders.some');
    expect(src).toContain('maskText(row.goodsSource?.name)');
  });

  it('CW1-10: QcDispositionPanel, DevStageChain, QuoteMarginFloorPanel, PricingParamsPanel, RisksPage & TeamBoard enforce calendar-day, bounded numeric, live guards & unsaved guard', async () => {
    expect(marginFloorDraftProblem({ minMarginPercent: '15', effectiveFrom: '2027-02-30', reason: 'test' }, '2027-01-02')).toBe('请选择生效日');
    expect(pricingParamsDraftProblem({ profitMargin: '12', commissionRate: '2', effectiveFrom: '2027-02-30', reason: 'test' }, '2027-01-02')).toBe('请选择生效日');

    const spec = nudgeSpec({ id: 'u1', name: 'Alice' } as any, { target: { view: 'orders/detail', id: 'o1' }, label: 'SO-1', title: '跟进交期' }, '2027-01-02', async () => ({}));
    await expect(spec.submit({ title: '跟进交期', due: '2027-02-30', note: '' })).rejects.toThrow('完成期限日期无效');

    const qcSrc = readAppFile('pages/modules/QcDispositionPanel.tsx');
    expect(qcSrc).toContain('openRef');
    expect(qcSrc).toContain('canBranchActionRef');
    expect(qcSrc).toContain('isCalendarDay(form.due.trim())');
    expect(qcSrc).toContain('/^\\d+(?:\\.\\d{1,2})?$/');

    const stageSrc = readAppFile('pages/DevStageChain.tsx');
    expect(stageSrc).toContain('canWriteRef');
    expect(stageSrc).toContain('isCalendarDay(trimmedDate)');
    expect(stageSrc).toContain('maskStageText(row.note)');
    expect(stageSrc).toContain('onClick={() => unsaved.guard(closeFormImmediate)}');

    const riskSrc = readAppFile('pages/modules/RisksPage.tsx');
    expect(riskSrc).toContain("if (planDue && !isCalendarDay(planDue)) throw new Error('计划完成日无效')");
  });
});
