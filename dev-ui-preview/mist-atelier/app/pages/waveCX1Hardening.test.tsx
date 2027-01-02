import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { collectHiddenTextTokens, maskHiddenText, maskSupplierLocationsInText, stripHiddenTextForSearch } from '../runtime/riskPrivacy';
import { visibleEntityEvents, visibleWorkspaceEvents } from '../runtime/eventVisibility';
import { recordIndex } from '../runtime/xiaozhuRecords';
import { validateFabricCandidateRows } from './FabricCandidates';
import { mailProposalDetails, proposalFieldChanges } from './AgentProposalDialog';
import { commercialSampleProposalDetails } from './commercialSampleProposalDetails';
import { developmentTaskProposalDetails } from './developmentTaskProposalDetails';

const readAppFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

function makeFixtureState() {
  const state = createMistState({ id: () => 'cx1-id', now: '2027-01-02T00:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers = [
    {
      id: 'cust-secret',
      code: 'C-SEC',
      name: '隐秘买手集团',
      country: 'UK',
      city: 'London',
      industry: '成衣',
      ownerId: 'u1',
      owner: '顾言',
      grade: 'A',
      currency: 'USD',
      terms: 'T/T 30',
      incoterm: 'FOB 上海',
      categories: '成衣',
      creditLimit: 50000,
      since: '2025-01-01',
    } as any,
  ];
  state.contacts = [
    {
      id: 'ct-cust',
      customerId: 'cust-secret',
      name: '隐秘买手联系人',
      role: 'Buyer',
      email: 'buyer@secret-buyer.example',
      phone: '13800000001',
      tone: 'accent',
    } as any,
  ];
  state.market.suppliers = [
    {
      id: 'sup-secret',
      code: 'S-SEC',
      name: '隐秘印染厂',
      address: '绍兴市柯桥区秘密工业园88号',
      contacts: [{ id: 'ct-sup', name: '隐秘厂长', role: '厂长', email: 'mill@secret-mill.example', phone: '13900000001' }],
      status: 'active',
    } as any,
  ];
  state.fulfillment.warehouses = [
    { id: 'wh-own', name: '本公司杭州总仓', custodian: 'company' } as any,
    { id: 'wh-sup', name: '柯桥秘密托管仓', custodian: 'supplier', supplierId: 'sup-secret' } as any,
  ];
  state.crm.opportunities = [
    {
      id: 'opp-1',
      code: 'OPP-2027-01',
      customerId: 'cust-secret',
      title: '给 隐秘印染厂 联合开发新款',
      stage: 'proposal',
      ownerId: 'u1',
    } as any,
    {
      id: 'opp-2',
      code: 'OPP-2027-02',
      customerId: 'cust-secret',
      title: '常规秋季补单商机',
      stage: 'proposal',
      ownerId: 'u1',
    } as any,
  ];
  state.devs = [
    {
      id: 'dev-1',
      code: 'DEV-2027-01',
      name: '隐秘印染厂 定制斜纹样衣',
      customerId: 'cust-secret',
      customer: '隐秘买手集团',
      ownerId: 'u1',
      owner: '顾言',
      versionIds: ['ver-1'],
      fileIds: [],
      values: { domain: 'garment' },
    } as any,
  ];
  state.versions = [
    {
      id: 'ver-1',
      devId: 'dev-1',
      label: 'V1',
      factory: '隐秘印染厂',
    } as any,
  ];
  return state;
}

describe('Wave CX1 Frontend Hardening (CX1-01..CX1-10)', () => {
  it('CX1-01: files.tsx adds formatName & canPreview auto-close; marketShared & fulfillmentKit wire riskPrivacy', () => {
    const filesSrc = readAppFile('runtime/files.tsx');
    expect(filesSrc).toContain('formatName?: (name: string) => string');
    expect(filesSrc).toContain('canPreview?: boolean');
    expect(filesSrc).toContain('if (!canPreview) setOpen(null);');
    expect(filesSrc).toContain('title={ui`预览 ${displayName}`}');

    const marketSrc = readAppFile('pages/modules/marketShared.tsx');
    expect(marketSrc).toContain('collectHiddenTextTokens');
    expect(marketSrc).toContain('formatName={maskFileName}');
    expect(marketSrc).toContain('w.downloadFile(safeFile)');

    const kitSrc = readAppFile('pages/modules/fulfillmentKit.tsx');
    expect(kitSrc).toContain('formatName={formatFileName}');
    expect(kitSrc).toContain('downloadFile(safeFile)');
    expect(kitSrc).toContain('onPrint(safeFile)');
    expect(filesSrc).toContain('disabled={!canPreview}');
    expect(filesSrc).toContain('downloadFile(safeFile)');
  });

  it('CX1-02: HomePage masks task/stat/HeroFocus/QC/Agenda/brief text and validates openTodo calendar day & assignee', () => {
    const src = readAppFile('pages/HomePage.tsx');
    expect(src).toContain('collectHiddenTextTokens');
    expect(src).toContain('hiddenSideContactData');
    expect(src).toContain('maskHomeText(event.title)');
    expect(src).toContain('maskHomeText(item.strong)');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('optionsOf');
  });

  it('CX1-03: mailProposalDetails, proposalFieldChanges & developmentTaskProposalDetails redact hidden counterparties and supplier addresses', () => {
    const state = makeFixtureState();
    state.email.messages = [
      {
        id: 'm-bi',
        accountId: 'acc-1',
        folder: 'inbox',
        subject: '来自 隐秘印染厂 的报价',
        from: { name: '隐秘厂长', address: 'mill@secret-mill.example' },
        to: [{ name: '顾言', address: 'gu@company.example' }],
        cc: [],
        links: [{ kind: 'customer', id: 'cust-secret' }],
      } as any,
    ];
    const mailProp: any = {
      id: 'p-mail',
      state: 'pending',
      owner: '顾言',
      ownerId: 'u1',
      createdAt: '2027-01-02T00:00:00Z',
      summary: ['复核邮件提取'],
      command: {
        type: 'email.extraction.review',
        payload: {
          id: 'm-bi',
          decision: 'accept',
          note: '寄往 绍兴市柯桥区秘密工业园88号',
        },
      },
    };
    const mailRes = mailProposalDetails(mailProp, state, { canReadCustomers: true, canReadSuppliers: false, canReadEmails: true });
    expect(mailRes).not.toBeNull();
    expect(mailRes!.reason).toContain('无权查看的往来方');
    expect(mailRes!.subject).toBe('');
    expect(mailRes!.fields).toEqual([]);

    const fieldChanges = proposalFieldChanges(
      {
        type: 'development.update',
        payload: {
          id: 'dev-1',
          note: '隐秘印染厂 发至 绍兴市柯桥区秘密工业园88号',
        },
      } as any,
      true,
      state,
      { canReadCustomers: true, canReadSuppliers: false },
    );
    const joinedValues = fieldChanges.rows.map(r => r.value).join('\n');
    expect(joinedValues).not.toContain('隐秘印染厂');
    expect(joinedValues).not.toContain('绍兴市柯桥区秘密工业园88号');

    const taskRes = developmentTaskProposalDetails(
      {
        type: 'development.task.end',
        payload: { devId: 'dev-1', versionId: 'ver-1', kind: 'terminated', reason: '隐秘印染厂 移交 绍兴市柯桥区秘密工业园88号' },
      } as any,
      state,
      {
        'dev-1': {
          unavailable: false,
          tasks: [{ versionId: 'ver-1', label: 'V1', factory: '隐秘印染厂', canComplete: false, qcCount: 0, originalLoanCount: 0 }],
          followups: { qcCount: 0, originalLoanCount: 0, financialPending: false },
        },
      } as any,
      { canReadCustomers: true, canReadSuppliers: false },
    );
    expect(taskRes).not.toBeNull();
    const taskText = taskRes!.rows.map(r => r.value).join('\n');
    expect(taskText).not.toContain('隐秘印染厂');
    expect(taskText).not.toContain('绍兴市柯桥区秘密工业园88号');
  });

  it('CX1-04: CustomerPage/CustomerRelations/CustomerList wire supplier-side masking, bilateral email filter, and calendar day validation', () => {
    const pageSrc = readAppFile('pages/CustomerPage.tsx');
    expect(pageSrc).toContain('useFilePreview({ formatName: maskCustomerSupplierText })');
    expect(pageSrc).toContain('!messageTouchesHiddenSide(state, m, canReadCustomers, canReadSuppliers, hiddenSide)');
    expect(pageSrc).toContain('if (sinceTrimmed && !isCalendarDay(sinceTrimmed))');
    expect(pageSrc).toContain("if(!liveSession.hasPermission('relations:write'))throw new Error('当前账号无创建客户权限')");
    expect(pageSrc).toContain('maskSupplierLocation(s.portOfLoading, state, canReadSuppliers)');

    const relSrc = readAppFile('pages/CustomerRelations.tsx');
    expect(relSrc).toContain('messageTouchesHiddenSide');
    expect(relSrc).toContain('collectHiddenTextTokens');
    expect(relSrc).toContain('maskLabel(opt.label)');

    const listSrc = readAppFile('pages/CustomerList.tsx');
    expect(listSrc).toContain('collectHiddenTextTokens');
    expect(pageSrc).toContain('maskCustomerSupplierText(q.season || q.deliveryTerms)');
    expect(pageSrc).toContain('downloadFile({ ...file, name: maskCustomerSupplierText(file.name) })');
  });

  it('CX1-05: InternalDeliveryPanel, InternalFabricPanel, and MaterialDeliveryPanel wire date/live-ref validation and text masking', () => {
    const idSrc = readAppFile('pages/InternalDeliveryPanel.tsx');
    expect(idSrc).toContain('isCalendarDay');
    expect(idSrc).toContain('canReadSuppliersRef');
    expect(idSrc).toContain('optionsOf: buildSourceOptions');
    expect(idSrc).toContain("if (!eligibleRef.current.some(m => m.id === receiverId))");

    const ifSrc = readAppFile('pages/InternalFabricPanel.tsx');
    expect(ifSrc).toContain('canWriteRef');
    expect(ifSrc).toContain('canShortCloseRef');
    expect(ifSrc).toContain('if (wasEditDirty) editUnsaved.restore();');
    expect(ifSrc).toContain('if(wasShortDirty)shortUnsaved.restore();');

    const mdSrc = readAppFile('pages/MaterialDeliveryPanel.tsx');
    expect(mdSrc).toContain('canReceiveRef');
    expect(mdSrc).toContain('maskText(row.evidence)');
  });

  it('CX1-06: TrimCatalogDetails hides secret params & validates live maker; FabricCandidates validates bounded numeric fields & filters service suppliers', () => {
    const trimSrc = readAppFile('pages/modules/TrimCatalogDetails.tsx');
    expect(trimSrc).toContain('hiddenParamKeys');
    expect(trimSrc).toContain('optionsOf:buildMakerOptions');
    expect(trimSrc).toContain('canSeeMakerRef');

    const fcSrc = readAppFile('pages/FabricCandidates.tsx');
    expect(fcSrc).toContain('isServiceSupplier(s)');
    expect(fcSrc).toContain('maskText(p.name)');
    expect(fcSrc).toContain('maskText(r.article)');

    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: '28.5', currency: 'CNY', moq: '300', leadDays: '15', note: '' }], true)).toBeNull();
    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: '0', currency: 'CNY', moq: '', leadDays: '', note: '' }], true)).toMatch(/价格/);
    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: '-5', currency: 'CNY', moq: '', leadDays: '', note: '' }], true)).toMatch(/价格/);
    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: '10', currency: 'US', moq: '', leadDays: '', note: '' }], true)).toMatch(/币种/);
    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: '10', currency: 'USD', moq: '0', leadDays: '', note: '' }], true)).toMatch(/MOQ/);
    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: '10', currency: 'USD', moq: '100', leadDays: '400', note: '' }], true)).toMatch(/交期/);
    expect(validateFabricCandidateRows([{ supplierId: 's1', article: 'A1', price: 'bad', currency: 'USD', moq: '', leadDays: '', note: '' }], false)).toBeNull();
  });

  it('CX1-07: OrderLineFulfillment, OrderChangeImpactList, OrderClosureHistory & OrderTermination mask counterparty & supplier location text', () => {
    expect(readAppFile('pages/OrderLineFulfillment.tsx')).toContain('maskText(closureLabel(closure))');
    expect(readAppFile('pages/OrderChangeImpactList.tsx')).toContain('maskText(line.warning)');
    expect(readAppFile('pages/OrderClosureHistory.tsx')).toContain('maskText(record.reason)');
    expect(readAppFile('pages/OrderTermination.tsx')).toContain('maskReason(reason)');
    expect(readAppFile('pages/OrderTermination.tsx')).toContain('blockers.map(b => maskText(b))');
  });

  it('CX1-08: DevTaskLifecycle, DevelopmentReferenceBacklinks & CalendarPage mask dev names/reasons and guard finish()', () => {
    const lifecycleSrc = readAppFile('pages/DevTaskLifecycle.tsx');
    expect(lifecycleSrc).toContain('canWriteRef');
    expect(lifecycleSrc).toContain('busyRef');
    expect(lifecycleSrc).toContain('maskText(dev.name)');
    expect(lifecycleSrc).toContain('maskText(end.reason)');

    expect(readAppFile('pages/DevelopmentReferenceBacklinks.tsx')).toContain('maskName(dev.name)');

    const calSrc = readAppFile('pages/CalendarPage.tsx');
    expect(calSrc).toContain('maskCalendarText(dev.name)');
    expect(calSrc).toContain('maskCalendarText(state?.calendar.find(e=>e.id===deleteId)?.title)');
    expect(calSrc).toContain('...(canReadSuppliers ? (state?.market.suppliers.map');
  });

  it('CX1-09: MemberHandover, DataCenterPage & xiaozhuRecords gate customers/suppliers and mask hidden text', () => {
    expect(readAppFile('pages/MemberHandover.tsx')).toContain('maskText(o.label)');
    expect(readAppFile('pages/MemberHandover.tsx')).toContain('maskText(r.reason)');

    const dcSrc = readAppFile('pages/modules/DataCenterPage.tsx');
    expect(dcSrc).toContain('maskDataText(r.code)');
    expect(dcSrc).toContain('noOpeningGateRef');

    const state = makeFixtureState();
    const idxNoCust = recordIndex(state, undefined, { canReadCustomers: false, canReadSuppliers: true });
    expect(idxNoCust.some(r => r.text === '隐秘买手集团' || r.text === 'C-SEC' || r.text === 'OPP-2027-01')).toBe(false);
    expect(idxNoCust.some(r => r.text === '隐秘印染厂')).toBe(true);

    const idxNoSup = recordIndex(state, undefined, { canReadCustomers: true, canReadSuppliers: false });
    expect(idxNoSup.some(r => r.text === '隐秘印染厂' || r.text === 'S-SEC')).toBe(false);
    // Opportunity code is visible, but opportunity title referencing hidden supplier is excluded
    expect(idxNoSup.some(r => r.text === 'OPP-2027-01')).toBe(true);
    expect(idxNoSup.some(r => r.text.includes('隐秘印染厂'))).toBe(false);
    expect(idxNoSup.some(r => r.text === '常规秋季补单商机')).toBe(true);
  });

  it('CX1-10: maskSupplierLocationsInText avoids 3PL prefix bypass; eventVisibility gates cost/bom/pricing/lead/lookbook/email and masks emails & addresses', () => {
    const state = makeFixtureState();
    // Own warehouse prefix must NOT bypass supplier address masking in prose
    const prose = '本公司杭州总仓 收到 绍兴市柯桥区秘密工业园88号 经 柯桥秘密托管仓 发来样布';
    const maskedProse = maskSupplierLocationsInText(prose, state, false);
    expect(maskedProse).toContain('本公司杭州总仓');
    expect(maskedProse).not.toContain('绍兴市柯桥区秘密工业园88号');
    expect(maskedProse).not.toContain('柯桥秘密托管仓');

    state.email.messages = [
      {
        id: 'msg-ok',
        accountId: 'acc-1',
        folder: 'inbox',
        subject: '客户询盘',
        from: { name: 'Buyer', address: 'buyer@secret-buyer.example' },
        to: [{ name: '顾言', address: 'gu@company.example' }],
        cc: [],
        links: [{ kind: 'customer', id: 'cust-secret' }],
      } as any,
      {
        id: 'msg-sup',
        accountId: 'acc-1',
        folder: 'inbox',
        subject: '面料沟通',
        from: { name: '厂长', address: 'mill@secret-mill.example' },
        to: [{ name: '顾言', address: 'gu@company.example' }],
        cc: [],
        links: [{ kind: 'supplier', id: 'sup-secret' }],
      } as any,
    ];
    state.events = [
      { id: 'e-cost', at: '2027-01-02T01:00:00Z', actor: '财务', entityType: 'cost', entityId: 'exp-1', text: '登记订单费用', fileIds: [] },
      { id: 'e-bom', at: '2027-01-02T01:01:00Z', actor: '工艺', entityType: 'bom', entityId: 'bom-1', text: '更新BOM单价', fileIds: [] },
      { id: 'e-pricing', at: '2027-01-02T01:02:00Z', actor: '主管', entityType: 'pricing', entityId: 'pr-1', text: '设置最低毛利率', fileIds: [] },
      { id: 'e-lead', at: '2027-01-02T01:03:00Z', actor: '市场', entityType: 'lead', entityId: 'ld-1', text: '新增客户线索', fileIds: [] },
      { id: 'e-lookbook', at: '2027-01-02T01:04:00Z', actor: '市场', entityType: 'lookbook', entityId: 'lb-1', text: '发送画册', fileIds: [] },
      { id: 'e-mail-sup', at: '2027-01-02T01:05:00Z', actor: '业务', entityType: 'email', entityId: 'msg-sup', text: '回复供应商邮件', fileIds: [] },
      { id: 'e-mail-missing', at: '2027-01-02T01:06:00Z', actor: '业务', entityType: 'email', entityId: 'msg-deleted', text: '删除旧邮件', fileIds: [] },
      { id: 'e-mail-ok', at: '2027-01-02T01:07:00Z', actor: '业务', entityType: 'email', entityId: 'msg-ok', text: '收到邮件 联系 mill@secret-mill.example 地址 绍兴市柯桥区秘密工业园88号', fileIds: [] },
    ];

    // Without sensitive:cost / sensitive:profit / bom:write / pricing:admin / suppliers:read
    const narrowPerms = new Set(['invoices:read', 'vouchers:read', 'bom:read', 'pricing:read', 'marketing:read', 'emails:read', 'relations:read']);
    const visibleNarrow = visibleWorkspaceEvents(state.events, {
      state,
      hiddenKeys: new Set(),
      hasPermission: p => narrowPerms.has(p),
    });
    // e-cost allowed because pricing:read grants canReadCost, while bom/pricing/supplier-email/missing-email are blocked!
    expect(visibleNarrow.map(e => e.id)).toEqual(['e-cost', 'e-lead', 'e-lookbook', 'e-mail-ok']);
    expect(visibleNarrow.find(e => e.id === 'e-mail-ok')!.text).not.toContain('mill@secret-mill.example');
    expect(visibleNarrow.find(e => e.id === 'e-mail-ok')!.text).not.toContain('绍兴市柯桥区秘密工业园88号');

    // Without pricing:read and sensitive:cost, e-cost is also blocked; without relations:read, lead & lookbook are blocked
    const noCostNoCust = new Set(['invoices:read', 'vouchers:read', 'marketing:read']);
    const visibleNoCostNoCust = visibleWorkspaceEvents(state.events, {
      state,
      hiddenKeys: new Set(),
      hasPermission: p => noCostNoCust.has(p),
    });
    expect(visibleNoCostNoCust).toEqual([]);

    // visibleEntityEvents masks hidden contact email and supplier address
    const entityEvs = visibleEntityEvents(state, e => e.id === 'e-mail-ok', { canReadCustomers: true, canReadSuppliers: false });
    expect(entityEvs).toHaveLength(1);
    expect(entityEvs[0].text).not.toContain('mill@secret-mill.example');
    expect(entityEvs[0].text).not.toContain('绍兴市柯桥区秘密工业园88号');
  });

  it('CX1 Part A Polish (A-01..A-07): single-pass composite redaction, hidden confirmationEmailIds, commercialSample blocked mask, live checks', () => {
    const state = makeFixtureState();
    // Composite supplier address containing supplier name + composite warehouse containing supplier name + contact email containing customer name
    state.market.suppliers[0].address = '绍兴市隐秘印染厂工业园88号';
    state.fulfillment.warehouses.push({ id: 'wh-comp', name: '隐秘印染厂托管仓', custodian: 'supplier', supplierId: 'sup-secret' } as any);
    state.customers[0].name = 'SecretBuyer';
    state.contacts[0].email = 'buyer@secretbuyer.example';

    const composite = '从 绍兴市隐秘印染厂工业园88号 经 隐秘印染厂托管仓 联系 buyer@secretbuyer.example';
    const maskedSinglePass = maskHiddenText(
      composite,
      state,
      { canReadCustomers: false, canReadSuppliers: false },
      { extraTerms: ['buyer@secretbuyer.example'] },
    );
    expect(maskedSinglePass).not.toContain('工业园88号');
    expect(maskedSinglePass).not.toContain('托管仓');
    expect(maskedSinglePass).not.toContain('buyer@');
    expect(maskedSinglePass).not.toContain('secretbuyer.example');
    expect(maskedSinglePass).not.toContain('隐秘印染厂');
    expect(stripHiddenTextForSearch(composite, state, { canReadCustomers: false, canReadSuppliers: false }, { extraTerms: ['buyer@secretbuyer.example'] })).not.toContain('工业园88号');
    expect(collectHiddenTextTokens(state, { canReadCustomers: false, canReadSuppliers: false })[0]).toBe('绍兴市隐秘印染厂工业园88号');

    // A-05: confirmationEmailIds touching hidden side must not reveal subject
    state.email.messages = [
      {
        id: 'm-hidden-side',
        accountId: 'acc-1',
        folder: 'inbox',
        subject: '与 隐秘印染厂 核对单价',
        from: { name: '厂长', address: 'mill@secret-mill.example' },
        to: [{ name: '顾言', address: 'gu@company.example' }],
        cc: [],
        links: [{ kind: 'supplier', id: 'sup-secret' }],
      } as any,
    ];
    const orderProp = proposalFieldChanges(
      {
        type: 'order.create',
        payload: {
          customerId: 'cust-secret',
          currency: 'USD',
          governance: { kind: 'external', confirmationEmailIds: ['m-hidden-side'] },
          lines: [{ qty: 100, price: 10 }],
        },
      } as any,
      true,
      state,
      { canReadCustomers: true, canReadSuppliers: false, canReadEmails: true },
    );
    const emailRow = orderProp.rows.find(r => r.path.includes('confirmationEmailIds'));
    expect(emailRow?.value).toBe('已隐藏');

    // A-05: commercialSampleProposalDetails masks blocked reason
    state.fulfillment.samples = [
      {
        id: 'smp-1',
        code: 'SMP-01',
        name: '船样',
        role: 'shipping',
        shipmentId: 'shp-1',
        quantity: 2,
        available: 2,
        unit: '件',
        source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1', productionId: 'p1' },
        shippingQuantityBasis: {
          kind: 'included',
          sourceSnapshot: { sampleId: 'smp-1', orderId: 'o1', lineId: 'l1', productionId: 'p1', shipmentId: 'shp-1', quantity: 2, unit: '件', sizeQuantities: [] },
        },
      } as any,
    ];
    const commRes = commercialSampleProposalDetails(
      {
        type: 'fulfillment.samples.move',
        payload: { id: 'smp-1', kind: 'lend', quantity: 1, person: '顾言', location: '展厅', note: '' },
      } as any,
      state,
      { 'smp-1': { status: 'blocked', reason: '位于 绍兴市隐秘印染厂工业园88号 不可借出' } } as any,
      true,
      '2027-01-02T00:00:00Z',
      { canReadCustomers: true, canReadSuppliers: false },
    );
    expect(commRes?.reason).not.toContain('工业园88号');
    expect(commRes?.reason).not.toContain('隐秘印染厂');

    // A-07: live row pending check, TrimCatalogDetails manufacturer eligibility, DevListPage candidate checks
    expect(readAppFile('pages/MaterialDeliveryPanel.tsx')).toContain('const liveRow = rowsRef.current.find');
    expect(readAppFile('pages/modules/TrimCatalogDetails.tsx')).toContain('ALLOWED_MANUFACTURER_CATEGORIES');
    expect(readAppFile('pages/modules/TrimCatalogDetails.tsx')).toContain('productionSupplierUnavailableReason');
    expect(readAppFile('pages/DevListPage.tsx')).toContain('isServiceSupplier(sup)');
    expect(readAppFile('pages/DevListPage.tsx')).toContain('downloadFile({ ...file, name: maskDevText(file.name) })');
  });
});
