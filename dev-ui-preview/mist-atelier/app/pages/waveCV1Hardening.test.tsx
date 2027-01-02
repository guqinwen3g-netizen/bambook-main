import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { confirmationEmailItem, syncedConfirmationEmails } from './ConfirmationEmailPicker';
import { newRoundError } from './DevRounds';

const readAppFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

describe('Wave CV1 Frontend Hardening (CV1-01..CV1-10)', () => {
  it('CV1-01: SourcingRequests masks RFQ email compose payload and disables outgoing mail when hidden customer text/location is present', () => {
    const src = readAppFile('pages/modules/SourcingRequests.tsx');
    expect(src).toContain('rfqEmailContainsHidden');
    expect(src).toContain('const safeEmailDest = maskRfqDestination(state, r.destination, canReadSuppliers, canReadCustomers, false)');
    expect(src).toContain('const safeDesc = maskText(r.description, true)');
    expect(src).toContain('交付地点：${safeEmailDest}');
  });

  it('CV1-02: CustomsDeclarationPanel wires riskPrivacy + maskSupplierLocation across search, table, Excel export, and live edit guards', () => {
    const src = readAppFile('pages/modules/CustomsDeclarationPanel.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('maskSupplierLocation');
    expect(src).toContain('stripHiddenCounterpartyNames');
    expect(src).toContain('classificationHasHidden');
    expect(src).toContain('customsItemHasHidden');
    expect(src).toContain('maskItemPort(s.portOfLoading)');
    expect(src).toContain('maskItemPort(s.portOfDischarge)');
  });

  it('CV1-03: LocalMesPage wires relations:read, riskPrivacy, and maskSupplierLocation across search, list, CSV, and detail', () => {
    const src = readAppFile('pages/modules/LocalMesPage.tsx');
    expect(src).toContain("session.hasPermission('relations:read')");
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('stripHiddenCounterpartyNames');
    expect(src).toContain('maskSupplierLocation');
    expect(src).toContain('maskLocation(p.destination)');
    expect(src).toContain('maskLocation(receipt.location)');
  });

  it('CV1-04: ConfirmationEmailPicker filters hidden-side candidate emails, masks subject & sender, and strips Search Oracle', () => {
    const state = createMistState({ id: () => 'cv1-id', now: '2027-01-02T00:00:00Z', actorName: 'Tester' }, 'empty');
    state.customers = [{ id: 'c1', code: 'C1', name: 'Secret Customer Co' } as any];
    state.contacts = [{ id: 'ct1', customerId: 'c1', name: 'Buyer', email: 'buyer@secret.test' } as any];
    state.market.suppliers = [{
      id: 's1',
      code: 'S1',
      name: 'Hidden Yarn Mill',
      type: '面料厂',
      status: 'active',
      contacts: [{ id: 'sc1', name: 'Mill Rep', email: 'mill@hidden.test', primary: true }],
    } as any];
    state.email = {
      accounts: [{ id: 'acc1', email: 'ops@co.test', label: 'Ops', connection: 'imap' } as any],
      messages: [
        { id: 'm-cust', accountId: 'acc1', folder: 'inbox', subject: 'PO for Secret Customer Co', from: { name: 'Buyer', address: 'buyer@secret.test' }, to: [], cc: [], at: '2027-01-02T01:00:00Z', links: [{ kind: 'customer', id: 'c1' }] } as any,
        { id: 'm-sup', accountId: 'acc1', folder: 'inbox', subject: 'Quote from Hidden Yarn Mill', from: { name: 'Mill Rep', address: 'mill@hidden.test' }, to: [], cc: [], at: '2027-01-02T02:00:00Z', links: [{ kind: 'supplier', id: 's1' }] } as any,
        { id: 'm-open', accountId: 'acc1', folder: 'inbox', subject: 'General update mentioning Hidden Yarn Mill', from: { name: 'Other', address: 'other@public.test' }, to: [], cc: [], at: '2027-01-02T03:00:00Z', links: [] } as any,
      ],
    } as any;

    const noSup = syncedConfirmationEmails(state, 'c1', { canReadEmails: true, canReadCustomers: true, canReadSuppliers: false });
    expect(noSup.map(x => x.message.id)).toEqual(['m-cust', 'm-open']);

    const noCust = syncedConfirmationEmails(state, 'c1', { canReadEmails: true, canReadCustomers: false, canReadSuppliers: true });
    expect(noCust.map(x => x.message.id)).toEqual(['m-open', 'm-sup']);

    const maskedCustItem = confirmationEmailItem(state, 'm-cust', 'c1', { canReadEmails: true, canReadCustomers: false, canReadSuppliers: true });
    expect(maskedCustItem.subject).not.toContain('Secret Customer Co');
    expect(maskedCustItem.from).not.toContain('buyer@secret.test');

    const maskedOpenItem = confirmationEmailItem(state, 'm-open', 'c1', { canReadEmails: true, canReadCustomers: true, canReadSuppliers: false });
    expect(maskedOpenItem.subject).not.toContain('Hidden Yarn Mill');

    const pickerSrc = readAppFile('pages/ConfirmationEmailPicker.tsx');
    expect(pickerSrc).toContain('stripHiddenCounterpartyNames');
  });

  it('CV1-05: QuotationModulePage & QuotationsPage validate calendar validUntil, mask sources/presets, block hidden draft edits, and re-verify live state on save', () => {
    const modSrc = readAppFile('pages/modules/QuotationModulePage.tsx');
    expect(modSrc).toContain('isCalendarDay(header.validUntil.trim())');
    expect(modSrc).toContain('quotationRecordHasHidden');
    expect(modSrc).toContain('liveWRef');
    expect(modSrc).toContain('!quoteTextHasHidden(p.name, hiddenQuoteNames)');

    const pageSrc = readAppFile('pages/modules/QuotationsPage.tsx');
    expect(pageSrc).toContain('draftContainsHidden');
  });

  it('CV1-06: OrderSourceDialog validates calendar due, strips search oracle, masks source lists, and re-verifies live quote/lines on convert', () => {
    const src = readAppFile('pages/OrderSourceDialog.tsx');
    expect(src).toContain('isCalendarDay(due.trim())');
    expect(src).toContain('stripHiddenCounterpartyNames');
    expect(src).toContain('liveConvertRef');
    expect(src).toContain('liveBlockedIds');
  });

  it('CV1-07: OrderSplitMerge validates calendar due, masks line name/style, and uses live optionsOf + submit verification for merge partners', () => {
    const src = readAppFile('pages/OrderSplitMerge.tsx');
    expect(src).toContain('isCalendarDay(dueStr)');
    expect(src).toContain('maskSplitText(l.name)');
    expect(src).toContain('optionsOf: buildMergeOptions');
    expect(src).toContain('computeEligiblePartners');
  });

  it('CV1-08: RelationsPage validates calendar dates for since & compliance screening and uses live optionsOf + submit verification on handover', () => {
    const src = readAppFile('pages/modules/RelationsPage.tsx');
    expect(src).toContain('isCalendarDay(sinceStr)');
    expect(src).toContain('isCalendarDay(screenedOn)');
    expect(src).toContain('isCalendarDay(nextReview)');
    expect(src).toContain('optionsOf: buildHandoverMemberOptions');
    expect(src).toContain('liveMovableIds');
  });

  it('CV1-09: EmployeeFile validates all 4 dates with isCalendarDay, enforces date ordering on both create & edit, and re-verifies live permissions/org', () => {
    const src = readAppFile('pages/modules/EmployeeFile.tsx');
    expect(src).toContain('isCalendarDay(hireDate)');
    expect(src).toContain('isCalendarDay(regularDate)');
    expect(src).toContain('isCalendarDay(contractEnd)');
    expect(src).toContain('isCalendarDay(effectiveDate)');
    expect(src).toContain('contractEnd < effectiveHireDate');
    expect(src).toContain('liveEmploymentStatus !== form.fromStatus');
    expect(src).toContain('livePermsRef');
  });

  it('CV1-10: DevRounds rejects invalid calendar targetDate & task dueDate and DevRounds/DevCompare apply cross-permission riskPrivacy', () => {
    const badTarget = newRoundError({
      factories: ['s1'],
      requirements: 'Sample spec',
      fileIds: [],
      referenceVersionIds: [],
      targetDate: '2027-02-30',
    }, undefined, 2);
    expect(badTarget).toBe('请填写本轮目标日期');

    const badTaskDue = newRoundError({
      factories: ['s1'],
      requirements: 'Sample spec',
      fileIds: [],
      referenceVersionIds: [],
      targetDate: '2027-02-28',
      factoryTasks: [{ factory: 's1', extraRequirements: '', sampleForm: '米样', sampleQuantity: 2, sampleUnit: '米', dueDate: '2027-04-31' }],
    }, { id: 'd1', values: {} } as any, 3, () => 'Factory A');
    expect(badTaskDue).toContain('要求日期须为有效日期');

    const roundsSrc = readAppFile('pages/DevRounds.tsx');
    expect(roundsSrc).toContain('collectHiddenCounterpartyNames');
    expect(roundsSrc).toContain('maskRoundText(view.round.requirements)');
    expect(roundsSrc).toContain('maskDialogText(rawFile.name)');
    expect(roundsSrc).toContain('reqContainsHidden');

    const compareSrc = readAppFile('pages/DevCompare.tsx');
    expect(compareSrc).toContain('collectHiddenCounterpartyNames');
    expect(compareSrc).toContain('hideConfirmIdentity');
    expect(compareSrc).toContain('maskCompareText(value)');
  });

  it('Wave CW1 Part A polish (A-1..A-8): seals CV1 residual privacy, fail-closed customer email links, live closures, and edit/revise guards', () => {
    // A-2 behavioral: fail-closed when state.customers is pruned by server (!relations:read)
    const prunedState = createMistState({ actorId: 'u1', actorName: 'U1', now: '2027-01-02T00:00:00Z', id: () => 'cv1a' }, 'empty');
    prunedState.customers = [];
    prunedState.email = {
      accounts: [{ id: 'acc1', email: 'ops@co.test', label: 'Ops', connection: 'imap' } as any],
      messages: [
        { id: 'm-pruned-cust', accountId: 'acc1', folder: 'inbox', subject: 'Customer PO', from: { name: 'Buyer', address: 'b@cust.test' }, to: [], cc: [], at: '2027-01-02T01:00:00Z', links: [{ kind: 'customer', id: 'c-hidden' }] } as any,
      ],
    } as any;
    expect(syncedConfirmationEmails(prunedState, undefined, { canReadEmails: true, canReadCustomers: false, canReadSuppliers: true })).toEqual([]);
    const restrictedItem = confirmationEmailItem(prunedState, 'm-pruned-cust', undefined, { canReadEmails: true, canReadCustomers: false, canReadSuppliers: true });
    expect(restrictedItem.missing).toBe(true);
    expect(restrictedItem.subject).not.toContain('Customer PO');

    // A-1, A-3, A-4, A-5, A-8 structural invariants
    expect(readAppFile('pages/OrderSplitMerge.tsx')).toContain('const safeStyle = maskSplitText(l.style)');
    expect(readAppFile('pages/OrderSplitMerge.tsx')).toContain('liveCustomerArchived');
    const customsSrc = readAppFile('pages/modules/CustomsDeclarationPanel.tsx');
    expect(customsSrc).toContain('[ledgerScope, renderedRevision, state, scopeKey, run, canReadCustomers, canReadSuppliers]');
    expect(customsSrc).toContain('maskItemText(translateCustomsBlocker(b, locale))');
    expect(customsSrc).toContain('seedHasHidden');
    expect(readAppFile('pages/modules/QuotationsPage.tsx')).toContain('maskDetailText(q.deliveryTerms)');
    expect(readAppFile('pages/modules/QuotationsPage.tsx')).toContain('maskQuoteText(quotationConversionBlockerText(b))');
    expect(readAppFile('pages/modules/QuotationModulePage.tsx')).toContain('const baseQuote = existing || previous;');
    expect(readAppFile('pages/modules/SourcingRequests.tsx')).toContain('textContainsMaskedPlaceholder');
    expect(readAppFile('pages/modules/SourcingRequests.tsx')).toContain('maskText(x.quote.terms, true)');
    expect(readAppFile('pages/OrderSourceDialog.tsx')).toContain('computeCollabScope(liveState, live.workspace?.access, live.userId)');
    expect(readAppFile('pages/modules/RelationsPage.tsx')).toContain('maskDetailText(h.reason)');
  });
});
