import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { businessInputInstant } from '../runtime/businessClock';
import { visibleMistNotifications } from '../runtime/notificationPreferences';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';

const readAppFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

describe('Wave CU1 Frontend Hardening (CU1-01..CU1-10)', () => {
  it('CU1-01: AgentAuditHistory hoists React.useMemo above conditional early return', () => {
    const src = readAppFile('pages/AgentAuditHistory.tsx');
    const memoIdx = src.indexOf('const hiddenSections = React.useMemo');
    const earlyReturnIdx = src.indexOf('if(!w.workspace?.id)return');
    expect(memoIdx).toBeGreaterThan(-1);
    expect(earlyReturnIdx).toBeGreaterThan(-1);
    expect(memoIdx).toBeLessThan(earlyReturnIdx);
  });

  it('CU1-02: businessInputInstant rejects V8 calendar rollovers while preserving +08:00 naive semantics; ShipmentDepartureDialog uses parseStrictBusinessInstant', () => {
    expect(businessInputInstant('2027-02-28T10:00')).toBe('2027-02-28T02:00:00.000Z');
    expect(businessInputInstant('2027-02-28T10:00+08:00')).toBe('2027-02-28T02:00:00.000Z');
    expect(businessInputInstant('2027-02-28T02:00:00Z')).toBe('2027-02-28T02:00:00.000Z');
    expect(() => businessInputInstant('2027-02-30T10:00')).toThrow();
    expect(() => businessInputInstant('2027-04-31T08:30+08:00')).toThrow();
    expect(() => businessInputInstant('2027-13-01T00:00')).toThrow();
    expect(() => businessInputInstant('')).toThrow();

    const shipDialogSrc = readAppFile('pages/modules/ShipmentDepartureDialog.tsx');
    expect(shipDialogSrc).toContain('parseStrictBusinessInstant');
    expect(shipDialogSrc).not.toMatch(/Number\.isFinite\(Date\.parse\(departureInstant\)\)/);
  });

  it('CU1-03: Marketing / LeadPool / Seasons gate customer contact emails, wire riskPrivacy, and validate calendar dates & ranges', () => {
    const mktSrc = readAppFile('pages/modules/MarketingPage.tsx');
    expect(mktSrc).toContain('collectHiddenCounterpartyNames');
    expect(mktSrc).toContain('stripHiddenCounterpartyNames');
    expect(mktSrc).toContain('canReadCustomers');

    const poolSrc = readAppFile('pages/modules/LeadPool.tsx');
    expect(poolSrc).toContain('collectHiddenCounterpartyNames');
    expect(poolSrc).toContain('useOptionalMistSession');

    const modSrc = readAppFile('pages/modules/MarketingModulePage.tsx');
    expect(modSrc).toContain('collectHiddenCounterpartyNames');
    expect(modSrc).toContain('stripHiddenCounterpartyNames');
    expect(modSrc).toContain('isCalendarDay');
    expect(modSrc).toContain('customerLookbookBlocked');

    const seasonSrc = readAppFile('pages/modules/SeasonsPage.tsx');
    expect(seasonSrc).toContain('collectHiddenCounterpartyNames');
    expect(seasonSrc).toContain('replaceHiddenCounterpartyNames');
    expect(seasonSrc).toContain('isCalendarDay');
  });

  it('CU1-04: FabricCostingPanel wires riskPrivacy on snapshot detail, blocks supplier-bound standard edits without suppliers:read, and validates effectiveFrom & live supplier', () => {
    const src = readAppFile('pages/modules/FabricCostingPanel.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('replaceHiddenCounterpartyNames');
    expect(src).toContain('isStandardEditBlocked');
    expect(src).toContain('isCalendarDay(effectiveFrom)');
    expect(src).toContain('productionSupplierUnavailableReason');
    expect(src).toContain('supplierRelationArchivedReason');
    expect(src).toContain('relationHoldReason');
    expect(src).toContain('{canReadSuppliers && (');
  });

  it('CU1-05: CustomsPage, LetterOfCredits, and RebatePanel wire riskPrivacy + maskSupplierLocation, block hidden draft edits, and enforce live submit verification', () => {
    const customsSrc = readAppFile('pages/modules/CustomsPage.tsx');
    expect(customsSrc).toContain('collectHiddenCounterpartyNames');
    expect(customsSrc).toContain('maskSupplierLocation');
    expect(customsSrc).toContain('stripHiddenCounterpartyNames');
    expect(customsSrc).toContain('customsHasHiddenDraftText');
    expect(customsSrc).toContain('optionsOf: buildEligibleShipmentOptions');
    expect(customsSrc).toContain('liveEligibleShipments');

    const lcSrc = readAppFile('pages/modules/LetterOfCredits.tsx');
    expect(lcSrc).toContain('collectHiddenCounterpartyNames');
    expect(lcSrc).toContain('maskSupplierLocation');
    expect(lcSrc).toContain('stripHiddenCounterpartyNames');
    expect(lcSrc).toContain('hasHiddenLcText');

    const rebateSrc = readAppFile('pages/modules/RebatePanel.tsx');
    expect(rebateSrc).toContain('collectHiddenCounterpartyNames');
    expect(rebateSrc).toContain('replaceHiddenCounterpartyNames');
    expect(rebateSrc).toContain('isCalendarDay(effectiveFrom)');
    expect(rebateSrc).toContain('liveCandidateMap');
    expect(rebateSrc).toContain('liveAccessRef');
  });

  it('CU1-06: ProductsPage & ProductParts wire riskPrivacy, guard edits containing hidden counterparty text, and use live optionsOf + submit verification for fromVersion', () => {
    const prodSrc = readAppFile('pages/modules/ProductsPage.tsx');
    expect(prodSrc).toContain('collectHiddenCounterpartyNames');
    expect(prodSrc).toContain('stripHiddenCounterpartyNames');
    expect(prodSrc).toContain('productContainsHiddenText');
    expect(prodSrc).toContain('optionsOf: () => buildVersionOptions(liveWRef.current)');
    expect(prodSrc).toContain('getLiveEligibleVersions(liveW)');

    const partsSrc = readAppFile('pages/modules/ProductParts.tsx');
    expect(partsSrc).toContain('collectHiddenCounterpartyNames');
    expect(partsSrc).toContain('replaceHiddenCounterpartyNames');
    expect(partsSrc).toContain('maskDialogText(product.name)');
    expect(partsSrc).toContain('maskSourceText(terms.conditions)');
  });

  it('CU1-07: visibleMistNotifications strips hidden counterparty names and placeholders from searchText (no Search Oracle); NotificationsPage & ApprovalsPage use stripped search', () => {
    const fakeState = {
      customers: [{ id: 'c1', name: 'Nordic Secret Retail' }],
      orders: [],
      invoices: [],
      devs: [],
      versions: [],
      fabrics: [],
      productions: [],
      receipts: [],
      letterOfCredits: [],
      rfqs: [],
      market: { suppliers: [{ id: 's1', name: 'Hidden Textile Mill' }], relations: [], leads: [], products: [] },
      fulfillment: { shipments: [], purchases: [], qcTasks: [], samples: [], documents: [], packing: [], customs: [] },
      payables: { requests: [], bills: [], payments: [], settlements: [], plans: [], deductions: [], prepaymentMoves: [] },
      orderCosts: { expenses: [] },
      platform: { claims: [] },
      settings: { notifications: { qc: true, shipping: true, suggestions: true } },
      notifications: [
        {
          id: 'n-1',
          at: '2027-01-02T08:00:00Z',
          title: '订单 SO-9901 · Nordic Secret Retail 已隐藏',
          detail: '交期提醒 · Hidden Textile Mill 工厂进度更新',
          category: 'general',
          target: { view: 'orders', id: 'o-1' },
        },
      ],
    } as unknown as MistState;

    const list = visibleMistNotifications(fakeState, () => true, [], {
      canReadCustomers: false,
      canReadSuppliers: false,
    });
    expect(list).toHaveLength(1);
    expect(list[0].title).not.toContain('Nordic Secret Retail');
    expect(list[0].detail).not.toContain('Hidden Textile Mill');
    expect(list[0].searchText).toBeDefined();
    expect(list[0].searchText).toContain('SO-9901');
    expect(list[0].searchText).not.toContain('Nordic Secret Retail');
    expect(list[0].searchText).not.toContain('Hidden Textile Mill');
    expect(list[0].searchText).not.toContain('已隐藏');
    expect(list[0].searchText).not.toMatch(/\bHidden\b/i);

    const notifPageSrc = readAppFile('pages/NotificationsPage.tsx');
    expect(notifPageSrc).toContain('n.searchText');

    const approvalsSrc = readAppFile('pages/ApprovalsPage.tsx');
    expect(approvalsSrc).toContain('stripHiddenCounterpartyNames');
    expect(approvalsSrc).toContain('stripApprovalSearch');
  });

  it('CU1-08: ProductionIntakeEditor validates calendar day <= businessToday and re-verifies live branch/order state on save', () => {
    const src = readAppFile('pages/ProductionIntakeEditor.tsx');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('businessToday');
    expect(src).toContain('liveWorkspaceRef');
    expect(src).toContain('liveUserIdRef');
  });

  it('CU1-09: PlatformReports validates calendar from/to and strict YYYY-MM fxMonth before export', () => {
    const src = readAppFile('pages/modules/PlatformReports.tsx');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('badFrom');
    expect(src).toContain('badTo');
    expect(src).toContain('badFxMonth');
    expect(src).toContain('invalidBannerTitle');
  });

  it('CU1-10: OrderListPage strips hidden counterparty names from search and masks line.style & season', () => {
    const src = readAppFile('pages/OrderListPage.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('stripHiddenCounterpartyNames');
    expect(src).toContain('maskOrderListText(line.style)');
    expect(src).toContain('maskOrderListText(order.season)');
  });

  it('CU1 Part A Polish (A-1..A-8): Marketing/Seasons/FabricCosting/Customs/LC/ProductParts/ProductionIntake close remaining leak & stale-guard gaps', () => {
    const modSrc = readAppFile('pages/modules/MarketingModulePage.tsx');
    expect(modSrc).toContain('leadRecordContainsHidden');
    expect(modSrc).toContain('campaignContainsHidden');
    expect(modSrc).toContain('lookbookContainsHidden');
    expect(modSrc).toContain('name: `${maskLookbookText(row.name)}.pdf`');

    const mktSrc = readAppFile('pages/modules/MarketingPage.tsx');
    expect(mktSrc).toContain('campaignContainsHidden');

    const seasonSrc = readAppFile('pages/modules/SeasonsPage.tsx');
    expect(seasonSrc).toContain('seasonContainsHidden');
    expect(seasonSrc).toContain('trendContainsHidden');
    expect(seasonSrc).toContain('showContainsHidden');
    expect(seasonSrc).toContain('showLeadContainsHidden');
    expect(seasonSrc).toContain('maskText={maskSeasonText}');

    const fcSrc = readAppFile('pages/modules/FabricCostingPanel.tsx');
    expect(fcSrc).toContain('snapshotFormContainsHidden');
    expect(fcSrc).toContain('materialContainsHidden');
    expect(fcSrc).toContain('maskStdText(matDeleteTarget.name)');
    expect(fcSrc).toContain('!canReadFabricCost || preview.result.costBreakdownMasked');

    const customsSrc = readAppFile('pages/modules/CustomsPage.tsx');
    expect(customsSrc).toContain('hasHiddenText(c.broker) || hasHiddenText(c.declarationNo)');
    expect(customsSrc).toContain('liveHideDeclNo');

    const lcSrc = readAppFile('pages/modules/LetterOfCredits.tsx');
    expect(lcSrc).toContain('liveDocsHidden');
    expect(lcSrc).toContain('liveHideDiscrepancies');

    const partsSrc = readAppFile('pages/modules/ProductParts.tsx');
    expect(partsSrc).toContain('sourceHasHiddenConditions');
    expect(partsSrc).toContain('isCalendarDay(quoteDate)');
    expect(partsSrc).toContain('name: maskSourceText(file.name)');

    const prodIntakeSrc = readAppFile('pages/ProductionIntakeEditor.tsx');
    expect(prodIntakeSrc).toContain('collectHiddenCounterpartyNames');
    expect(prodIntakeSrc).toContain('label={maskFileName(file.name)}');
  });
});
