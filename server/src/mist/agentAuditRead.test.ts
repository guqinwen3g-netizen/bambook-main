import { describe, expect, it, vi } from 'vitest';
import { createMistState, mistCommandPermission, type MistState } from '../shared/mistWorkspace';
import { projectState } from './access';
import { createAgentCommandAudit } from './agentAudit';
import { projectAgentAudit } from './agentAuditRead';
import { AGENT_AUDIT_FIELD_LABELS } from '../shared/mistAgentAudit';
const actor=(permissions:string[],id='finance'):any=>({userId:id,displayName:id,roles:[],permissions,authorizationLoaded:true});
const empty=()=>createMistState({id:()=> 'id',now:'2026-10-31T08:00:00Z',actorId:'finance',actorName:'Finance'},'empty');
function audit(before:any,after:any,command:any,owner='finance') {return createAgentCommandAudit({workspaceId:'workspace',requestId:'operation',at:'2026-10-31T08:00:00Z',actor:{id:owner,name:owner},source:'agent',agentSessionId:'session',phase:'executed',command,requestedRevision:0,baseRevision:0,committedRevision:1,before,after});}
function view(a:any,current:MistState,user:any,scope?:any,projectOverride?:(s:MistState)=>MistState){const project=projectOverride??((s:MistState)=>projectState(s,user,empty,undefined,scope).state);return projectAgentAudit(a,{actor:user,current,visible:project(current),project,permission:c=>mistCommandPermission(c),unrestricted:!scope,offset:0,limit:50,includeCommand:true});}

describe('Audit deltas use current section, field and row visibility',()=>{
  it('uses the current visible mail subject for references and source navigation without naming a hidden mailbox record',()=>{
    const before=empty();before.email.accounts=[{id:'account',ownerId:'reader',kind:'personal',address:'staff@example.test',displayName:'业务',memberIds:[],example:true} as any];before.email.messages=[{id:'mail',accountId:'account',subject:'PO-MAIL-1042',folder:'archive',example:true} as any];const after=structuredClone(before);after.email.messages[0].folder='inbox';const record=audit(before,after,{type:'email.move',payload:{id:'mail',folder:'inbox'}},'reader');
    const allowed=view(record,after,actor(['emails:read'],'reader'));expect(allowed.references.mail).toBe('PO-MAIL-1042');expect(allowed.targets).toContainEqual(expect.objectContaining({view:'emails',id:'mail',label:'PO-MAIL-1042'}));expect(allowed.changes[0].label).toBe('文件夹');
    const hidden=view(record,after,actor(['emails:read','audit:read'],'other'));expect(hidden.targets).toEqual([]);expect(JSON.stringify(hidden)).not.toContain('PO-MAIL-1042');
  });
  it('lets another authorized actor inspect proved settlement input while omitting ignored request fields',()=>{
    const before=empty();before.fulfillment.purchases=[{id:'purchase',code:'PO-1'} as any];
    const after=structuredClone(before);after.payables.settlements=[{id:'settlement',purchaseId:'purchase',receiptIds:[],state:'pending',note:'实收已核对',amount:110670} as any];
    const command={type:'payable.settlement.submit',payload:{purchaseId:'purchase',receiptIds:[],note:'实收已核对',ignored:'private request scratchpad'}};
    const result=view(audit(before,after,command,'buyer'),after,actor(['procurement:read','invoices:read','vouchers:read','audit:read']));
    expect(result.commandAvailable).toBe(true);expect(result.commandRestricted).toBe(true);
    expect(result.command.payload).toEqual({purchaseId:'purchase',receiptIds:[],note:'实收已核对'});
    expect(JSON.stringify(result)).not.toContain('private request scratchpad');
  });

  it('never uses historical ownership as proof of unchanged input on a currently hidden primary record',()=>{
    const before=empty();before.orders=[{id:'order',type:'garment',ownerId:'sales',customerId:'customer',note:'private historical input'} as any];before.customers=[{id:'customer',ownerId:'other'} as any];
    const after=structuredClone(before);after.orders[0].ownerId='other';
    const command={type:'order.update',payload:{orderId:'order',patch:{note:'private historical input'}}};
    const result=view(audit(before,after,command,'sales'),after,actor(['orders:read'],'sales'),{userIds:['sales'],teamIds:[]});
    expect(result.commandAvailable).toBe(false);expect(JSON.stringify(result)).not.toContain('private historical input');
  });

  it('allows only already-visible lines of mixed bills, without exposing whole-bill totals',()=>{
    const before=empty();before.orders=[{id:'mine',type:'fabric',ownerId:'sales'},{id:'theirs',type:'fabric',ownerId:'other'}] as any;
    before.fulfillment.purchases=[{id:'p1',code:'PO-1',orderId:'mine'},{id:'p2',code:'PO-2',orderId:'theirs'}] as any;
    before.payables.bills=[{id:'bill',code:'BILL-1',supplier:'供方',currency:'CNY',amount:100,lines:[{purchaseId:'p1',purchaseCode:'PO-1',kind:'material',amount:40},{purchaseId:'p2',purchaseCode:'PO-2',kind:'material',amount:60}],state:'active'}] as any;
    const after=structuredClone(before);after.payables.bills[0].lines[0].amount=45;after.payables.bills[0].amount=105;
    const user=actor(['orders:read','procurement:read','invoices:read','vouchers:read'],'sales'),scope={userIds:['sales'],teamIds:[]};
    expect(projectState(after,user,empty,undefined,scope).state.partialPayableBills).toHaveLength(1);
    const result=view(audit(before,after,{type:'payable.bill.link',payload:{id:'bill'}},'other'),after,user,scope);
    expect(JSON.stringify(result.changes)).toContain('PO-1');expect(JSON.stringify(result.changes)).toContain('45');
    expect(JSON.stringify(result.changes)).not.toContain('PO-2');expect(JSON.stringify(result.changes)).not.toContain('105');expect(result.detailsRestricted).toBe(true);
    expect(result.targets.some(target=>target.id==='bill')).toBe(false);
  });
  it('shows actual finance changes and the owner command, but hides both when voucher access is revoked',()=>{
    const before=empty();before.payables.settlements=[{id:'settlement',state:'pending',amount:110670,note:'supplier-private'} as any];
    const after=structuredClone(before);after.payables.settlements[0].state='confirmed';
    const command={type:'payable.settlement.confirm',payload:{id:'settlement',note:'supplier-private'}};
    const a=audit(before,after,command),allowed=view(a,after,actor(['invoices:read','vouchers:read','audit:read']));
    expect(allowed.changes).toContainEqual(expect.objectContaining({before:'pending',after:'confirmed'}));
    expect(allowed.command.payload).toEqual(command.payload);
    const denied=view(a,after,actor(['invoices:read','audit:read']));
    expect(denied.changes).toEqual([]);expect(denied.commandRestricted).toBe(true);
    expect(JSON.stringify(denied)).not.toContain('supplier-private');
  });

  it('does not restore live records moved out of the reader scope by overlaying their historical ownership',()=>{
    const before=empty();before.orders=[{id:'order',type:'garment',ownerId:'sales',customerId:'customer',note:'old commercial note'} as any];before.customers=[{id:'customer',ownerId:'other'} as any];
    const after=structuredClone(before);(after.orders[0] as any).note='private commercial note';
    const a=audit(before,after,{type:'order.update',payload:{id:'order',patch:{note:'private commercial note'}}},'sales');
    const current=structuredClone(after);current.orders[0].ownerId='other';
    const denied=view(a,current,actor(['orders:read'],'sales'),{userIds:['sales'],teamIds:[]});
    expect(denied.changes).toEqual([]);expect(denied.detailsRestricted).toBe(true);expect(denied.commandRestricted).toBe(true);
    expect(JSON.stringify(denied)).not.toContain('commercial note');
  });

  it('a private proposal mentioning a hidden id does not establish visibility of that business record',()=>{
    const current=empty();current.orders=[{id:'order',type:'garment',ownerId:'other',customerId:'customer'} as any];current.customers=[{id:'customer',ownerId:'other'} as any];
    const command={type:'order.update',payload:{id:'order',patch:{note:'hidden proposal content'}}};
    current.agentProposals=[{id:'proposal',ownerId:'sales',owner:'Sales',command,summary:['old proposal'],createdAt:'2026-10-31',state:'pending'}];
    const before=structuredClone(current);before.agentProposals=[];
    const a=audit(before,current,{type:'agent.proposal.create',payload:{command,summary:['old proposal']}},'sales');
    const denied=view(a,current,actor(['orders:read'],'sales'),{userIds:['sales'],teamIds:[]});
    expect(denied.commandRestricted).toBe(true);expect(JSON.stringify(denied)).not.toContain('hidden proposal content');
  });

  it('a visible record with the same id in another collection cannot authorize hidden proposal input',()=>{
    const current=empty();current.orders=[{id:'same-id',type:'garment',ownerId:'other',customerId:'customer'} as any];current.customers=[{id:'customer',ownerId:'other'},{id:'same-id',name:'Visible customer',ownerId:'sales'} as any];
    const command={type:'order.update',payload:{orderId:'same-id',patch:{note:'hidden order input'}}};
    const before=structuredClone(current);current.agentProposals=[{id:'proposal',ownerId:'sales',owner:'Sales',command,summary:['proposal'],createdAt:'2026-10-31',state:'pending'}];
    const a=audit(before,current,{type:'agent.proposal.create',payload:{command,summary:['proposal']}},'sales');
    const denied=view(a,current,actor(['orders:read','relations:read'],'sales'),{userIds:['sales'],teamIds:[]});
    expect(denied.commandRestricted).toBe(true);expect(JSON.stringify(denied)).not.toContain('hidden order input');
  });

  it('requires audit authority for deleted records, and applies field rules even to auditors',()=>{
    const before=empty();before.bankAccounts=[{id:'bank',accountNo:'private-account',name:'Bank'} as any];
    const after=structuredClone(before);after.bankAccounts=[];
    const a=audit(before,after,{type:'finance.account.close',payload:{id:'bank'}});
    expect(view(a,after,actor(['vouchers:write'])).changes).toEqual([]);
    const denied=view(a,after,actor(['vouchers:read','audit:read']));expect(denied.changes).toEqual([]);expect(JSON.stringify(denied)).not.toContain('private-account');
    const allowed=view(a,after,actor(['vouchers:write','audit:read']));expect(allowed.changes.some(c=>JSON.stringify(c.before).includes('private-account'))).toBe(true);
  });

  it('does not present a newly derived partial total as the original historical amount',()=>{
    const before=empty();before.payables.bills=[{id:'bill',amount:100} as any];const after=structuredClone(before);after.payables.bills[0].amount=200;
    const a=audit(before,after,{type:'payable.bill.register',payload:{amount:200}});
    const project=(s:MistState)=>{const result=structuredClone(s);result.payables.bills[0].amount=50;return result;};
    const result=view(a,after,actor(['invoices:read','vouchers:read']),undefined,project);
    expect(result.changes).toEqual([]);expect(result.detailsRestricted).toBe(true);expect(JSON.stringify(result)).not.toContain('"after":50');
  });
  it('source links cannot reveal a supplier relationship from a restricted financial command',()=>{
    const before=empty();before.market.suppliers=[{id:'supplier',name:'Hidden audit association'} as any];before.payables.bills=[{id:'bill',supplierId:'supplier',amount:100} as any];
    const after=structuredClone(before);after.payables.bills[0].amount=200;
    const a=audit(before,after,{type:'payable.bill.register',payload:{id:'bill',supplierId:'supplier',amount:200}});
    const result=view(a,after,actor(['suppliers:read','audit:read'],'auditor'));
    expect(result.targets).toEqual([]);expect(JSON.stringify(result)).not.toContain('Hidden audit association');
  });

  it('allows the acting user to read their own agent.proposal.reject and agent.task.cancel audit input without false restriction', () => {
    const s = empty();
    const a = audit(s, s, { type: 'agent.proposal.reject', payload: { id: 'proposal-uuid-1', note: '验证后拒绝' } }, 'sales');
    const result = view(a, s, actor(['orders:read'], 'sales'));
    expect(result.commandRestricted).toBe(false);
    expect(result.commandAvailable).toBe(true);
    expect(result.command.payload).toEqual({ id: 'proposal-uuid-1', note: '验证后拒绝' });
    const t = audit(s, s, { type: 'agent.task.cancel', payload: { id: 'task-uuid-1', version: 2 } }, 'sales');
    const taskResult = view(t, s, actor(['orders:read'], 'sales'));
    expect(taskResult.commandRestricted).toBe(false);
    expect(taskResult.command.payload).toEqual({ id: 'task-uuid-1', version: 2 });
  });

  it('labels finance.domesticInvoice.issue with invoice target and allows settings:system:read readers to inspect companyProfile and bankChangeReason', async () => {
    const { agentAuditActionLabel } = await import('../shared/mistAgentAudit');
    expect(agentAuditActionLabel('finance.domesticInvoice.issue', 'zh-CN')).toBe('签发国内含税发票');
    expect(agentAuditActionLabel('finance.domesticInvoice.issue', 'en-US')).toBe('Issue domestic VAT invoice');

    // 1. 国内含税发票审计：识别 invoice 目标与新增中文变更字段
    const beforeInv = empty();
    const afterInv = structuredClone(beforeInv);
    afterInv.invoices.push({
      id: 'dvi-audit-1', code: 'DVI-2026-009', orderId: 'o-1', order: 'SO-DOM-1', customer: '华东品牌商',
      due: '2026-11-30', amount: 11300, open: 0, currency: 'CNY', issuedAt: '2026-10-15',
      financeStatus: 'pending', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300, vatInvoiceNo: '26310009',
    } as any);
    const invAudit = audit(beforeInv, afterInv, {
      type: 'finance.domesticInvoice.issue',
      payload: { orderId: 'o-1', amount: 11300, vatRate: 13, due: '2026-11-30', issuedAt: '2026-10-15', vatInvoiceNo: '26310009' },
    }, 'finance-owner');
    const invDetail = view(invAudit, afterInv, actor(['invoices:read', 'sensitive:tax_base'], 'finance-reviewer'));
    expect(invDetail.label).toBe('签发国内含税发票');
    expect(invDetail.targets).toContainEqual(expect.objectContaining({ label: 'DVI-2026-009', view: 'invoices', id: 'dvi-audit-1' }));

    // 2. settings.update：持有 settings:system:read 的非本人读者可完整看到 companyProfile 字段中文名与 bankChangeReason
    const beforeSet = empty();
    beforeSet.settings.companyProfile = { legalName: '旧公司名', bankName: '中国银行', bankAccount: '1111', swift: 'BKCHCNBJ' } as any;
    const afterSet = structuredClone(beforeSet);
    afterSet.settings.companyProfile = { legalName: '竹简纺织有限公司', bankName: '招商银行苏州分行', bankAccount: '6225888800001234', swift: 'CMBCCNBS' } as any;
    const setAudit = audit(beforeSet, afterSet, {
      type: 'settings.update',
      payload: {
        companyProfile: { legalName: '竹简纺织有限公司', bankName: '招商银行苏州分行', bankAccount: '6225888800001234', swift: 'CMBCCNBS' },
        bankChangeReason: '企业基本户变更为招商银行苏州分行',
      },
    }, 'owner-1');
    const setDetail = view(setAudit, afterSet, actor(['settings:system:read'], 'admin-reader'));
    expect(setDetail.commandRestricted).toBe(false);
    expect(setDetail.commandAvailable).toBe(true);
    expect(setDetail.command.payload).toEqual({
      companyProfile: { legalName: '竹简纺织有限公司', bankName: '招商银行苏州分行', bankAccount: '6225888800001234', swift: 'CMBCCNBS' },
      bankChangeReason: '企业基本户变更为招商银行苏州分行',
    });
    expect(setDetail.changes.some(c => c.label === '其他信息')).toBe(false);
    expect(setDetail.changes.map(c => c.label)).toEqual(expect.arrayContaining(['公司全称', '银行', '银行账号', 'SWIFT / BIC']));
  });

  it('W114-Fix-BackendAuditPerf: keeps full semantic equivalence with <=2 structuredClone calls and zero mutation of caller snapshots', () => {
    const base = empty();
    base.orders = [{ id: 'ord-1', code: 'SO-1', type: 'fabric', ownerId: 'sales', note: 'before-note' } as any];
    base.customers = [{ id: 'cus-1', name: 'Alpha Textiles', ownerId: 'sales' } as any];
    base.payables.bills = [{ id: 'bill-existing', code: 'BILL-0', amount: 10, lines: [] } as any];
    const after = structuredClone(base);
    after.orders[0].note = 'after-note';
    const cmd = { type: 'order.update', payload: { id: 'ord-1', patch: { note: 'after-note' } } };
    const record = audit(base, after, cmd, 'sales');
    const user = actor(['orders:read', 'relations:read', 'procurement:read', 'invoices:read', 'vouchers:read', 'audit:read'], 'sales');
    const currentSnapshot = structuredClone(after);
    const visibleSnapshot = projectState(currentSnapshot, user, empty).state;
    (visibleSnapshot as any).partialPayableBills = [
      { id: 'bill-existing', code: 'DUP', amount: 999, hiddenCount: 1, voided: false },
      { id: 'bill-part', code: 'BILL-P', amount: 50, hiddenCount: 2, voided: true },
      { id: 'bill-part', code: 'BILL-P-DUP', amount: 60, hiddenCount: 3, voided: false },
    ];
    const currentBefore = structuredClone(currentSnapshot);
    const visibleBefore = structuredClone(visibleSnapshot);

    const spy = vi.spyOn(globalThis, 'structuredClone');
    try {
      const detail = projectAgentAudit(record, {
        actor: user,
        current: currentSnapshot,
        visible: visibleSnapshot,
        project: s => projectState(s, user, empty).state,
        permission: c => mistCommandPermission(c),
        unrestricted: true,
        offset: 0,
        limit: 50,
        includeCommand: true,
      });
      // Exactly 2 full MistState clones (before & after); zero inside auditReadView (projectState itself clones only hidden empty sections).
      const fullStateClones = spy.mock.calls.filter(([arg]) => arg && typeof arg === 'object' && 'schemaVersion' in arg && 'orders' in arg);
      expect(fullStateClones).toHaveLength(2);
      expect(detail.changes).toHaveLength(1);
      expect(detail.changes[0]).toMatchObject({ path: ['k:orders', 'i:ord-1', 'k:note'], before: 'before-note', after: 'after-note' });
      expect(detail.targets).toContainEqual(expect.objectContaining({ view: 'orders/detail', id: 'ord-1', label: 'SO-1' }));
      expect(detail.references['ord-1']).toBe('SO-1');
      expect(currentSnapshot).toEqual(currentBefore);
      expect(visibleSnapshot).toEqual(visibleBefore);
    } finally {
      spy.mockRestore();
    }

    // Isolate projectAgentAudit itself with pass-through project: exact total structuredClone calls === 2.
    const spyIsolated = vi.spyOn(globalThis, 'structuredClone');
    try {
      projectAgentAudit(record, {
        actor: user,
        current: currentSnapshot,
        visible: visibleSnapshot,
        project: s => s,
        permission: c => mistCommandPermission(c),
        unrestricted: true,
        offset: 0,
        limit: 50,
        includeCommand: true,
      });
      expect(spyIsolated).toHaveBeenCalledTimes(2);
    } finally {
      spyIsolated.mockRestore();
    }

    // No snapshot changes (e.g. proposal rejection): only 1 structuredClone.
    const rejectRecord = audit(after, after, { type: 'agent.proposal.reject', payload: { id: 'prop-1', note: 'no' } }, 'sales');
    const spyReject = vi.spyOn(globalThis, 'structuredClone');
    try {
      const detail = projectAgentAudit(rejectRecord, {
        actor: user,
        current: currentSnapshot,
        visible: visibleSnapshot,
        project: s => s,
        permission: c => mistCommandPermission(c),
        unrestricted: true,
        offset: 0,
        limit: 50,
        includeCommand: true,
      });
      expect(spyReject).toHaveBeenCalledTimes(1);
      expect(detail.commandRestricted).toBe(false);
      expect(detail.command.payload).toEqual({ id: 'prop-1', note: 'no' });
    } finally {
      spyReject.mockRestore();
    }

    // Even a mutating project callback must not mutate current, visible, a.changes, or leak across before/after.
    const mutatingBase = empty();
    mutatingBase.orders = [{ id: 'ord-m', code: 'SO-M', type: 'fabric', ownerId: 'sales', meta: { tag: 'old' } } as any];
    const mutatingAfter = structuredClone(mutatingBase);
    (mutatingAfter.orders[0] as any).meta = { tag: 'new' };
    const mutRecord = audit(mutatingBase, mutatingAfter, { type: 'order.update', payload: { id: 'ord-m' } }, 'sales');
    const mutCurrent = structuredClone(mutatingAfter);
    const mutVisible = projectState(mutCurrent, user, empty).state;
    const mutCurrentCopy = structuredClone(mutCurrent);
    const mutVisibleCopy = structuredClone(mutVisible);
    const mutRecordCopy = structuredClone(mutRecord);
    let calls = 0;
    projectAgentAudit(mutRecord, {
      actor: user,
      current: mutCurrent,
      visible: mutVisible,
      project: s => {
        calls++;
        (s.orders[0] as any).meta.tag = calls === 1 ? 'mut-before' : 'mut-after';
        return s;
      },
      permission: c => mistCommandPermission(c),
      unrestricted: true,
      offset: 0,
      limit: 50,
      includeCommand: true,
    });
    expect(mutCurrent).toEqual(mutCurrentCopy);
    expect(mutVisible).toEqual(mutVisibleCopy);
    expect(mutRecord).toEqual(mutRecordCopy);

    // Partial ledger rows deduped and stripped without mutating input.visible.
    const billBefore = empty();
    billBefore.orders = [{ id: 'mine', type: 'fabric', ownerId: 'sales' }, { id: 'theirs', type: 'fabric', ownerId: 'other' }] as any;
    billBefore.fulfillment.purchases = [{ id: 'p1', code: 'PO-1', orderId: 'mine' }, { id: 'p2', code: 'PO-2', orderId: 'theirs' }] as any;
    billBefore.payables.bills = [{ id: 'b-part', code: 'BILL-1', supplier: 'S', currency: 'CNY', amount: 100, lines: [{ purchaseId: 'p1', purchaseCode: 'PO-1', kind: 'material', amount: 40 }, { purchaseId: 'p2', purchaseCode: 'PO-2', kind: 'material', amount: 60 }], state: 'active' }] as any;
    const billAfter = structuredClone(billBefore);
    billAfter.payables.bills[0].lines[0].amount = 45;
    billAfter.payables.bills[0].amount = 105;
    const scopedSales = actor(['orders:read', 'procurement:read', 'invoices:read', 'vouchers:read'], 'sales');
    const scope = { userIds: ['sales'], teamIds: [] };
    const scopedVisible = projectState(billAfter, scopedSales, empty, undefined, scope).state;
    const scopedVisibleSnap = structuredClone(scopedVisible);
    const spyPartial = vi.spyOn(globalThis, 'structuredClone');
    try {
      const partialRes = projectAgentAudit(audit(billBefore, billAfter, { type: 'payable.bill.link', payload: { id: 'b-part' } }, 'other'), {
        actor: scopedSales,
        current: billAfter,
        visible: scopedVisible,
        project: s => projectState(s, scopedSales, empty, undefined, scope).state,
        permission: c => mistCommandPermission(c),
        unrestricted: false,
        offset: 0,
        limit: 50,
        includeCommand: true,
      });
      const fullStateClones = spyPartial.mock.calls.filter(([arg]) => arg && typeof arg === 'object' && 'schemaVersion' in arg && 'orders' in arg);
      expect(fullStateClones).toHaveLength(2);
      expect(JSON.stringify(partialRes.changes)).toContain('PO-1');
      expect(JSON.stringify(partialRes.changes)).not.toContain('PO-2');
      expect(scopedVisible).toEqual(scopedVisibleSnap);
    } finally {
      spyPartial.mockRestore();
    }
  });

  it('W115: reorder-only audit records skip redundant snapshot cloning and still respect row scope', () => {
    const before = empty();
    before.orders = [
      { id: 'ord-1', code: 'SO-1', type: 'fabric', ownerId: 'sales' },
      { id: 'ord-2', code: 'SO-2', type: 'fabric', ownerId: 'other' },
    ] as any;
    const after = structuredClone(before);
    after.orders = [after.orders[1], after.orders[0]];
    const record = audit(before, after, { type: 'order.update', payload: { id: 'ord-1' } }, 'sales');
    expect(record.changes).toEqual([
      expect.objectContaining({ operation: 'reorder', path: ['k:orders'], before: ['ord-1', 'ord-2'], after: ['ord-2', 'ord-1'] }),
    ]);

    const fullUser = actor(['orders:read', 'audit:read'], 'admin');
    const fullVisible = projectState(after, fullUser, empty).state;
    const spyFull = vi.spyOn(globalThis, 'structuredClone');
    try {
      const fullRes = projectAgentAudit(record, {
        actor: fullUser,
        current: after,
        visible: fullVisible,
        project: s => projectState(s, fullUser, empty).state,
        permission: c => mistCommandPermission(c),
        unrestricted: true,
        offset: 0,
        limit: 50,
        includeCommand: true,
      });
      const fullClones = spyFull.mock.calls.filter(([arg]) => arg && typeof arg === 'object' && 'schemaVersion' in arg && 'orders' in arg);
      expect(fullClones).toHaveLength(1);
      expect(fullRes.changes).toEqual([
        expect.objectContaining({ operation: 'reorder', path: ['k:orders'], before: ['ord-1', 'ord-2'], after: ['ord-2', 'ord-1'] }),
      ]);
      expect(fullRes.detailsRestricted).toBe(false);
    } finally {
      spyFull.mockRestore();
    }

    const scopedUser = actor(['orders:read'], 'sales');
    const scope = { userIds: ['sales'], teamIds: [] };
    const scopedVisible = projectState(after, scopedUser, empty, undefined, scope).state;
    const scopedRes = projectAgentAudit(record, {
      actor: scopedUser,
      current: after,
      visible: scopedVisible,
      project: s => projectState(s, scopedUser, empty, undefined, scope).state,
      permission: c => mistCommandPermission(c),
      unrestricted: false,
      offset: 0,
      limit: 50,
      includeCommand: true,
    });
    expect(scopedRes.changes).toEqual([
      expect.objectContaining({ operation: 'reorder', path: ['k:orders'], before: ['ord-1'], after: ['ord-1'], beforeRestricted: true, afterRestricted: true }),
    ]);
    expect(scopedRes.detailsRestricted).toBe(true);
    expect(JSON.stringify(scopedRes)).not.toContain('ord-2');
  });

  it('W127: maps contact role, tone and primary field labels instead of falling back to 其他信息 / 补充信息', () => {
    expect(AGENT_AUDIT_FIELD_LABELS.role).toBe('角色');
    expect(AGENT_AUDIT_FIELD_LABELS.tone).toBe('状态色');
    expect(AGENT_AUDIT_FIELD_LABELS.primary).toBe('主联系人');

    const before = empty();
    before.customers = [{ id: 'cus-1', name: 'Alpha', code: 'C-1', ownerId: 'sales' } as any];
    before.contacts = [{ id: 'ct-1', customerId: 'cus-1', name: 'Li', role: 'Buyer', email: 'li@example.com', phone: '', tone: 'neutral' } as any];
    const after = structuredClone(before);
    after.contacts[0].role = 'Director';
    after.contacts[0].tone = 'accent';

    const record = audit(before, after, {
      type: 'contact.save',
      payload: { id: 'ct-1', customerId: 'cus-1', name: 'Li', role: 'Director', email: 'li@example.com', phone: '' },
    }, 'sales');
    const detail = view(record, after, actor(['relations:read', 'audit:read'], 'sales'));
    expect(detail.changes.some(c => c.label === '其他信息')).toBe(false);
    expect(detail.changes.map(c => c.label)).toEqual(expect.arrayContaining(['角色', '状态色']));

    // Real market.contact.save diff projection on market.relations[].contacts (role + primary: false -> true)
    const beforeRel = empty();
    beforeRel.customers = [{ id: 'cus-1', name: 'Alpha', code: 'C-1', ownerId: 'sales' } as any];
    beforeRel.market.relations = [{
      id: 'rel-1', name: 'Alpha', category: 'Customer', customerId: 'cus-1', supplierId: '',
      contacts: [{ id: 'mc-1', name: 'Li', role: 'Buyer', email: 'li@example.com', phone: '', primary: false }],
    } as any];
    const afterRel = structuredClone(beforeRel);
    afterRel.market.relations[0].contacts[0].role = 'VP Procurement';
    afterRel.market.relations[0].contacts[0].primary = true;
    const relRecord = audit(beforeRel, afterRel, {
      type: 'market.contact.save',
      payload: { kind: 'relation', parentId: 'rel-1', id: 'mc-1', name: 'Li', role: 'VP Procurement', email: 'li@example.com', phone: '', primary: true },
    }, 'sales');
    const relDetail = view(relRecord, afterRel, actor(['relations:read', 'audit:read'], 'sales'));
    expect(relDetail.changes.some(c => c.label === '其他信息')).toBe(false);
    expect(relDetail.changes.map(c => c.label)).toEqual(expect.arrayContaining(['角色', '主联系人']));
    expect(relDetail.changes.find(c => c.label === '主联系人')).toMatchObject({ before: false, after: true });
  });

  it('W155 MaskUnify: rejects non-plain objects, unwraps nested agent.proposal.create up to maxDepth, and fails closed on too-deep/circular wrappers', async () => {
    const { auditFromReceipt, auditEntry, readableCommand } = await import('./agentAuditRead');
    const { AGENT_AUDIT_FIELD, AGENT_AUDIT_HASH, agentAuditReceiptId } = await import('./agentAudit');
    const wrap = (depth: number, inner: { type: string; payload: Record<string, unknown> }) => {
      let cur: any = { command: inner, summary: ['单价 USD 15'] };
      for (let i = 1; i < depth; i++) cur = { command: { type: 'agent.proposal.create', payload: cur }, summary: [`层${i} USD 15`] };
      return cur;
    };
    const makeReceipt = (command: any) => ({
      workspaceId: 'workspace',
      requestId: agentAuditReceiptId('req-1'),
      actorId: 'sales',
      inputHash: AGENT_AUDIT_HASH,
      result: {
        [AGENT_AUDIT_FIELD]: {
          schemaVersion: 1,
          workspaceId: 'workspace',
          requestId: 'req-1',
          at: '2026-10-31T08:00:00Z',
          actor: { id: 'sales', name: 'Sales' },
          source: 'agent',
          agentSessionId: 's',
          phase: 'proposed',
          command,
          requestedRevision: 0,
          baseRevision: 0,
          committedRevision: 1,
          changes: [],
        },
      },
    });

    // 1. auditFromReceipt: accepts 2-layer proposal, rejects 10-layer / Date / Map / Set / circular
    const twoLayerAudit = auditFromReceipt(makeReceipt({ type: 'agent.proposal.create', payload: wrap(2, { type: 'fulfillment.procurement.save', payload: { price: 15 } }) }), 'workspace');
    expect(twoLayerAudit).toBeDefined();
    expect(auditEntry(twoLayerAudit!).requestedCommandType).toBe('fulfillment.procurement.save');

    expect(auditFromReceipt(makeReceipt({ type: 'agent.proposal.create', payload: wrap(10, { type: 'fulfillment.procurement.save', payload: { price: 15 } }) }), 'workspace')).toBeUndefined();
    expect(auditFromReceipt(makeReceipt({ type: 'agent.proposal.create', payload: new Date() }), 'workspace')).toBeUndefined();
    expect(auditFromReceipt(makeReceipt({ type: 'agent.proposal.create', payload: { command: new Map() } }), 'workspace')).toBeUndefined();
    expect(auditFromReceipt(makeReceipt({ type: 'agent.proposal.create', payload: { command: { type: 'orders.save', payload: new Set() } } }), 'workspace')).toBeUndefined();
    const cyc: any = {};
    cyc.command = { type: 'agent.proposal.create', payload: cyc };
    expect(auditFromReceipt(makeReceipt({ type: 'agent.proposal.create', payload: cyc }), 'workspace')).toBeUndefined();

    // 2. readableCommand: unwraps 2-layer proposal to enforce target scope, denies 10-layer/invalid/circular
    const twoLayerBank = { type: 'agent.proposal.create', payload: wrap(2, { type: 'market.supplier.bank.save', payload: { accountNo: '6222021012345678' } }) };
    expect(readableCommand(twoLayerBank, actor(['suppliers:read']), c => mistCommandPermission(c))).toBe(false);
    expect(readableCommand(twoLayerBank, actor(['invoices:read', 'vouchers:read']), c => mistCommandPermission(c))).toBe(false);
    expect(readableCommand(twoLayerBank, actor(['invoices:read', 'vouchers:read', 'suppliers:read']), c => mistCommandPermission(c))).toBe(true);
    const tenLayerBank = { type: 'agent.proposal.create', payload: wrap(10, { type: 'market.supplier.bank.save', payload: { accountNo: '6222021012345678' } }) };
    expect(readableCommand(tenLayerBank, actor(['invoices:read', 'vouchers:read', 'suppliers:read', 'audit:read']), c => mistCommandPermission(c))).toBe(false);
    expect(readableCommand({ type: 'agent.proposal.create', payload: cyc }, actor(['orders:read', 'audit:read']), c => mistCommandPermission(c))).toBe(false);

    // 3. projectAgentAudit: 2-layer procurement proposal masks prices at all layers; 10-layer hides payload completely
    const s = empty();
    const twoLayerProc = audit(s, s, { type: 'agent.proposal.create', payload: wrap(2, { type: 'fulfillment.procurement.save', payload: { price: 15, unitPrice: 15, note: 'PO#1 USD 15.00 / 数量 500 USD 12.5 / 报价1 USD 12.50/件' } }) }, 'qc-reader');
    const procMasked = view(twoLayerProc, s, actor(['procurement:read', 'qc:read'], 'qc-reader'));
    expect(procMasked.requestedCommandType).toBe('fulfillment.procurement.save');
    expect(procMasked.commandAvailable).toBe(true);
    expect(JSON.stringify(procMasked.command.payload)).not.toMatch(/15|12\.5|USD/);

    const tenLayerProc = audit(s, s, { type: 'agent.proposal.create', payload: wrap(10, { type: 'fulfillment.procurement.save', payload: { price: 15 } }) }, 'qc-reader');
    const deepMasked = view(tenLayerProc, s, actor(['procurement:read', 'procurement:write', 'audit:read'], 'qc-reader'));
    expect(deepMasked.commandAvailable).toBe(false);
    expect(deepMasked.commandRestricted).toBe(true);
    expect(deepMasked.command.payload).toBeUndefined();
  });

  it('W177: masks internalSupply.markupPercent in audit payloads for order.create, saveDraft, and nested proposals without sensitive:profit', () => {
    const s = empty();
    s.members = [{ userId: 'u-recv', name: '接收人', id: 'u-recv' } as any];
    s.orders = [{ id: 'o-1', code: 'SO-F-1', type: 'fabric', ownerId: 'sales-actor' } as any];
    const cases = [
      {
        type: 'order.create',
        payload: { type: 'fabric', governance: { kind: 'internal', internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 12.5 } } },
      },
      {
        type: 'order.governance.saveDraft',
        payload: { orderId: 'o-1', input: { kind: 'internal', internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 15 } } },
      },
      {
        type: 'agent.proposal.create',
        payload: {
          command: {
            type: 'order.create',
            payload: { type: 'fabric', governance: { kind: 'internal', internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 9.75 } } },
          },
        },
      },
    ];
    for (const cmd of cases) {
      const a = audit(s, s, cmd, 'sales-actor');
      const salesDetail = view(a, s, actor(['orders:read', 'orders:write'], 'sales-actor'));
      expect(salesDetail.commandAvailable).toBe(true);
      expect(salesDetail.commandRestricted).toBe(true);
      expect(JSON.stringify(salesDetail.command.payload)).not.toContain('markupPercent');

      const profitDetail = view(a, s, actor(['orders:read', 'orders:write', 'sensitive:profit'], 'sales-actor'));
      expect(profitDetail.commandRestricted).toBe(false);
      expect(JSON.stringify(profitDetail.command.payload)).toContain('markupPercent');
    }
  });

  it('W4-C P1: resists Object.prototype key lookups in mistAgentAudit and agentAuditRead field labels', async () => {
    const { agentAuditActionLabel } = await import('../shared/mistAgentAudit');
    expect(Object.getPrototypeOf(AGENT_AUDIT_FIELD_LABELS)).toBeNull();
    expect((AGENT_AUDIT_FIELD_LABELS as Record<string, unknown>)['toString']).toBeUndefined();
    expect((AGENT_AUDIT_FIELD_LABELS as Record<string, unknown>)['constructor']).toBeUndefined();
    expect(typeof agentAuditActionLabel('custom.toString', 'zh-CN')).toBe('string');
    expect(agentAuditActionLabel('custom.toString', 'zh-CN')).not.toContain('function');
    expect(agentAuditActionLabel('custom.constructor', 'en-US')).not.toContain('function');

    const before = empty();
    before.orders = [{ id: 'ord-proto', code: 'SO-PROTO', type: 'garment', ownerId: 'sales' } as any];
    const after = structuredClone(before);
    (after.orders[0] as any).constructor = 'custom-value';
    (after.orders[0] as any).valueOf = 'custom-val-2';
    const rec = audit(before, after, { type: 'order.update', payload: { id: 'ord-proto' } }, 'sales');
    const detail = view(rec, after, actor(['orders:read', 'audit:read'], 'sales'));
    for (const ch of detail.changes) {
      expect(typeof ch.label).toBe('string');
      expect(ch.label).not.toContain('function');
    }
  });

  it('W5-A P0-1/P0-2: masks proposed-phase payloads/summaries, fabricCost changes, all sensitive inputs, and agent bank/SWIFT views', () => {
    const base = empty();
    base.email = {
      accounts: [{ id: 'acc-shared', kind: 'shared', ownerId: 'owner', address: 'team@example.test', memberIds: ['u-sales'] }],
      messages: [], drafts: [], sends: [], templates: [],
    } as any;

    const restrictedActor = actor(['quotations:read', 'products:read', 'suppliers:read', 'emails:read', 'audit:read', 'settings:system:read'], 'u-sales');
    const agentActor = { ...actor(['quotations:read', 'suppliers:read', 'vouchers:read', 'settings:system:read', 'audit:read'], 'u-agent'), actorKind: 'agent' } as any;

    // 1) proposed stage (agent.proposal.create) must unwrap and mask quotation cost / product cost / fabricCost / supplier bank / shared email + summary
    const proposedCases = [
      {
        cmd: { type: 'agent.proposal.create', payload: { summary: '提交报价 成本 19.50 毛利率 25%', command: { type: 'market.quotation.save', payload: { id: 'qt-1', lines: [{ id: 'l1', price: 30, cost: 19.5 }] } } } },
        secretRe: /19\.5|25%/,
      },
      {
        cmd: { type: 'agent.proposal.create', payload: { summary: '更新产品成本 14.20', command: { type: 'market.product.save', payload: { id: 'p-1', name: '面料甲', cost: 14.2 } } } },
        secretRe: /14\.2/,
      },
      {
        cmd: { type: 'agent.proposal.create', payload: { summary: '保存货源报价 11.80', command: { type: 'market.product.source.save', payload: { productId: 'p-1', price: 11.8, quoteTerms: '出厂 11.80' } } } },
        secretRe: /11\.8/,
      },
      {
        cmd: { type: 'agent.proposal.create', payload: { summary: '调整工费 2.75', command: { type: 'platform.fabricCost.standard.save', payload: { id: 'fcs-1', weavingFeePerMeter: 2.75, supplierName: '保密染厂A' } } } },
        secretRe: /2\.75|保密染厂A/,
      },
      {
        cmd: { type: 'agent.proposal.create', payload: { summary: '保存银行 6222021098765432 SWIFT MOCKCNSH', command: { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1', accountNo: '6222021098765432', swift: 'MOCKCNSH' } } } },
        secretRe: /6222021098765432|MOCKCNSH/,
      },
      {
        cmd: { type: 'agent.proposal.create', payload: { summary: '起草共享邮件 成本 33.50 CNY', command: { type: 'email.draft.save', payload: { accountId: 'acc-shared', body: '客户报价 USD 45，采购价 22 CNY，成本 33.50 CNY' } } } },
        secretRe: /22 CNY|33\.50/,
      },
    ];
    for (const tc of proposedCases) {
      const rec = audit(base, base, tc.cmd, 'u-sales');
      const detail = view(rec, base, restrictedActor);
      expect(detail.commandRestricted).toBe(true);
      expect(JSON.stringify(detail.command.payload ?? '')).not.toMatch(tc.secretRe);
    }

    // 2) fabricCost changes redacted when actor lacks sensitive:cost
    const beforeFab = empty();
    const afterFab = empty();
    (afterFab.platform as any).fabricCostStandards = [{ id: 'fcs-1', name: '精纺标准', weavingFeePerMeter: 4.5, supplierName: '合成保密供应商' }];
    const fabRec = audit(beforeFab, afterFab, { type: 'platform.fabricCost.standard.save', payload: { id: 'fcs-1', weavingFeePerMeter: 4.5 } }, 'u-sales');
    const fabDetail = view(fabRec, afterFab, restrictedActor);
    expect(JSON.stringify(fabDetail.changes)).not.toMatch(/4\.5|合成保密供应商/);

    // 3) Agent/MCP actor sees masked last-4 account & **** SWIFT on settings.update changes AND payload, while human settings:system:read keeps full values
    const beforeSet = empty();
    const afterSet = empty();
    (afterSet.settings as any).companyProfile = { name: '合成测试公司', bankAccount: '6222021098765432', swift: 'MOCKCNSHXXX' };
    const setRec = audit(beforeSet, afterSet, { type: 'settings.update', payload: { companyProfile: { bankAccount: '6222021098765432', swift: 'MOCKCNSHXXX' } } }, 'u-agent');
    const agentSetDetail = view(setRec, afterSet, agentActor);
    expect(JSON.stringify(agentSetDetail.changes)).not.toContain('6222021098765432');
    expect(JSON.stringify(agentSetDetail.changes)).not.toContain('MOCKCNSHXXX');
    expect(JSON.stringify(agentSetDetail.changes)).toContain('5432');
    expect(JSON.stringify(agentSetDetail.command.payload)).not.toContain('6222021098765432');
    expect(JSON.stringify(agentSetDetail.command.payload)).not.toContain('MOCKCNSHXXX');

    const humanSetDetail = view(setRec, afterSet, restrictedActor);
    expect(JSON.stringify(humanSetDetail.changes)).toContain('6222021098765432');
    expect(JSON.stringify(humanSetDetail.changes)).toContain('MOCKCNSHXXX');
  });

  it('W5-A Red Team: masks single-element seriesAddons/finishAddons/compositions overrides and quotation profit deltas without sensitive:profit', () => {
    const before = empty();
    (before.platform as any).fabricCostStandards = [{ id: 'fcs-1', version: 1, active: true, seriesAddons: [{ id: 'sa-1', name: '提花', feePerMeter: 2.1 }], finishAddons: [{ id: 'fa-1', name: '防水', feePerMeter: 1.3 }] }];
    (before.platform as any).fabricCostSnapshots = [{ id: 'snap-1', input: { compositions: [{ fiberKey: 'wool', pct: 100, overridePricePerKg: 95 }] } }];
    (before.market as any).quotations = [{ id: 'q-1', code: 'QT-1', lines: [{ id: 'l-1', price: 32, cost: 20, marginFloor: 15 }], costingSnapshots: [{ id: 'cs-1', unitCost: 20, targetPercent: 25, marginPercent: 22 }], approval: { details: [{ label: '金额', value: 'USD 3200' }, { label: '毛利率', value: '22%' }] } }];

    const after = structuredClone(before);
    (after.platform as any).fabricCostStandards[0].seriesAddons.push({ id: 'sa-2', name: '色织', feePerMeter: 3.9 });
    (after.platform as any).fabricCostSnapshots[0].input.compositions[0].overridePricePerKg = 118;
    (after.market as any).quotations[0].costingSnapshots[0].marginPercent = 29;
    (after.market as any).quotations[0].lines[0].marginFloor = 19;
    (after.market as any).quotations[0].approval.details.push({ label: '核算依据', value: '目标毛利率 29%' });

    const fabRec = audit(before, after, { type: 'platform.fabricCost.standard.save', payload: { id: 'fcs-1' } }, 'u-sales');
    const pricingReader = actor(['pricing:read', 'quotations:read', 'audit:read'], 'u-sales');
    const fabDetail = view(fabRec, after, pricingReader);
    expect(JSON.stringify(fabDetail.changes)).not.toMatch(/3\.9|118|29%|marginPercent|marginFloor|核算依据/);
    expect(JSON.stringify(fabDetail.changes)).toContain('色织');
  });
});
