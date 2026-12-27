// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSetting } from './LanguageSetting';
import { AssistantDrawer, MeasurementTable, MistRoot } from './index';
import { readDevice, writeDevice } from '../../dev-ui-preview/mist-atelier/app/runtime/devicePreferences';
import { ActionBar } from '../../dev-ui-preview/mist-atelier/app/pages/modules/pageKit';
import { APPROVAL_KIND_LABEL } from '../../dev-ui-preview/mist-atelier/app/pages/ApprovalsPage';
import { pricingParamsText } from '../../server/src/shared/mistPricingParams';
import { ensureEnglishCatalogue, interfaceLocale, localizedPageTitle, setInterfaceLanguage, ui, uiText, uiUnit, useInterfaceLanguage } from '../../services/interfaceLanguage';
import { CHARGE_UNITS, CUSTOMS_UNITS, UNITS, localizedUnitOptions } from '../../dev-ui-preview/mist-atelier/app/runtime/tradeOptions';
import english from '../../services/locales/en-US.json';
import { auditEnglish } from '../../services/locales/en-US-audit';
import { connectionEnglish } from '../../services/locales/en-US-connections';
import { mailReceivingEnglish } from '../../services/locales/en-US-mail-receiving';
import { sampleCustodyEnglish } from '../../services/locales/en-US-sample-custody';
import { dialogsW111English } from '../../services/locales/en-US-dialogs-w111';
import { getEnglishBundle, TEMPLATE_ONLY_PATTERN_KEYS } from '../../services/locales/en-US-bundle';
import { opsW118English } from '../../services/locales/en-US-ops-w118';
import { reviewedEnglish } from '../../services/locales/en-US-reviewed';
import { RISK_STATE_LABEL, RISK_ACTION_LABEL } from '../../server/src/shared/mistRisk';
import { BAMBOOK_BRAND } from '../../server/src/shared/brand';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
function Example() {
  useInterfaceLanguage();
  const [draft, setDraft] = React.useState('雾织贸易 · Original customer wording');
  return <><LanguageSetting /><h1>{uiText('订单管理')}</h1><input aria-label="Business name" value={draft} onChange={e => setDraft(e.target.value)} /><span>{draft}</span></>;
}
function mount() { host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(() => root.render(<Example />)); }
function choose(value: string) { act(() => { const select = host.querySelector('select')!; select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); }); }
beforeEach(() => { localStorage.clear(); });
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); localStorage.clear(); vi.restoreAllMocks(); });

describe('device-local interface language', () => {
  it('translates a numbered bank discrepancy alert without assigning a decision owner', () => {
    writeDevice('locale', 'en-US');
    expect(uiText('第 2 次交单有不符点')).toBe('Presentation 2 has discrepancies');
    writeDevice('locale', 'zh-CN');
    expect(uiText('第 2 次交单有不符点')).toBe('第 2 次交单有不符点');
  });
  it('preserves all interpolation slots in the English catalogue', () => {
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
    for (const [source, translated] of Object.entries({ ...english, ...reviewedEnglish })) {
      expect(slots(translated), source).toEqual(slots(source));
    }
  });
  it('defaults to Chinese independently of the device language and rejects malformed preferences', () => {
    expect(interfaceLocale()).toBe('zh-CN');
    for (const raw of ['"de-DE"', 'true', '{', 'null']) {
      localStorage.setItem('bambook.device.locale', raw);
      expect(readDevice('locale')).toBe('zh-CN');
    }
    mount(); expect(host.querySelector('h1')?.textContent).toBe('订单管理');
  });
  it('switches immediately, persists on remount, preserves input, and never calls the server', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    const input = host.querySelector('input')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Customer 订单管理'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    choose('en-US');
    expect(host.querySelector('h1')?.textContent).toBe('Orders');
    expect(host.textContent).toContain('Interface language');
    expect(input.value).toBe('Customer 订单管理');
    expect(document.documentElement.lang).toBe('en-US');
    expect(localStorage.getItem('bambook.device.locale')).toBe('"en-US"');
    expect(fetch).not.toHaveBeenCalled();
    act(() => root.unmount()); host.remove(); mount();
    expect(host.querySelector('h1')?.textContent).toBe('Orders');
    choose('zh-CN'); expect(host.querySelector('h1')?.textContent).toBe('订单管理');
    expect(document.documentElement.lang).toBe('zh-CN');
  });
  it('updates another open tab from the storage event', () => {
    mount();
    act(() => { localStorage.setItem('bambook.device.locale', '"en-US"'); window.dispatchEvent(new StorageEvent('storage', { key: 'bambook.device.locale', newValue: '"en-US"' })); });
    expect(host.querySelector('h1')?.textContent).toBe('Orders');
  });
  it('offers device language first and resolves it without saving a company preference', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB']);
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    expect([...host.querySelectorAll('option')].map(option => option.value)).toEqual(['system', 'zh-CN', 'en-US']);
    choose('system');
    expect(readDevice('locale')).toBe('system');
    expect(interfaceLocale()).toBe('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(host.querySelector('h1')?.textContent).toBe('Orders');
    expect(localStorage.getItem('bambook.device.locale')).toBe('"system"');
    expect(fetch).not.toHaveBeenCalled();
    act(() => root.unmount()); host.remove(); mount();
    expect(host.querySelector('h1')?.textContent).toBe('Orders');
  });
  it('follows device language changes while preserving an explicit choice', () => {
    const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB']);
    mount(); choose('system');
    languages.mockReturnValue(['zh-TW', 'en-US']);
    act(() => window.dispatchEvent(new Event('languagechange')));
    expect(interfaceLocale()).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(host.querySelector('h1')?.textContent).toBe('订单管理');
    choose('en-US');
    act(() => window.dispatchEvent(new Event('languagechange')));
    expect(host.querySelector('h1')?.textContent).toBe('Orders');
    expect(interfaceLocale()).toBe('en-US');
  });
  it('uses English for unsupported device languages and the browser language when the list is empty', () => {
    const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr-FR']);
    writeDevice('locale', 'system');
    expect(interfaceLocale()).toBe('en-US');
    languages.mockReturnValue([]);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
    expect(interfaceLocale()).toBe('zh-CN');
  });
  it('keeps a session preference when browser storage is unavailable', () => {
    mount(); const setter = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('disabled'); });
    choose('en-US'); expect(host.querySelector('h1')?.textContent).toBe('Orders');
    setter.mockRestore(); act(() => writeDevice('locale', 'zh-CN'));
  });
  it('translates page titles and leaves unknown text and interpolation values intact', () => {
    writeDevice('locale', 'en-US');
    expect(localizedPageTitle('Bambook · 订单管理')).toBe('Bambook · Orders');
    expect(uiText('雾织贸易')).toBe('雾织贸易');
    expect(uiText('  订单管理  ')).toBe('  Orders  ');
    expect(ui`Company ${'雾织贸易'} / ${'订单管理'}`).toBe('Company 雾织贸易 / 订单管理');
  });
});

it('adapts new trading and handover copy while preserving record names and leaving the server untouched',()=>{
 const fetch=vi.spyOn(globalThis,'fetch');writeDevice('locale','en-US');for(const [source,expected] of [['客户往来已冻结','Customer on hold'],['解冻往来','Restore trading'],['未排数量','Unscheduled quantity'],['未开始','Not started'],['未检验','Not inspected'],['未出运','Not shipped'],['取消已退回','Cancellation declined'],['接手客户','Customer handover']])expect(uiText(source)).toBe(expected);
 expect(ui`${'Maison Lune'} · 当前负责人 ${'林澈'}`).toBe('Maison Lune · Current owner: 林澈');expect(uiText('Maison Lune · 暂停新报价和订单，出运须逐票批准。')).toBe('Maison Lune · New quotes and orders are paused; each shipment requires approval.');expect(uiText('在手业务 → 林澈')).toBe('Business handover → 林澈');expect(fetch).not.toHaveBeenCalled();writeDevice('locale','zh-CN');expect(uiText('客户往来已冻结')).toBe('客户往来已冻结');
});

it('translates order readiness labels, quantity summaries and receipts without changing the local Chinese default',()=>{
 writeDevice('locale','en-US');for(const [key,value] of [['草稿待补齐','Draft'],['作废订单','Void order'],['待核对','Pending review'],['拟发范围确认','Shipment scope confirmed'],['收货与贸易条款确认','Consignee and trade terms confirmed'],['收款条件核对','Payment terms checked']])expect(uiText(key)).toBe(value);expect(uiText('2 色 × 3 码')).toBe('2 colours × 3 sizes');expect(uiText('溢装 +0% / 短装 −0%')).toBe('Over +0% / short −0%');expect(uiText('已收 0%')).toBe('Received 0%');writeDevice('locale','zh-CN');expect(interfaceLocale()).toBe('zh-CN');
});

it('translates department appointments and stale-head recovery while preserving the department name',()=>{
 writeDevice('locale','en-US');expect(uiText('部门负责人')).toBe('Department head');expect(ui`负责人来自${'面料一部'}`).toBe('Head belongs to 面料一部');expect(ui`${'林一'}（已不可用）`).toBe('林一 (unavailable)');expect(uiText('部门负责人已更新，请重新打开后核对。')).toBe('The department head has changed. Reopen the department and review it.');writeDevice('locale','zh-CN');expect(ui`负责人来自${'面料一部'}`).toBe('负责人来自面料一部');
});
it('translates the retained main assignment fact without exposing technical source fields',()=>{
 writeDevice('locale','en-US');expect(uiText('原主单待审保留原指派')).toBe('Existing main reviews keep their assigned reviewers');expect(uiText('原订单审批归属不可核验，请联系管理员')).toBe('The submitted order review source cannot be verified. Contact an administrator.');expect(uiText('申请人的部门归属不可核验，请联系管理员')).toBe('The requester’s department cannot be verified. Contact an administrator.');writeDevice('locale','zh-CN');expect(uiText('原主单待审保留原指派')).toBe('原主单待审保留原指派');
});

it('covers live-audit and recent module additions in English without Chinese remnants', () => {
  try {
    writeDevice('locale', 'en-US');
    const samples: Array<[string, string]> = [
      ['关联邮件 · 3', 'Linked emails · 3'],
      ['暂无关联邮件', 'No linked emails'],
      ['已发', 'Sent'],
      ['未找到匹配结果', 'No matching results'],
      ['非现金冲减', 'Non-cash adjustments'],
      ['结汇转入', 'FX settlement in'],
      ['结汇转出', 'FX settlement out'],
      ['报表频率', 'Report frequency'],
      ['本期', 'This period'],
      ['订单创建日', 'Order creation date'],
      ['出运离港日', 'Shipment departure date'],
      ['开票日', 'Invoice date'],
      ['全部小组', 'All teams'],
      ['内部加价比例', 'Internal markup rate'],
      ['已提交订单变更审批', 'Order change submitted for approval'],
      ['已提交订单主单审批', 'Order submitted for approval'],
      ['查看出运', 'View shipment'],
      ['待核对账期', 'Terms to verify'],
      ['净流入', 'Net cash flow'],
      ['退税到账', 'Tax refund received'],
      ['彻底删除 5 封', 'Delete 5 permanently'],
      ['80% 羊毛 20% 羊绒', '80% Wool 20% Cashmere'],
    ];
    for (const [zh, en] of samples) {
      expect(uiText(zh), zh).toBe(en);
    }
  } finally {
    writeDevice('locale', 'zh-CN');
  }
});

describe('Wave 21 i18n zero-mix closure', () => {
  it('has zero duplicate direct property keys in en-US-reviewed.ts (TS AST check)', () => {
    const file = path.resolve(process.cwd(), 'services/locales/en-US-reviewed.ts');
    const source = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const seen = new Map<string, number>();
    const duplicates: Array<{ key: string; firstLine: number; duplicateLine: number }> = [];
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
          if (ts.isPropertyAssignment(prop)) {
            const key =
              ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)
                ? prop.name.text
                : ts.isIdentifier(prop.name)
                  ? prop.name.text
                  : prop.name.getText(sf);
            const line = sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1;
            const firstLine = seen.get(key);
            if (firstLine !== undefined) duplicates.push({ key, firstLine, duplicateLine: line });
            else seen.set(key, line);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(duplicates).toEqual([]);
    expect(seen.size).toBeGreaterThan(4000);
  });

  it('translates Wave 17-20 static copy and interpolation templates with zero Chinese remnants in en-US', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    try {
      writeDevice('locale', 'en-US');
      const staticSamples: Array<[string, string]> = [
        ['本周暂无出运', 'No shipments this week'],
        ['按离港日统计', 'By departure date'],
        ['全部成员', 'All members'],
        ['切换工作表', 'Switch sheet'],
        ['工作表切换失败', 'Failed to switch sheet'],
        ['选择填好的 Excel（.xlsx / .xls）或 CSV 文件。', 'Select the completed Excel (.xlsx / .xls) or CSV file.'],
        ['登记改单', 'Record amendment'],
        ['登记退关', 'Record withdrawal'],
        ['补充附件', 'Add attachments'],
        ['改单', 'Amendment'],
        ['退关', 'Withdrawal'],
        ['退税台账.csv', 'export-rebate-ledger.csv'],
        ['报关台账', 'customs-ledger'],
        ['放行状态', 'Release status'],
        ['收汇状态', 'Collection status'],
        ['退税状态', 'Rebate status'],
        ['应退金额', 'Rebate amount'],
        ['资料齐备', 'Docs ready'],
        ['HS编码', 'HS code'],
        ['成交方式', 'Incoterm'],
        ['已申报', 'Declared'],
        ['已申报 · 待审核', 'Filed · Pending review'],
        ['已核准 · 待到账', 'Approved · Pending receipt'],
        ['已到账结清', 'Received & settled'],
        ['具备编辑条件；保存时服务器复核', 'Editable; verified by server on save'],
        ['服务器配置已保存', 'Server configuration saved'],
        ['没有办理此项财务动作的权限。', 'No permission for this finance action.'],
        ['付款申请已提交，等待主管审批', 'Payment request submitted for approval'],
        ['国家 / 城市', 'Country / City'],
        ['最近下单', 'Last order'],
        ['合同资料已保存', 'Contract details saved'],
        ['需确认先锋样（放行大货）', 'Pilot sample approval required (releases bulk)'],
        ['主单批准后核对', 'Verify after order approval'],
        ['对账单文件读取失败', 'Failed to load statement file'],
        ['助手没有返回可核对的结果', 'Assistant returned no verifiable result'],
        ['出运已离港或已取消，报关记录不能再修改', 'Shipment departed or cancelled; customs record is locked'],
        ['还没有面料报关记录', 'No fabric customs records yet'],
        ['还没有成衣报关记录', 'No garment customs records yet'],
        ['“当前”两列是存档时的状态。', '"Current" columns reflect the archived snapshot.'],
        ['“当前”两列是此刻的状态，不是当周历史值。', '"Current" columns reflect live status, not historical weekly totals.'],
        ['发出督办', 'Send nudge'],
        ['全部成员（管理业务线：成衣）', 'All members (manages Garment)'],
      ];
      for (const [zh, expected] of staticSamples) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateSamples: Array<[string, string]> = [
        [ui`工作表：${'Sheet1'}`, 'Sheet: Sheet1'],
        [ui`已自动跳过 ${3} 行合计/小计行`, 'Auto-skipped 3 total/subtotal rows'],
        [ui`未找到工作表「${'Summary'}」`, 'Sheet "Summary" not found'],
        [ui`${'Unit price'}「${'$100¥'}」包含冲突货币标识`, 'Unit price "$100¥" contains conflicting currency symbols'],
        [ui`已配 ${2} 张`, '2 matched'],
        [ui`可配 ${4} 张`, '4 available'],
        [ui`预计 ${'13,000.00'} CNY`, 'Est. 13,000.00 CNY'],
        [ui`${2} 票 · ${'100 pcs'}`, '2 shipments · 100 pcs'],
        [ui`全部成员（你管理${'Garment'}业务线）`, 'All members (you manage Garment)'],
        [ui`管理 ${'Garment · Fabric'}`, 'Manages Garment · Fabric'],
        [ui` 等 ${3} 项`, ' (3 total)'],
        [ui`（逾期 ${2}）`, ' (overdue 2)'],
        [ui`${uiText('需关注')} · 客户 ${3} · 在手订单 ${2}`, `${uiText('需关注')} · 3 customers · 2 open orders`],
        [`Alice${uiText('（本人）')}`, `Alice${uiText('（本人）')}`],
        [`ACME Corp · ${uiText('海运')} → Hamburg`, `ACME Corp · ${uiText('海运')} → Hamburg`],
        [ui`已存档 · ${uiText('全部成员')}`, 'Archived · All members'],
        [uiText('服务器版本 5'), 'Server version 5'],
        [uiText('2 个订单已过交期'), '2 overdue orders'],
        [uiText('1 张发票逾期超过 30 天'), '1 invoices >30 days overdue'],
        [uiText('2 个订单 7 天内到期'), '2 orders due within 7 days'],
        [uiText('2 个客户超过 60 天未跟进'), '2 customers idle >60 days'],
      ];
      for (const [actual, expected] of templateSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
      }
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('translates ActionBar disabled reasons alongside tooltips in en-US while keeping zh-CN intact', () => {
    const reason = '出运已离港或已取消，报关记录不能再修改';
    const renderBar = () => {
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      act(() => root.render(<ActionBar actions={[{ label: '登记海关放行', onClick: () => {}, reason }]} />));
    };
    try {
      writeDevice('locale', 'en-US');
      renderBar();
      const btn = host.querySelector('button')!;
      const note = host.querySelector('[data-action-reasons]')!;
      expect(btn.getAttribute('title')).toBe('Shipment departed or cancelled; customs record is locked');
      expect(note.textContent).toBe(`${uiText('登记海关放行')}: Shipment departed or cancelled; customs record is locked`);
      expect(/[\u4e00-\u9fff]/.test(note.textContent || '')).toBe(false);

      act(() => root.unmount());
      host.remove();
      writeDevice('locale', 'zh-CN');
      renderBar();
      expect(host.querySelector('[data-action-reasons]')?.textContent).toBe(`登记海关放行：${reason}`);
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });
});

describe('Wave 22 i18n zero-mix closure', () => {
  it('translates all 12 Wave 22 static labels and {0}/{1} interpolation errors with zero Chinese remnants in en-US', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    try {
      writeDevice('locale', 'en-US');
      const staticSamples: Array<[string, string]> = [
        ['仓库仍有在途调拨单，不能停用', 'This warehouse has in-transit transfers and cannot be disabled'],
        ['仓库仍有在途调拨单，不能变更保管单位', 'The custodian cannot change while transfers are in transit'],
        ['到账币种与信用证不同', 'Receipt currency differs from the L/C currency'],
        ['调出位置', 'Source location'],
        ['调入仓库', 'Destination warehouse'],
        ['调入库位', 'Destination location'],
        ['承运 / 经手', 'Carrier / handler'],
        ['调拨依据', 'Transfer basis'],
      ];
      for (const [zh, expected] of staticSamples) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateSamples: Array<[string, string]> = [
        [
          uiText('该到账已关联本信用证第 2 次交单，不能重复关联'),
          'This receipt is already linked to Presentation 2 of this L/C and cannot be linked again',
        ],
        [
          ui`该到账已关联本信用证第 ${2} 次交单，不能重复关联`,
          'This receipt is already linked to Presentation 2 of this L/C and cannot be linked again',
        ],
        [
          uiText('该到账已关联信用证 LC-2026-001 第 3 次交单，不能重复关联'),
          'This receipt is already linked to L/C LC-2026-001 Presentation 3 and cannot be linked again',
        ],
        [
          ui`该到账已关联信用证 ${'LC-2026-001'} 第 ${3} 次交单，不能重复关联`,
          'This receipt is already linked to L/C LC-2026-001 Presentation 3 and cannot be linked again',
        ],
        [
          uiText('该到账已关联信用证 LC-2026-001 第 1 次交单，不能用于工厂补偿'),
          'This receipt is already linked to L/C LC-2026-001 Presentation 1 and cannot be used for factory compensation',
        ],
        [
          ui`该到账已关联信用证 ${'LC-2026-001'} 第 ${1} 次交单，不能用于工厂补偿`,
          'This receipt is already linked to L/C LC-2026-001 Presentation 1 and cannot be used for factory compensation',
        ],
        [
          uiText('该到账流水已关联信用证 LC-2026-001 第 1 次交单，不能用于出口退税到账'),
          'This receipt is already linked to L/C LC-2026-001 Presentation 1 and cannot be used for export tax rebate settlement',
        ],
        [
          ui`该到账流水已关联信用证 ${'LC-2026-001'} 第 ${1} 次交单，不能用于出口退税到账`,
          'This receipt is already linked to L/C LC-2026-001 Presentation 1 and cannot be used for export tax rebate settlement',
        ],
      ];
      for (const [actual, expected] of templateSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('仓库仍有在途调拨单，不能停用')).toBe('仓库仍有在途调拨单，不能停用');
      expect(uiText('该到账流水已关联信用证 LC-2026-001 第 1 次交单，不能用于出口退税到账')).toBe(
        '该到账流水已关联信用证 LC-2026-001 第 1 次交单，不能用于出口退税到账',
      );
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });
});

describe('Wave 24 full-site i18n zero-mix closure', () => {
  it('contains zero Chinese characters in any reviewedEnglish translation value', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const offending = Object.entries(reviewedEnglish).filter(([, value]) => HAS_ZH.test(value));
    expect(offending).toEqual([]);
  });

  it('translates L/C receipt variants, warehouse transfer guards, and Wave 24 audited UI screens in en-US with zero Chinese remnants', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    try {
      writeDevice('locale', 'en-US');
      const staticSamples: Array<[string, string]> = [
        ['该到账已用于出口退税，不能关联信用证承付', 'This receipt is already used for export tax rebate settlement and cannot be linked to L/C settlement'],
        ['该到账已用于工厂补偿，不能关联信用证承付', 'This receipt is already used for factory compensation and cannot be linked to L/C settlement'],
        ['该到账已用于出口退税/工厂补偿，不能关联信用证承付', 'This receipt is already used for export tax rebate or factory compensation and cannot be linked to L/C settlement'],
        ['该到账不能关联信用证承付', 'This receipt cannot be linked to L/C settlement'],
        ['仓库仍有实际库存或隔离数量，不能停用', 'This warehouse still holds on-hand or quarantined stock and cannot be disabled'],
        ['调入仓库与原仓库相同，请用移位', 'Destination warehouse matches the source warehouse; use location move instead'],
        ['仓库调拨', 'Warehouse transfer'],
        ['调拨数量', 'Transfer quantity'],
        ['正在进入工作区…', 'Opening workspace…'],
        ['换绑登录邮箱', 'Change login email'],
        ['输入 6 位验证码', 'Enter 6-digit code'],
        ['短交结案：不含新收货，按已结算数量关闭合同。', 'Short-shipment close: closes contract at settled quantity without new receipts.'],
        ['超耗量 / 金额', 'Excess loss qty / amount'],
        ['1. 公共合同条件', '1. Shared contract terms'],
        ['隐藏已采满', 'Hide fully purchased'],
        ['开具国内含税发票', 'Issue domestic VAT invoice'],
        ['含税总额（CNY）', 'Tax-inclusive total (CNY)'],
        ['有待核对的审批请求，请先在审批与放行页核对', 'Pending approval request requires review in Approvals'],
        ['审批意见（选填）', 'Approval notes (optional)'],
        ['尚未任命首位总经理', 'First General Manager not appointed yet'],
        ['调整范围', 'Edit scope'],
        ['添加手选业务', 'Add hand-picked records'],
        ['添加排除', 'Add exclusions'],
        ['公差', 'Tolerance'],
        // Previously hijacked by greedy patterns in en-US.json
        ['确认换绑', 'Confirm email change'],
        ['发送验证码', 'Send verification code'],
        ['总量 / 单位', 'Total qty / Unit'],
        ['确认退回', 'Confirm return'],
        ['确认批准', 'Confirm approval'],
        ['订单履约 · 合并采购', 'Order fulfillment · Batch purchasing'],
        ['每卷数量', 'Qty per roll'],
        ['每卷净重', 'Net weight per roll'],
        ['有效门幅（cm）', 'Usable width (cm)'],
        ['客户 PO 原件', 'Customer PO original'],
        ['· 只含尚未履行完毕的订单', '· Open orders only'],
        ['个尺码 · 合计', 'sizes · Total'],
        ['清除面料规格', 'Clear fabric specs'],
      ];
      for (const [zh, expected] of staticSamples) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateSamples: Array<[string, string]> = [
        [uiText('第 2 次交单 · 关联到账'), 'Presentation 2 · Link receipt'],
        [ui`第 ${2} 次交单 · 关联到账`, 'Presentation 2 · Link receipt'],
        [ui`2. 勾选来源订单条目（已选 ${3} 项）`, '2. Select source order lines (3 selected)'],
        [ui`保存合并草稿（${3} 项）`, 'Save batch draft (3)'],
        [ui`可开额度 ${'10,000.00'} CNY`, 'Available to invoice 10,000.00 CNY'],
        [ui`销项税额（${13}%）`, 'Output VAT (13%)'],
        [ui`其他申报已用 ${'5,000.00'}`, 'Used by other filings 5,000.00'],
        [ui`专票剩余 ${'2,000.00'}`, 'VAT invoice remaining 2,000.00'],
        [ui`整票 ${'7,000.00'}`, 'Full invoice 7,000.00'],
        [ui`已关联 ${2} 封确认邮件`, '2 confirmation email(s) linked'],
        [uiText('已完成 3 项'), '3 completed'],
        [uiText('条件 1 客户'), 'Rule 1 customer'],
        [uiText('订单 2、报价 1、开发 0、商机 0'), 'Orders 2, Quotations 1, Developments 0, Opportunities 0'],
        [uiText('只读带出：订单 2、报价 1、开发 0、商机 0'), 'Read-only included: Orders 2, Quotations 1, Developments 0, Opportunities 0'],
        [uiText('只读带出：订单 2'), 'Read-only included: Orders 2'],
      ];
      for (const [actual, expected] of templateSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('仓库调拨')).toBe('仓库调拨');
      expect(uiText('第 2 次交单 · 关联到账')).toBe('第 2 次交单 · 关联到账');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });
});

describe('Wave 26 i18n zero-mix closure', () => {
  it('ensures all Wave 26 additions have zero fullwidth punctuation, zero Chinese chars, and zero cross-file conflicts with en-US.json', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const file = path.resolve(process.cwd(), 'services/locales/en-US-reviewed.ts');
    const source = fs.readFileSync(file, 'utf8');
    const marker = '// Wave 26 i18n closure';
    const markerIdx = source.indexOf(marker);
    expect(markerIdx).toBeGreaterThan(-1);
    const wave26Slice = source.slice(markerIdx);
    const sf = ts.createSourceFile('wave26-slice.ts', `const x = {\n${wave26Slice}`, ts.ScriptTarget.Latest, true);
    const wave26Keys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && ts.isStringLiteral(node.initializer)) {
        wave26Keys.push(node.name.text);
        expect(HAS_ZH.test(node.initializer.text), node.name.text).toBe(false);
        expect(HAS_FULLWIDTH.test(node.initializer.text), `${node.name.text} => ${node.initializer.text}`).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(english, node.name.text), `conflict with en-US.json: ${node.name.text}`).toBe(false);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(wave26Keys.length).toBeGreaterThanOrEqual(28);
  });

  it('scans every static Chinese literal in components/mist/filePreview.tsx and verifies zero Chinese remnants in en-US', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const file = path.resolve(process.cwd(), 'components/mist/filePreview.tsx');
    const source = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const staticLiterals: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (HAS_ZH.test(node.text)) staticLiterals.push(node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(staticLiterals.length).toBeGreaterThan(20);
    try {
      writeDevice('locale', 'en-US');
      for (const lit of new Set(staticLiterals)) {
        const translated = uiText(lit);
        expect(HAS_ZH.test(translated), `filePreview.tsx untranslated literal: ${lit} -> ${translated}`).toBe(false);
      }
      for (const sub of [
        '图片 · 1.2 MB',
        'PDF · 1.2 MB · 共 5 页',
        'PDF · 共 5 页',
        'Word 文档 · 25 KB',
        '表格 · 12 KB',
        '文本 · 3 KB',
        '视频 · 5.2 MB',
        '音频 · 1.8 MB',
        '文件 · 200 KB',
      ]) {
        const translated = uiText(sub);
        expect(HAS_ZH.test(translated), `filePreview.tsx sub untranslated: ${sub} -> ${translated}`).toBe(false);
      }
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('translates all Wave 25 procurement amendment, completion/delete, held-bill, period-close, and SVG preview messages with zero Chinese remnants in en-US', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    try {
      writeDevice('locale', 'en-US');
      const staticSamples: Array<[string, string]> = [
        // filePreview.tsx SVG security preview rejections & size limits
        ['SVG 文件超过 2 MB，请下载原件查看', 'SVG file exceeds 2 MB. Download the original to view'],
        ['SVG 文件无法解析，请下载原件查看', 'Failed to parse SVG file. Download the original to view'],
        ['SVG 文件内容为空，请下载原件查看', 'SVG file is empty. Download the original to view'],
        ['SVG 文件包含不受支持的 XML 声明，请下载原件查看', 'SVG file contains unsupported XML declarations. Download the original to view'],
        ['SVG 文件无法解析，文件可能已损坏', 'Failed to parse SVG file; it may be corrupted'],
        ['SVG 文件根节点无效，请下载原件查看', 'SVG file has an invalid root element. Download the original to view'],
        ['SVG 文件结构过于复杂，请下载原件查看', 'SVG file structure is too complex. Download the original to view'],
        ['SVG 文件无法安全渲染，请下载原件查看', 'SVG file cannot be safely rendered. Download the original to view'],
        ['SVG 读取失败', 'Failed to read SVG file'],
        // mistFulfillment.ts procurement amendment / completion reversal / purchase delete
        ['仅已批准的合同可以变更', 'Only approved contracts can be amended'],
        ['合同已完成最终结算，不能再变更；如需更正请先由财务冲回最终结算', 'Contract has a final settlement and cannot be amended; finance must reverse the final settlement first'],
        ['已有结算或供应商票据，单价不能再变更；差价在结算中处理', 'Unit price cannot be changed after settlements or supplier bills exist; handle price differences in settlement'],
        ['变更后合同金额低于已确认结算合计', 'Amended contract amount is below confirmed settlements total'],
        ['变更后合同金额低于已确认及待复核结算合计', 'Amended contract amount is below confirmed and pending settlements total'],
        ['变更后合同金额低于已登记的供应商票据', 'Amended contract amount is below registered supplier bills'],
        ['变更后合同金额低于付款计划合计，请先调整付款计划', 'Amended contract amount is below payment plans total; adjust payment plans first'],
        ['变更后合同金额低于该合同净持有预付款（含转入及审批中预付）', 'Amended contract amount is below net held prepayments (including transferred-in and pending prepayments)'],
        ['来源采购单已有发往仓库记录，不能撤回最终完工', 'Source purchase order has warehouse transfer records; cannot reverse final completion'],
        ['来源采购单已有待复核或已确认的最终结算，请先撤回或冲回结算', 'Source purchase order has a pending or confirmed final settlement; withdraw or reverse the settlement first'],
        ['仅已取消的采购单可以删除', 'Only cancelled purchase orders can be deleted'],
        ['该采购单存在收货历史记录，不能删除', 'Purchase order has receipt history and cannot be deleted'],
        ['该采购单已关联库存批次，不能删除', 'Purchase order is linked to inventory batches and cannot be deleted'],
        ['该采购单已关联供应商票据，不能删除', 'Purchase order is linked to supplier bills and cannot be deleted'],
        ['该采购单已关联应付结算单，不能删除', 'Purchase order is linked to payable settlements and cannot be deleted'],
        ['该采购单已关联付款计划，不能删除', 'Purchase order is linked to payment plans and cannot be deleted'],
        ['该采购单已关联付款申请，不能删除', 'Purchase order is linked to payment requests and cannot be deleted'],
        ['该采购单已关联预付退款或转抵记录，不能删除', 'Purchase order is linked to prepayment refund or transfer records and cannot be deleted'],
        ['该采购单已转给其他供应商，需保留原单溯源', 'Purchase order was transferred to another supplier and must be kept for traceability'],
        ['该采购单关联的生产分支已有出运记录，不能删除', 'Production branch for this purchase order has shipment records and cannot be deleted'],
        ['该采购单关联的生产分支已有完工记录，不能删除', 'Production branch for this purchase order has completion records and cannot be deleted'],
        // mistPayables.ts held-bill & payable.bill.link validation
        ['暂挂标记无效', 'Invalid hold flag'],
        ['应付票据不存在', 'Supplier bill not found'],
        ['该票据已作废', 'This bill is void'],
        ['请选择要关联的结算', 'Select a settlement to link'],
        ['同一张合同重复出现', 'Duplicate contract in selection'],
        ['该合同行不在待关联状态', 'This contract line is not awaiting linkage'],
        ['关联结算不存在', 'Target settlement not found'],
        // mistPeriodClose.ts period close / reopen
        ['没有已结账月份', 'No closed months'],
        ['只能结已过去的月份', 'Only past months can be closed'],
        ['请填写结账说明（核对结果）', 'Enter closing notes (reconciliation summary)'],
        ['请填写反结账原因', 'Enter a reason for reopening the period'],
        // Wave 25 UI & opening balance additions
        ['我负责的', 'Assigned to me'],
        ['仓库不可用', 'Warehouse unavailable'],
        ['库龄', 'Stock age'],
        ['未知客户', 'Unknown customer'],
        ['已有贷项抵扣，不能作废', 'Credit notes are applied; cannot void'],
      ];
      for (const [zh, expected] of staticSamples) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateSamples: Array<[string, string]> = [
        [uiText('变更后数量不能少于已结算 120 pcs'), 'Amended quantity cannot be less than settled 120 pcs'],
        [uiText('变更后数量不能少于已确认及待复核结算合计 150 pcs'), 'Amended quantity cannot be less than confirmed and pending settlements (150 pcs)'],
        [uiText('变更后数量不能少于已收 80 m'), 'Amended quantity cannot be less than received 80 m'],
        [uiText('生产分支已被出运单 SHP-2612-001 引用，请先取消或移出对应出运'), 'Production branch is referenced by shipment SHP-2612-001; cancel or remove it from the shipment first'],
        [uiText('AP-2612-001 还在等待关联已确认结算，暂不能分配付款'), 'AP-2612-001 is awaiting linkage to a confirmed settlement and cannot be allocated payments yet'],
        [uiText('AP-2612-001 还在等待关联已确认结算，暂不能申请付款'), 'AP-2612-001 is awaiting linkage to a confirmed settlement and cannot be submitted for payment yet'],
        [uiText('AP-2612-001 还在等待关联已确认结算，暂不能扣款'), 'AP-2612-001 is awaiting linkage to a confirmed settlement and cannot be deducted yet'],
        [uiText('INV-2612-001 还在等待关联已确认结算，关联入账前不能申报出口退税'), 'INV-2612-001 is awaiting linkage to a confirmed settlement and cannot be filed for export tax rebate until recognized'],
        [uiText('AP-2612-001 没有待关联结算的合同行'), 'AP-2612-001 has no contract lines awaiting settlement linkage'],
        [uiText('ST-2612-001 不属于 CG-F2612-001'), 'ST-2612-001 does not belong to CG-F2612-001'],
        [uiText('ST-2612-001 尚未经财务确认，不能关联票据'), 'ST-2612-001 has not been confirmed by finance and cannot be linked to a bill'],
        [
          uiText('ST-2612-001 未开票金额 5,000.00 CNY，不足以关联 CG-F2612-001 的 6,000.00；如票额跨多笔结算，请取消登记后按结算分行重新登记'),
          'ST-2612-001 unbilled amount 5,000.00 CNY is insufficient to link 6,000.00 for CG-F2612-001; if the bill spans multiple settlements, void and re-register split by settlement',
        ],
        [uiText('2026-10 已结账，不能确认、驳回或作废该月应收，请先反结账'), '2026-10 is closed; receivables in this month cannot be confirmed, rejected, or voided. Reopen the period first'],
        [uiText('2026-10 已结账，不能补登、修改或冲回该月财务记录；如确需更正，请先反结账'), '2026-10 is closed; financial records in this month cannot be added, modified, or reversed. Reopen the period first if a correction is needed'],
        [uiText('2026-10 已结账'), '2026-10 is already closed'],
        [uiText('2026-11 已结账，2026-10 随之锁定'), '2026-11 is closed, so 2026-10 is also locked'],
        [uiText('请按月顺序结账，下一期为 2026-12'), 'Close months sequentially; the next period is 2026-12'],
        [uiText('只能从最近结账月 2026-11 开始反结账'), 'Only the most recently closed month (2026-11) can be reopened'],
        [ui`PDF · ${'1.2 MB'} · 共 ${5} 页`, 'PDF · 1.2 MB · 5 pages'],
      ];
      for (const [actual, expected] of templateSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('SVG 文件超过 2 MB，请下载原件查看')).toBe('SVG 文件超过 2 MB，请下载原件查看');
      expect(uiText('只能从最近结账月 2026-11 开始反结账')).toBe('只能从最近结账月 2026-11 开始反结账');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });
});

describe('Wave 27 i18n zero-mix closure', () => {
  it('ensures all Wave 27 additions have zero Chinese/fullwidth punctuation, zero slot mismatch, and zero cross-file conflicts', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
    const file = path.resolve(process.cwd(), 'services/locales/en-US-reviewed.ts');
    const source = fs.readFileSync(file, 'utf8');
    const marker = '// Wave 27 i18n closure';
    const markerIdx = source.indexOf(marker);
    expect(markerIdx).toBeGreaterThan(-1);
    const wave27Slice = source.slice(markerIdx);
    const sf = ts.createSourceFile('wave27-slice.ts', `const x = {\n${wave27Slice}`, ts.ScriptTarget.Latest, true);
    const subFiles: Array<[string, Record<string, string>]> = [
      ['en-US.json', english],
      ['en-US-audit.ts', auditEnglish],
      ['en-US-connections.ts', connectionEnglish],
      ['en-US-mail-receiving.ts', mailReceivingEnglish],
      ['en-US-sample-custody.ts', sampleCustodyEnglish],
    ];
    const wave27Keys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && ts.isStringLiteral(node.initializer)) {
        const key = node.name.text;
        const val = node.initializer.text;
        wave27Keys.push(key);
        expect(HAS_ZH.test(val), `ZH in translation: ${key} => ${val}`).toBe(false);
        expect(HAS_FULLWIDTH.test(val), `fullwidth in translation: ${key} => ${val}`).toBe(false);
        expect(slots(val), `slot mismatch: ${key}`).toEqual(slots(key));
        for (const [subName, subMap] of subFiles) {
          expect(Object.prototype.hasOwnProperty.call(subMap, key), `conflict with ${subName}: ${key}`).toBe(false);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(wave27Keys.length).toBeGreaterThanOrEqual(68);
  });

  it('fixes the 3 greedy mixed-language patterns and translates all Wave 26 error/UI additions with zero Chinese remnants in en-US', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    try {
      writeDevice('locale', 'en-US');
      const staticSamples: Array<[string, string]> = [
        // 3 greedy-pattern exact overrides (+ aging bucket siblings)
        ['逾期 31–60 天', 'Overdue 31-60 days'],
        ['逾期 61–90 天', 'Overdue 61-90 days'],
        ['逾期 90 天以上', 'Overdue >90 days'],
        ['确认签发', 'Confirm issue'],
        // 48MP image / voice / order closure errors
        ['随附图片原文件不存在或无法核验，请确认原附件完整后重新安排。', 'Attached image file is missing or cannot be verified. Confirm the original attachment is intact and try again.'],
        ['随附图片像素超过处理上限，请压缩或缩小分辨率后重新安排。', 'Attached image exceeds the pixel limit. Compress or resize it and try again.'],
        ['随附图片无法解析，请压缩或更换图片后重新安排。', 'Attached image cannot be parsed. Compress or replace the image and try again.'],
        ['语音连接失败', 'Voice connection failed'],
        ['语音暂不可用', 'Voice is temporarily unavailable'],
        ['语音已断开，请重新连接；已交办任务继续执行', 'Voice disconnected. Reconnect to continue; assigned tasks remain running'],
        ['开票条目不属于来源订单', 'Invoiced line does not belong to the source order'],
        // ClaimsPage.tsx
        ['同客户同币种发票', 'Same-customer, same-currency invoice'],
        ['样品费', 'Sample fee'],
        ['开发费用', 'Development Costs'],
        ['抵扣金额', 'Applied amount'],
        ['事实附件', 'Evidence attachment'],
        ['事实附件未保存', 'Evidence attachment not saved'],
        ['提交索赔处置审批', 'Submit claim disposition for approval'],
        ['退货单', 'Return receipt'],
        ['来源发票', 'Source invoice'],
        ['撤销原因', 'Cancellation reason'],
        [' · 原单价 ', ' · Unit price '],
        [' · CI条目 ', ' · CI item '],
        // DevListPage.tsx (8 sourcing toasts + stage/upload)
        ['阶段未变更', 'Stage unchanged'],
        ['寻样任务已创建', 'Sourcing task created'],
        ['寻样答复已保存', 'Sourcing reply saved'],
        ['寻样结果已确认', 'Sourcing result confirmed'],
        ['寻样需求已修改', 'Sourcing request updated'],
        ['寻样已取消', 'Sourcing cancelled'],
        ['已提交补充要求', 'Follow-up request submitted'],
        ['寻样操作失败', 'Sourcing action failed'],
        ['原操作结果已核对', 'Previous action result verified'],
        ['上传失败', 'Upload failed'],
        // PricingPage.tsx
        ['来源 / 客户', 'Source / Customer'],
        [' · 低于标准', ' · Below standard'],
        // SamplesPage.tsx
        ['开发案不可见', 'Development unavailable'],
        ['总量', 'Total qty'],
        // ShipmentsPage.tsx
        ['请先核对每件面料的颜色', 'Verify the colour of each fabric piece first'],
        ['装箱明细待核对', 'Packing details to verify'],
        ['出运台账', 'Shipment ledger'],
        ['计划日', 'Planned date'],
        // Wave 27 Track 1-3 pre-seeded short errors & notices
        ['卖出账户与入账账户须为不同币种。', 'The source and destination accounts must use different currencies.'],
        ['结汇已登记，两个账户余额已更新', 'FX conversion recorded; both account balances updated'],
        ['保存失败，请重试', 'Save failed. Please try again'],
        ['订单资料已保存', 'Order details saved'],
        ['请填写姓名', 'Enter name'],
        ['请填写登录邮箱', 'Enter login email'],
        ['已填写 AQL 抽样或缺陷记录，请补全批量', 'AQL sampling or defect data entered; complete the lot size'],
        ['已填写 AQL 抽样或缺陷记录，请补全实际抽检件数', 'AQL sampling or defect data entered; complete the inspected piece count'],
        ['已填写 AQL 抽样或缺陷记录，请补全实际抽检数量', 'AQL sampling or defect data entered; complete the inspected quantity'],
        ['已填写 AQL 抽样或缺陷记录，请补全批量和实际抽检件数', 'AQL sampling or defect data entered; complete both lot size and inspected piece count'],
        ['已填写 AQL 抽样或缺陷记录，请补全批量和实际抽检数量', 'AQL sampling or defect data entered; complete both lot size and inspected quantity'],
        ['该审批已提级上报，请勿重复操作', 'This approval has already been escalated; do not repeat'],
      ];
      for (const [zh, expected] of staticSamples) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateSamples: Array<[string, string]> = [
        [uiText('未结汇（按 2026-10 月末 7.1200 暂估）'), 'Unsettled (estimated at 2026-10 month-end rate 7.1200)'],
        [uiText('未结汇（缺 2026-10 及以前的月末汇率）'), 'Unsettled (missing month-end rate for 2026-10 or earlier)'],
        [uiText('AP-2612-001 · 发票 INV-2026-009'), 'AP-2612-001 · Invoice INV-2026-009'],
        [uiText('ST-01 · Wool Twill · 原单价 12.50 USD · CI条目 100 m'), 'ST-01 · Wool Twill · Unit price 12.50 USD · CI item 100 m'],
        [uiText('已更新开发阶段：Proto'), 'Development stage updated: Proto'],
        [uiText('报价 Q-2612-001 · USD'), 'Quotation Q-2612-001 · USD'],
        [uiText('V2 · 低于标准'), 'V2 · Below standard'],
        [uiText('开发来样 · DEV-2612-003'), 'Incoming dev sample · DEV-2612-003'],
        [uiText(' · 寄样费 50 USD'), ' · Sample fee 50 USD'],
        [uiText(' · 预计 2026-12-31 归还'), ' · Expected return 2026-12-31'],
        // Wave 27 Track 1-3 template errors
        [uiText('测量点「Chest」的标准、实测与容差须为非负有限数值'), 'Measurement point "Chest" standard, actual, and tolerance must be non-negative finite numbers'],
        [
          uiText('2026-10 或后续月份已有未作废期末调汇 FXR-2610-01（2026-10），请先作废对应期末调汇后再登记结汇'),
          'An active period-end FX revaluation FXR-2610-01 (2026-10) exists for 2026-10 or a later month; void it before recording FX conversion',
        ],
        [
          uiText('2026-10 或后续月份已有未作废期末调汇 FXR-2610-01（2026-10），请先作废对应期末调汇后再冲回结汇'),
          'An active period-end FX revaluation FXR-2610-01 (2026-10) exists for 2026-10 or a later month; void it before reversing FX conversion',
        ],
        [
          uiText('账户 BA-001 已销户，不能冲回结汇；如确需冲回请先恢复该账户'),
          'Account BA-001 is closed and cannot reverse FX conversion; restore the account first if needed',
        ],
        [
          uiText('入账账户 BA-002 当前可用余额只有 500.00 USD，不足以冲回 1,000.00 USD；请先处理相关支出或调拨'),
          'Destination account BA-002 has only 500.00 USD available, insufficient to reverse 1,000.00 USD; resolve related outflows or transfers first',
        ],
        [
          uiText('还有在手业务 3 项（2 orders, 1 invoice），完成或交接后再归档'),
          '3 active business item(s) remain (2 orders, 1 invoice); complete or hand them over before archiving',
        ],
      ];
      for (const [actual, expected] of templateSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('逾期 90 天以上')).toBe('逾期 90 天以上');
      expect(uiText('确认签发')).toBe('确认签发');
      expect(uiText('未结汇（按 2026-10 月末 7.1200 暂估）')).toBe('未结汇（按 2026-10 月末 7.1200 暂估）');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 28 real-browser EN chrome zero-mix closure: zero duplicates/conflicts/Chinese values and 100% coverage of board 553 P1-4, board 552 finding 12, and Tracks 1-4', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef]/;
    const wave28Keys = [
      '未结汇余额',
      '供应商对账单',
      '周（起）',
      '笔数',
      '{0} 张未付清',
      '{0} 张未付清 · {1} 张逾期',
      '{0} 张未付清 · {1} 张待关联结算（{2}）',
      '{0} 张未付清 · {1} 张逾期 · {2} 张待关联结算（{3}）',
      '无可付应付',
      '无可付应付 · {0} 张待关联结算（{1}）',
      '尾号 {0}',
      '{0} · {1} 尾号 {2}',
      '{0} · {1} · 尾号 {2}',
      '外币银行存款',
      '外币应收',
      '外币应付',
      '未分配供应商付款',
      '当月结汇',
      '先登记原币和本币两个不同币种的账户',
      '已入账',
      '已购汇入账',
      '交割截止',
      '交割截止 {0}',
      '{0} · 剩余 {1} · 交割截止 {2}',
      '{0} · 剩余 {1}',
      '{0} · {1} · 交割截止 {2} · {3}',
      '计划 / 实际出运',
      '计划号 / 客户',
      '客户 / PO / 订单',
      '款号与品名',
      '订单量',
      '来料检验',
      '巡检',
      '{0} 条待办 · 最早 {1} · 联系人 {2}',
      '{0} 条待办 · 最早 {1} · 现场联系人未记录',
      '{0} 条待办 · 联系人 {1}',
      '{0} 条待办 · 现场联系人未记录',
      '已回传 · 最早 {0} · 联系人 {1}',
      '已回传 · 最早 {0} · 现场联系人未记录',
      '已回传 · 联系人 {0}',
      '已回传 · 现场联系人未记录',
      '收起 {0}',
      '展开 {0}',
      '{0} · 客户要求',
      '退还工厂',
      '已关联 QC 检验任务的样品不能删除',
      '入库',
      '{0}：{1}未能同步',
      '待来料检验',
      '数据访问',
      '本机设置',
      '中文联系地址',
      '英文联系地址',
      '中文注册地址',
      '英文注册地址',
      '返回{0}',
      '返回订单管理',
      '返回开发与寻样',
      '返回报价管理',
      '返回采购管理',
      '返回财务管理',
      '返回客户关系管理',
      '返回供应商管理',
      '返回样品仓库',
      '返回QC 工作台',
      '返回外贸与报关',
      '返回单据中心',
      '返回发票管理',
      '返回售后索赔',
      '返回风险管理与合规',
      '返回生产进度',
      '返回库存与仓储',
      '返回定价与利润',
      '返回报表中心',
      '返回智能邮箱',
      '返回审批与放行',
      '返回公司管理',
      '返回人事管理',
      '返回关系智库',
      '返回产品档案',
      '返回季节性与趋势',
      '返回市场与营销',
      '返回日历',
      '返回小竹',
      '返回收付款记录',
      '返回风险预警',
      '返回风险台账',
      '待兑现',
      '已兑现',
      '承诺未兑现',
      '催收记录',
      '催收记录 · {0} 次',
      '按计划推算至 {0}（{1} 箱）',
      '按计划推算至 {0}（{1} 箱，余 {2}）',
      '开票金额超过订单尚未开票额度（剩余 {0} CNY）。',
      '该邮箱已被其他账号使用，请换一个邮箱。',
      '记录已被其他操作更新，请核对当前状态后重试。',
      '登录已失效，请重新登录。',
      '付款到期日格式无效',
      '费用日期格式无效',
      '该条目还有活跃出运计划（{0}），请先从对应出运计划移出或取消后再按实际结案',
      '索赔案件已结束，不能冲回客户退款凭证；请人工核对与客户的往来',
      // Track 3
      '已有流水或结汇记入',
      '币种、期初日期和期初余额已锁定；如需更正，请先解除相关流水归属或冲回结汇。',
      '期初月份已结账',
      '币种、期初日期和期初余额已锁定；如需更正，请先反结账。',
      '卖出账户（人民币）',
      '入账账户（外币）',
      '卖出金额',
      '入账金额',
      '卖出金额（{0}）',
      '入账金额（{0}）',
      '卖出原币金额（{0}）',
      '入账本币金额（{0}）',
      '卖出金额请填正数，最多两位小数。',
      '入账金额请按银行水单填写。',
      '期初日 {0}',
      '交割 {0}',
      // Track 4
      '搜索售后索赔',
      '还没有售后索赔记录',
      '售后索赔详情',
      '搜索数字档案',
      '还没有数字档案记录',
      '数字档案详情',
      '搜索仓库目录',
      '还没有仓库目录记录',
      '仓库目录详情',
      '搜索参考成本',
      '还没有参考成本记录',
      '参考成本详情',
      '搜索营销推广',
      '还没有营销推广记录',
      '营销推广详情',
      '{0} · 线索',
      '搜索{0} · 线索',
      '还没有{0} · 线索记录',
      '{0} · 线索详情',
      '寄出数量',
      '寄出数量（{0}）',
      '寄样费 {0} {1}',
      '色样',
      '手织样',
      '剪样',
      '布样',
      '匹头样',
      '头样',
      '修改样',
      '尺码样',
      '销售样',
      '照相样',
      '测试样',
      '张',
      '色位',
      '卡',
      '开发来样由开发案管理，不能直接删除',
      '已确认船样数量口径的样品不能删除',
      '已被开发案引用的样品不能删除',
      '已有其他样品归并到本档案下，请先处理子样品',
      '已发生借出、寄送或退厂等流转的样品不能删除',
      '该样品尚有未完成的 QC 任务，请先取消 QC 任务后再报废',
      '没有样品写权限',
      '请从开发案办理寄厂与原样退回',
      '没有未归还的借出',
      '当前没有可用数量',
      '已催 {0} 次',
      '承诺 {0} {1}',
      '冲回：{0}',
      '未逾期',
      '未形成应收',
      '未结应收',
      '不计当前未结账龄',
      '未找到',
      '到期提醒',
      '逾期催收',
      '最后通知',
      '会议',
      '拜访',
      '即时通讯',
      '工厂未记录',
      '地点未记录',
      '面料QC',
      '成衣QC',
      // Track 3 red-team FX rate deviation & sources
      '偏高',
      '偏低',
      '中国人民银行中间价',
      '国家外汇管理局折算率',
      '中国银行外汇牌价',
      '开户行结汇牌价',
    ];

    // Zero conflicts with en-US.json or sub-dictionaries, zero Chinese/fullwidth punctuation in values, exact slot parity
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();
    for (const key of wave28Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      const staticSamples: Array<[string, string]> = [
        ['未结汇余额', 'Unsettled FX balance'],
        ['供应商对账单', 'Supplier statement'],
        ['周（起）', 'Week (start)'],
        ['笔数', 'Count'],
        ['无可付应付', 'No payable bills'],
        ['外币银行存款', 'Foreign currency bank deposits'],
        ['外币应收', 'Foreign currency receivables'],
        ['外币应付', 'Foreign currency payables'],
        ['未分配供应商付款', 'Unallocated supplier payments'],
        ['当月结汇', 'Monthly FX conversion'],
        ['先登记原币和本币两个不同币种的账户', 'Register at least two active accounts in different currencies first'],
        ['已入账', 'Posted'],
        ['计划 / 实际出运', 'Planned / Actual shipment'],
        ['计划号 / 客户', 'Plan no. / Customer'],
        ['客户 / PO / 订单', 'Customer / PO / Order'],
        ['款号与品名', 'Style & item name'],
        ['订单量', 'Order qty'],
        ['来料检验', 'Incoming inspection'],
        ['巡检', 'Patrol inspection'],
        ['客户要求', 'Customer requirements'],
        ['需求方确认', 'Requester confirmation'],
        ['QC 评审', 'QC review'],
        ['工厂与实物', 'Factory & sample'],
        ['需求与计划', 'Requirements & planning'],
        ['退还工厂', 'Return to factory'],
        ['已关联 QC 检验任务的样品不能删除', 'Samples linked to a QC inspection task cannot be deleted'],
        ['入库', 'Stock in'],
        ['寄出', 'Sent'],
        ['面料业务', 'Fabric Business'],
        ['成衣业务', 'Garment Business'],
        ['待来料检验', 'Awaiting incoming inspection'],
        ['未加入小组', 'No group assigned'],
        ['数据访问', 'Data access'],
        ['本机设置', 'Device settings'],
        ['中文联系地址', 'Chinese contact address'],
        ['英文联系地址', 'English contact address'],
        ['中文注册地址', 'Chinese registered address'],
        ['英文注册地址', 'English registered address'],
        ['当前部门', 'Current department'],
        ['返回订单管理', 'Back to Orders'],
        ['贷项来源未找到', 'Credit source not found'],
        ['待兑现', 'Pending'],
        ['已兑现', 'Kept'],
        ['承诺未兑现', 'Broken'],
        ['催收记录', 'Collection records'],
        ['付款到期日格式无效', 'Invalid payment due date'],
        ['费用日期格式无效', 'Invalid expense date'],
        ['索赔案件已结束，不能冲回客户退款凭证；请人工核对与客户的往来', 'This claim is closed and its customer refund voucher cannot be reversed; reconcile customer balances manually'],
        ['该邮箱已被其他账号使用，请换一个邮箱。', 'This email address is already used by another account. Choose a different email.'],
        ['登录已失效，请重新登录。', 'Your session has expired. Please sign in again.'],
      ];
      for (const [zh, expected] of staticSamples) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateSamples: Array<[string, string]> = [
        [uiText('1 张未付清'), '1 unpaid'],
        [uiText('2 张未付清 · 1 张逾期'), '2 unpaid · 1 overdue'],
        [ui`尾号 ${'0009'}`, 'ending 0009'],
        [uiText('USD Op · Bank of China 尾号 0009'), 'USD Op · Bank of China ending 0009'],
        [ui`${'Bank of China'} · 剩余 ${'1,000.00 USD'} · 交割截止 ${'2026-12-31'}`, 'Bank of China · Remaining 1,000.00 USD · Settlement due 2026-12-31'],
        [ui`${'Bank of China'} · 剩余 ${'1,000.00 USD'}`, 'Bank of China · Remaining 1,000.00 USD'],
        [uiText('1 条待办 · 最早 12/12 · 联系人 Alex'), '1 pending · Earliest 12/12 · Contact Alex'],
        [uiText('已回传 · 联系人 Alex'), 'Returned · Contact Alex'],
        [uiText('收起 Mill A · Sample Room'), 'Collapse Mill A · Sample Room'],
        [uiText('展开 Mill A · Sample Room'), 'Expand Mill A · Sample Room'],
        [uiText('CC-AW27-COAT-014 · DEV-G-2026-031 · 客户要求'), 'CC-AW27-COAT-014 · DEV-G-2026-031 · Customer requirements'],
        [uiText('逾期 58 天'), 'Overdue by 58 days'],
        [ui`${2} 家`, '2 factories'],
        [ui`返回${uiText('订单管理')}`, 'Back to Orders'],
        [ui`催收记录 · ${3} 次`, 'Collection records · 3 time(s)'],
        [ui`按计划推算至 ${'C050'}（${50} 箱）`, 'Auto-calculated to C050 (50 cartons)'],
        [ui`按计划推算至 ${'C050'}（${50} 箱，余 ${12}）`, 'Auto-calculated to C050 (50 cartons, rem. 12)'],
        [ui`开票金额超过订单尚未开票额度（剩余 ${'1,200.00'} CNY）。`, 'Invoice amount exceeds remaining unbilled allowance (1,200.00 CNY remaining).'],
        [uiText('该条目还有活跃出运计划（SP-2612-001），请先从对应出运计划移出或取消后再按实际结案'), 'This line is still in active shipping plan(s) (SP-2612-001). Remove it from the plan(s) or cancel them before closing by actuals'],
        [uiText('Shared Inbox：Sent未能同步，显示的是上次同步结果'), 'Shared Inbox: Sent failed to sync, showing the result from last sync'],
        // Track 3 runtime checks
        [uiText('已有流水或结汇记入'), 'Transactions or FX records already posted'],
        [uiText('期初月份已结账'), 'Opening month is closed'],
        [uiText('卖出账户（人民币）'), 'Sell account (CNY)'],
        [uiText('入账账户（外币）'), 'Receive account (FX)'],
        [ui`卖出金额（${'CNY'}）`, 'Sell amount (CNY)'],
        [ui`入账金额（${'USD'}）`, 'Receive amount (USD)'],
        [ui`卖出原币金额（${'USD'}）`, 'Sell foreign amount (USD)'],
        [ui`入账本币金额（${'CNY'}）`, 'Receive local amount (CNY)'],
        [ui`期初日 ${'2026-01-01'}`, 'Opening date 2026-01-01'],
        [ui`交割 ${'FX-2612-01'}`, 'Delivery FX-2612-01'],
        // Track 4 runtime checks
        [uiText('搜索售后索赔'), 'Search claims'],
        [uiText('还没有售后索赔记录'), 'No claims yet'],
        [uiText('售后索赔详情'), 'Claim details'],
        [ui`搜索${'Spring Fair'} · 线索`, 'Search Spring Fair · Leads'],
        [ui`还没有${'Spring Fair'} · 线索记录`, 'No Spring Fair · Leads records yet'],
        [ui`寄出数量（${'m'}）`, 'Dispatch quantity (m)'],
        [ui`寄样费 ${50} ${'USD'}`, 'Sample fee 50 USD'],
        [uiText('匹头样'), 'Head-end sample'],
        [uiText('头样'), 'Proto sample'],
        [uiText('该样品尚有未完成的 QC 任务，请先取消 QC 任务后再报废'), 'This sample has open QC tasks; cancel the QC tasks before scrapping'],
        [ui`已催 ${2} 次`, 'Followed up 2 time(s)'],
        [ui`承诺 ${'2026-12-20'} ${'Pending'}`, 'Promised 2026-12-20 Pending'],
        [ui`冲回：${'Bank refund'}`, 'Reversed: Bank refund'],
        [uiText('面料QC'), 'Fabric QC'],
        [uiText('成衣QC'), 'Garment QC'],
        // Track 3 red-team FX rate deviation & sources runtime checks
        [uiText('偏高'), 'higher'],
        [uiText('偏低'), 'lower'],
        [uiText('中国人民银行中间价'), 'PBOC central parity'],
        [uiText('国家外汇管理局折算率'), 'SAFE conversion rate'],
        [uiText('中国银行外汇牌价'), 'BOC FX quote'],
        [uiText('开户行结汇牌价'), 'Account bank settlement rate'],
        [
          ui`${'USD'}：登记 ${'7.3000'} ${'2026-12'}（${uiText('中国人民银行中间价')}），中行现汇买入价 ${'7.1200'}（${'2026-12-31'} 发布），登记值${uiText('偏高')} ${'2.53'}%`,
          'USD: recorded 7.3000 2026-12 (PBOC central parity), BOC spot buying 7.1200 (published 2026-12-31), recorded rate higher by 2.53%',
        ],
        // Wave 29 Track 5 (R2/R3) & Track 3 runtime checks
        [uiText('粒'), 'pcs'],
        [uiText('双'), 'prs'],
        [uiText('打'), 'dz'],
        [uiText('卷'), 'rolls'],
        [uiText('匹'), 'bolts'],
        [uiText('对'), 'prs'],
        [uiText('正在读取'), 'Loading'],
        [uiText('已接手'), 'Acknowledged'],
        [uiText('新发现'), 'New'],
        [uiText('已升级'), 'Escalated'],
        [uiText('先制定处置方案'), 'Draft a mitigation plan first'],
        [uiText('审批申请尚未答复'), 'Approval request still pending'],
        [uiText('未制定方案'), 'No plan set'],
        [uiText('豁免'), 'Waiver'],
        [uiText('其他受控授权'), 'Other controlled authorization'],
        [ui`${uiText('信用')}预警`, 'Credit alert'],
        [ui`${2} 家`, '2 factories'],
        [ui`${'Shared Inbox'}：${'Inbox, Sent'}未能同步`, 'Shared Inbox: Inbox, Sent failed to sync'],
        [ui`${'Shared Inbox'}：${'Inbox, Sent'}未能同步，显示的是上次同步结果`, 'Shared Inbox: Inbox, Sent failed to sync, showing the result from last sync'],
        [ui`${'Shared Inbox'}：${'Connection timed out'}`, 'Shared Inbox: Connection timed out'],
        [ui`${uiText('收件箱')}同步失败`, 'Inbox sync failed'],
        [uiText('作废此条'), 'Void'],
        [uiText('作废'), 'Cancelled'],
        [uiText('主纤维高档'), 'Primary-fiber tier'],
        [uiText('混纺档'), 'Blend tier'],
        [uiText('高档'), 'Higher tier'],
        [ui`${14} 天`, '14 days'],
        [uiText('生成后逐件指定'), 'Assign individually after generating'],
        [uiText('未关联季节'), 'No Season Associated'],
        [uiText('试用期'), 'Probation'],
        [uiText('解除劳动关系'), 'Termination'],
        [uiText('入职 / 返聘'), 'Onboarding / Rehire'],
        [ui`已办理${uiText('调岗')}，部门已调整并退出原小组`, 'Transfer recorded; department updated and removed from previous teams'],
        [ui`已办理${uiText('转正')}`, 'Confirmation recorded'],
        // Wave 29 Track 2 runtime checks
        [uiText('生成季节复盘需要报表管理与订单查看权限'), 'Generating a season review requires report management and order read permissions'],
        [uiText('该报关单已有已收退税的出口退税申报，请先由财务冲回到账并撤回退税申报后再办理改单'), 'This customs declaration has an export tax rebate with received funds. Finance must reverse the receipt and withdraw the rebate claim before amending'],
        [uiText('该报关单已有已申报的出口退税单，请先由财务撤回退税申报后再办理改单'), 'This customs declaration has a filed export tax rebate claim. Finance must withdraw the rebate claim before amending'],
        [uiText('该报关单存在未撤回的出口退税申报，请先由财务撤回或冲正后再办理退关'), 'This customs declaration has an active export tax rebate claim. Finance must withdraw or reverse it before cancelling customs clearance'],
        [uiText('开票日期须为 YYYY-MM-DD'), 'Invoice date must be in YYYY-MM-DD format'],
        [uiText('报关单 CD-2612-001 已改单，请财务复核出口退税草稿 REB-2612-001'), 'Customs declaration CD-2612-001 was amended; Finance should review draft export tax rebate REB-2612-001'],
        // Wave 29 Track 1 runtime checks
        [uiText('只能将本人或可管理范围内的成员设为客户负责人'), 'Only yourself or members within your scope can be assigned as customer owner'],
        [uiText('当前已有进行中的 AI 整理或审阅请求，请稍后重试'), 'An AI summary or review request is already in progress. Please try again shortly'],
      ];
      for (const [actual, expected] of templateSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }
      for (const label of [...Object.values(RISK_STATE_LABEL), ...Object.values(RISK_ACTION_LABEL)]) {
        const translated = uiText(label);
        expect(translated, label).not.toBe(label);
        expect(HAS_ZH.test(translated), `${label} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${label} -> ${translated}`).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('未结汇余额')).toBe('未结汇余额');
      expect(uiText('计划 / 实际出运')).toBe('计划 / 实际出运');
      expect(uiText('已关联 QC 检验任务的样品不能删除')).toBe('已关联 QC 检验任务的样品不能删除');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 30 EN zero-mix closure: M1-M4 preview polish, inventory detail, fx blockers, and cross-track keys', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。；：！？（）【】「」『』《》、“”‘’]/;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    const wave30Keys = [
      // Track 5 M1-M4
      '打开预警详情',
      '打开风险详情',
      '打开季节详情',
      '打开趋势详情',
      '打开展会与线索',
      '打开交易详情',
      '打开画册',
      '打开完整详情',
      '打开采购订单',
      '打开委外加工单',
      '打开QC任务',
      '打开报价单',
      '打开组织档案',
      '打开出运详情',
      '新建采购订单',
      '新建委外加工单',
      '盘点',
      '本订单条目还没有已发出并经供应商确认的加工合同',
      '没有可退回的出库',
      '入库日期 / 库龄',
      '库存金额',
      '隔离货值',
      '退供 / 报废',
      '缸号 / 色号',
      '待检',
      '隔离中',
      '待来料检验 {0} {1}',
      '隔离待处置 {0} {1}',
      '在库 {0} {1} · 可分配 {2} {3}',
      '借样在外 {0} {1}',
      '在库 {0} {1}（已预留 {2} · 可分配 {3}）',
      '{0} {1} 可用',
      '缺少汇率：{0}',
      '{0} {1} 月末汇率',
      '{0} {1} 月末汇率（本月记账汇率）',
      '{0} 尚未到月末，月末调汇须在月末最后一天或之后登记',
      '{0} 已登记期末调汇；如需重算请先作废原记录',
      '已登记 {0} 期末调汇，不能回头登记更早月份；请先倒序作废后续月份',
      '期末调汇须按月连续登记：上一期为 {0}，本次应登记 {1}',
      '{0} 没有外币余额或结汇，无需调汇',
      '{0} 单',
      '{0} 张图',
      '规格未登记',
      '不提醒',
      '不重复',
      '提前 15 分钟',
      '提前 1 小时',
      '提前 1 天',
      // Track 4 (#640)
      '稍后在公司后台建部门后设置',
      '总经理',
      '后勤',
      '已启用',
      '请填写部门名称',
      '没有找到公司根部门，无法新建',
      '请填写小组名称并选择所属部门',
      // Track 2 (#643)
      '无法解析 AI 接口域名',
      '该岗位已停用，请选择总经理、财务、QC、后勤或留空稍后设置。',
      '业务员需归属具体业务部门，请先留空并在公司后台建部门后设置。',
      // Track 1 (#645)
      '该到账已关联信用证 {0} 第 {1} 次交单，不能归属给其他客户',
      '该到账已关联信用证 {0} 第 {1} 次交单，归属非本信用证订单金额不得侵占信用证承付额度',
      '该到账已关联信用证 {0} 第 {1} 次交单，不能核销其他客户应收',
      '该到账已关联信用证 {0} 第 {1} 次交单，核销非本信用证应收金额不得侵占信用证承付额度',
    ];

    for (const key of wave30Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      const samples: Array<[string, string]> = [
        [uiText('打开预警详情'), 'Open alert details'],
        [uiText('打开风险详情'), 'Open risk details'],
        [uiText('打开季节详情'), 'Open season details'],
        [uiText('打开趋势详情'), 'Open trend details'],
        [uiText('打开展会与线索'), 'Open trade show & leads'],
        [ui`返回${uiText('季节性与趋势')}`, 'Back to Seasons & trends'],
        [ui`返回${uiText('采购管理')}`, 'Back to Purchasing'],
        [ui`新建${uiText('采购订单')}`, 'Create New Purchase order'],
        [ui`新建${uiText('委外加工单')}`, 'Create New Outsourcing order'],
        [uiText('已完成'), 'Completed'],
        [ui`可用 ${6600} ${uiText('粒')}`, 'Available 6600 pcs'],
        [ui`待来料检验 ${120} ${uiText('米')}`, 'Pending incoming QC 120 m'],
        [ui`隔离待处置 ${80} ${uiText('件')}`, 'Quarantined 80 pcs'],
        [ui`在库 ${100} ${uiText('粒')} · 可分配 ${60} ${uiText('粒')}`, 'On hand 100 pcs · Allocatable 60 pcs'],
        [ui`在库 ${100} ${uiText('粒')}（已预留 ${40} · 可分配 ${60}）`, 'On hand 100 pcs (Reserved 40 · Allocatable 60)'],
        [uiText('盘点'), 'Stock count'],
        [uiText('本订单条目还没有已发出并经供应商确认的加工合同'), 'No issued and supplier-confirmed processing contract exists for this order line yet'],
        [uiText('没有可退回的出库'), 'No returnable stock issues'],
        [uiText('入库日期 / 库龄'), 'Receipt date / Age'],
        [uiText('库存金额'), 'Inventory value'],
        [uiText('缸号 / 色号'), 'Dye lot / Shade'],
        [uiText('无'), 'None'],
        [ui`缺少汇率：${uiText('2026-11 EUR 月末汇率')}`, 'Missing FX rate: 2026-11 EUR month-end rate'],
        [ui`缺少汇率：${[uiText('2026-10 EUR 月末汇率（本月记账汇率）'), uiText('2026-11 EUR 月末汇率')].join(', ')}`, 'Missing FX rate: 2026-10 EUR month-end rate (book rate), 2026-11 EUR month-end rate'],
        [uiText('2026-11 没有外币余额或结汇，无需调汇'), 'No foreign-currency balances or FX settlements in 2026-11; revaluation not needed'],
        [ui`${1} 单`, '1 order(s)'],
        [ui`${7} 个`, '7'],
        [ui`${3} 张图`, '3 photos'],
        [uiText('不提醒'), 'No reminder'],
        [uiText('不重复'), 'Does not repeat'],
        [uiText('提前 15 分钟'), '15 minutes before'],
        [uiText('提前 1 小时'), '1 hour before'],
        [uiText('提前 1 天'), '1 day before'],
        [uiText('未入组'), 'Not Grouped'],
        [uiText('已启用'), 'Active'],
        [uiText('稍后在公司后台建部门后设置'), 'Set later after creating departments in Company Admin'],
        [uiText('无法解析 AI 接口域名'), 'Unable to resolve the AI endpoint hostname'],
        [uiText('该岗位已停用，请选择总经理、财务、QC、后勤或留空稍后设置。'), 'This role is retired. Choose General Manager, Finance, QC, Logistics, or leave blank to set later.'],
        [uiText('业务员需归属具体业务部门，请先留空并在公司后台建部门后设置。'), 'Sales representatives must belong to a business department. Leave blank and assign after creating departments in Company Admin.'],
        [uiText('该到账已关联信用证 LC-2612-001 第 1 次交单，不能归属给其他客户'), 'This receipt is already linked to L/C LC-2612-001 Presentation 1 and cannot be assigned to another customer'],
        [uiText('该到账已关联信用证 LC-2612-001 第 1 次交单，归属非本信用证订单金额不得侵占信用证承付额度'), 'This receipt is already linked to L/C LC-2612-001 Presentation 1; amounts assigned to non-L/C orders cannot encroach on the L/C honoured amount'],
        [uiText('该到账已关联信用证 LC-2612-001 第 2 次交单，不能核销其他客户应收'), "This receipt is already linked to L/C LC-2612-001 Presentation 2 and cannot be reconciled against another customer's receivables"],
        [uiText('该到账已关联信用证 LC-2612-001 第 2 次交单，核销非本信用证应收金额不得侵占信用证承付额度'), 'This receipt is already linked to L/C LC-2612-001 Presentation 2; amounts reconciled against non-L/C receivables cannot encroach on the L/C honoured amount'],
      ];
      for (const [actual, expected] of samples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(ui`返回${uiText('季节性与趋势')}`).toBe('返回季节性与趋势');
      expect(ui`新建${uiText('采购订单')}`).toBe('新建采购订单');
      expect(ui`可用 ${6600} ${uiText('粒')}`).toBe('可用 6600 粒');
      expect(uiText('提前 1 天')).toBe('提前 1 天');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 31 EN zero-mix closure: W30-V1..V4 placeholders, inventory timeline, department traits, settings step, and cross-track keys', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。；：！？（）【】「」『』《》、“”‘’]/;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    // Concise overrides for long search placeholders (live above the Wave 26 marker)
    const wave31OverrideKeys = [
      '搜索名称、批号、位置、采购单或退货单',
      '搜索单据号、供应商、内容或来源订单',
      '搜索询价单号、内容、来源订单或供应商',
    ];
    for (const key of wave31OverrideKeys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing override in reviewedEnglish: ${key}`).toBe(true);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN override for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN override for ${key}: ${val}`).toBe(false);
      expect(val.length, `Override placeholder still too long for ${key}: ${val}`).toBeLessThanOrEqual(45);
    }

    const wave31Keys = [
      // Track 5 (W30-V1 inventory timeline + W30-V4 department traits & settings step)
      '实际入库',
      '隔离锁定',
      '批准解锁',
      '报废出库',
      '盘点调整',
      '调拨出仓',
      '调拨到仓',
      '释放预留',
      '冲回入库',
      '隔离',
      '现存 {0}→{1} / 隔离 {2}→{3}',
      '面料 QC',
      '成衣 QC',
      '营销',
      '综合支持',
      '面料 QC 或成衣 QC',
      '岗位与权限',
      // Track 3 (#675)
      '其他 MCP 客户端',
      // Track 1 (#676)
      '数据总览',
      '迁入与期初',
      '基础资料与期初账款一站式迁入',
      '顺序',
      '导入项',
      '已建记录',
      '导入客户',
      '导入供应商',
      '导入产品档案',
      '无写入权限',
      '期初旧账确认',
      '已有账款记录',
      '已确认无旧账',
      '本公司无历史未结旧账',
      '需要管理员或开票权限',
      '返回工作台',
      '已确认无历史未结旧账',
      '已取消无旧账确认',
      '开发建档步骤',
      '当前暂无可选客户',
      '可先建立客户档案，或改选「内部需求」。',
      '请业务负责人先建立客户档案，或改选「内部需求」。',
      '当前暂无可报价的客户',
      // Track 2 (#686 data-ai-guide-label & 15-module PAGE_GUIDE_PRESETS)
      '搜索开发案',
      '原地审批',
      '导出核算证据',
      '搜索成本核算',
      '搜索单据',
      '搜索票据',
      '搜索活动',
      '搜索关系档案',
      '筛选异常与冻结',
      '新建开发案或寻样',
      '发起新款打样、面料开发或寻样任务。',
      '检索开发与寻样',
      '按名称、款号或编号快速定位开发记录。',
      '切换阶段看板',
      '按开发阶段查看进度并支持拖拽流转。',
      '查看成衣开发',
      '切换至成衣打样与款式开发列表。',
      '查看面料开发',
      '切换至面料研发与规格确认列表。',
      '查看面料寻样',
      '跟进找料需求、候选面料与答复确认。',
      '登记返样实物',
      '收到工厂实样后登记编号、数量与时间。',
      '录入 QC 评审报告',
      '记录实测数据、外观缺陷与放行结论。',
      '保存需求方确认',
      'QC 通过后登记客户或内部认可意见。',
      '基于本版发起报价',
      '本版获批后一键带入报价单对外报价。',
      '基于本版直接下单',
      '本版获批后直接带入新建销售订单。',
      '转为产品档案或留档',
      '将确认版本沉淀为数字档案或正式留档。',
      '手工录入面料、成衣或辅料的标准规格档案。',
      '挑选已通过 QC 的开发版本直接转档。',
      '批量导入产品档案',
      '上传表格模板批量校验并导入数字档案。',
      '检索产品档案',
      '按编码、品名或规格快速查找产品资料。',
      '筛选面料档案',
      '集中查看面料类产品的克重、幅宽与参考价。',
      '筛选成衣档案',
      '集中查看成衣类款式规格与客户编码。',
      '筛选辅料档案',
      '集中查看纽扣、拉链等辅料规格档案。',
      '确认财务应收',
      '核对票面金额与到期日后确认入账。',
      '前往收款与核销',
      '跳转到财务台账关联到账流水核销本票。',
      '登记客户催收',
      '记录催收沟通、承诺付款日与下次跟进。',
      '检索应收票据',
      '按发票号、外部号、客户或订单快速定位。',
      '筛选待确认或逾期票',
      '快速聚焦待财务确认或已逾期的应收票据。',
      '批量导入系统启用前的历史未结应收票据。',
      '导出应收台账',
      '将当前筛选范围内的应收与账龄导出 CSV。',
      '进入财务管理查看并处理供应商应付票据。',
      '查看应收票据',
      '查看全部商业发票、账龄与催收进度。',
      '查看供应商应付',
      '切换到供应商应付汇总与财务入口。',
      '录入物料用量、损耗与工费建立参考成本。',
      '检索核算订单与来源',
      '按订单号、客户或成本依据快速查找。',
      '将当前订单核算或来源明细导出为 CSV。',
      '打开订单实际核算',
      '前往报表中心查看含费用与退税的实际毛利。',
      '切回按订单汇总的成本与利润核算视图。',
      '按订单核对参考成本、采购承诺与实际利润。',
      '查看经营汇总',
      '汇总已开票收入、采购成本与整体毛利。',
      '查看成本明细',
      '逐条追溯采购、应收与未归属付款来源。',
      '维护参考成本',
      '管理并确认单件物料与加工参考成本表。',
      '生成出运单据',
      '按出运与订单自动生成 CI、PL 等正式文件。',
      '登记外部单据',
      '手工登记提单、产地证等外部单据并传原件。',
      '签发或归档单据',
      '核对文件无误后正式签发盖章或归档原件。',
      '检索单据目录',
      '按单据号、出运号、客户或订单快速查找。',
      '导出单据台账',
      '导出当前筛选单据的版本与签发清单。',
      '查看出运单据',
      '管理全部草稿、已签发与历史单据版本。',
      '查看公司抬头',
      '核对对外单据使用的中英文公司抬头资料。',
      '针对订单、客户或供应商主动登记风险项。',
      '将预警登记为风险',
      '把系统预警转为正式风险并指定负责人跟进。',
      '接手处理风险',
      '确认接手当前风险，推进制定处置方案。',
      '填写整改措施与计划完成日期并持续跟踪。',
      '申请或确认关闭',
      '填写关闭依据结束风险，高风险需主管审批。',
      '导出风险台账',
      '将当前预警或风险处置记录导出为 CSV。',
      '查看风险预警',
      '查看逾期应收、交期延误等自动监测预警。',
      '查看风险台账',
      '跟踪已登记风险的处置方案与审批进度。',
      '关联来源订单与发票登记客诉问题及附件。',
      '提交处置审批',
      '填写折让、退货或补发方案后提交审批。',
      '审批通过后一键生成贷项通知单或退货单。',
      '贷项抵扣或退款',
      '用贷项通知单抵扣客户发票或登记实际退款。',
      '检索售后索赔',
      '按案件号、问题描述或状态快速筛选客诉。',
      '导出客诉台账',
      '将当前筛选范围内的客诉与处置记录导出。',
      '导出报表数据',
      '按当前筛选范围导出 CSV 或 Excel 表格。',
      '切换折算口径',
      '在实际结汇、月末暂估与报价预计间切换。',
      '按币种筛选统计',
      '聚焦单一币种查看销售额、毛利或账龄。',
      '打印当前报表',
      '调用浏览器打印预览输出当前分析报表。',
      '查看客户销售额',
      '按订单、出运或开票日统计各客户业绩。',
      '查看订单毛利',
      '按汇率口径与退税情况核算合同毛利率。',
      '核对含实际采购结算与费用的单笔实绩。',
      '查看应收账龄',
      '按逾期区间排查各客户未收账款风险。',
      '查看资金月报',
      '按月核对收付款、结汇、退税与净流入。',
      '查看订单进度',
      '集中排查已逾期与 7 天内到期的在手订单。',
      '统一登记客户、供应商、货代等合作组织。',
      '搜索组织与联系人',
      '按组织名、别名、编码或联系人快速查找。',
      '筛选冻结或双身份',
      '快速排查已冻结往来或客供一体组织。',
      '办理档案与风控',
      '维护组织资料、登记合规筛查或冻结往来。',
      '导出关系名录',
      '将当前筛选的组织关系与联系人导出 CSV。',
      '新建季节或展会',
      '建立季节里程碑、趋势观察或展会活动档案。',
      '录入展会线索',
      '登记展会现场交换的客户名片与采购需求。',
      '线索一键转 CRM',
      '将确认需求的展会线索直接转为客户与商机。',
      '导出季节与线索',
      '将当前季节、趋势或展会线索导出为 CSV。',
      '查看季节时间线',
      '按季度跟踪里程碑与当季在手业务汇总。',
      '查看趋势记录',
      '管理面料、颜色与工艺趋势并关联产品档案。',
      '查看展会与线索',
      '跟踪参展记录、现场线索收集与转化进度。',
      '录入活动期间、预算、目标客户与主推产品。',
      '管理活动线索',
      '跟进本活动收集的客户线索并转化至 CRM。',
      '搜索营销活动',
      '按活动名称、编号或负责人快速定位。',
      '筛选跟进逾期',
      '优先处理线索跟进已逾期的营销活动。',
      '切换活动看板',
      '按策划、进行、完成阶段总览营销活动。',
      '导出活动台账',
      '将当前筛选的营销活动与预算支出导出。',
      '新建业务日程',
      '安排跟进提醒、重复日程并关联具体单据。',
      '快速回到今天',
      '一键定位到当日业务日程与到期事项。',
      '切换周月视图',
      '按周或整月视角安排与核对业务节奏。',
      '只看我的日程',
      '过滤仅展示由我负责或参与的日程安排。',
      '刷新最新日程',
      '同步最新的业务交期与团队共享日程。',
      '换算面料长度',
      '输入数值实时换算米、码、厘米与英寸。',
      '直达常用业务计算',
      '快速进入退税定价、成本核算与报表工具。',
      '切换外观与语言',
      '调整浅色/深色主题、界面密度与中英文。',
      '管理账号安全',
      '修改登录密码、换绑邮箱或下线其他设备。',
      '管理 Agent 连接',
      '配置短期或长期 MCP 凭据接入外部助手。',
      '查看 Agent 记录',
      '审计外部与内置助手在账号下的执行留痕。',
      '查看个人资料',
      '核对姓名、所属部门、小组与头像设置。',
    ];

    for (const key of wave31Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      const samples: Array<[string, string]> = [
        [uiText('搜索名称、批号、位置、采购单或退货单'), 'Search name, batch, location, PO, or return'],
        [uiText('搜索单据号、供应商、内容或来源订单'), 'Search doc, supplier, item, or order'],
        [uiText('搜索询价单号、内容、来源订单或供应商'), 'Search RFQ, item, order, or supplier'],
        [ui`可用 ${6600} / 累计入库 ${6600} ${uiText('粒')}`, 'Available 6600 / Total received 6600 pcs'],
        [ui`可用 ${2380} / 累计入库 ${2380} ${uiText('米')}`, 'Available 2380 / Total received 2380 m'],
        [ui`${uiText('采购订单')}列表`, 'Purchase order List'],
        [ui`${uiText('委外加工单')}列表`, 'Outsourcing order List'],
        [uiText('实际入库'), 'Received'],
        [uiText('隔离锁定'), 'Quarantine hold'],
        [uiText('批准解锁'), 'Quarantine released'],
        [uiText('报废出库'), 'Scrapped'],
        [uiText('盘点调整'), 'Count adjustment'],
        [uiText('调拨出仓'), 'Transfer out'],
        [uiText('调拨到仓'), 'Transfer in'],
        [uiText('释放预留'), 'Release reservation'],
        [uiText('冲回入库'), 'Receipt reversed'],
        [uiText('隔离'), 'Quarantined'],
        [ui`现存 ${10}→${8} / 隔离 ${0}→${2}`, 'On hand 10→8 / Quarantined 0→2'],
        [uiText('面料 QC'), 'Fabric QC'],
        [uiText('成衣 QC'), 'Garment QC'],
        [uiText('营销'), 'Marketing'],
        [uiText('综合支持'), 'General support'],
        [uiText('面料 QC 或成衣 QC'), 'Fabric QC or Garment QC'],
        [uiText('岗位与权限'), 'Roles & permissions'],
        [uiText('其他 MCP 客户端'), 'Other MCP clients'],
        [uiText('迁入与期初'), 'Migration & opening'],
        [uiText('基础资料与期初账款一站式迁入'), 'Base data & opening balance migration'],
        [uiText('本公司无历史未结旧账'), 'This company has no prior open balances'],
        [uiText('可先建立客户档案，或改选「内部需求」。'), 'Create a customer record first, or switch to "Internal need".'],
        [uiText('当前暂无可报价的客户'), 'No customers available for quotation yet'],
        [uiText('原地审批'), 'Inline approval'],
        [uiText('新建开发案或寻样'), 'New development or sourcing'],
        [uiText('管理 Agent 连接'), 'Agent connections'],
        [uiText('换算面料长度'), 'Convert fabric length'],
      ];
      for (const [actual, expected] of samples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(ui`${uiText('采购订单')}列表`).toBe('采购订单列表');
      expect(uiText('岗位与权限')).toBe('岗位与权限');
      expect(uiText('面料 QC 或成衣 QC')).toBe('面料 QC 或成衣 QC');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 32: covers W31-NEW-3/4/5 EN catalogue keys with zero duplicates, zero conflicts, and zero CJK/fullwidth leakage', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff01-\uff5e]/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    const wave32Keys = [
      '组织归属',
      '公司响应不完整或身份、来源不一致',
      '采购单价须为最多四位小数的非负数',
      '原料「{0}（{1}）」正被启用中的核价标准（{2}）引用，请先停用或调整相关核价标准后再删除',
      '只有申请人或当前风险负责人可以撤回申请',
      '订单条目→订单',
      '发票→订单',
      '核销明细→发票/到账',
      '采购合同→订单',
      '出运→CI',
      '到账流水→公司账户',
      '生产→订单',
      '生产→采购合同',
      '单据→出运',
      '订单→客户',
      '采购合同→供应商',
      '发票→客户',
      '质检任务→来源对象',
    ];

    for (const key of wave32Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      expect(uiText('组织归属')).toBe('Organization');
      expect(uiText('公司响应不完整或身份、来源不一致')).toBe('Company response is incomplete or has an identity/origin mismatch');
      expect(uiText('采购单价须为最多四位小数的非负数')).toBe('Purchase unit price must be a non-negative number with up to 4 decimal places');
      expect(uiText('原料「桑蚕丝（silk）」正被启用中的核价标准（STD-1）引用，请先停用或调整相关核价标准后再删除')).toBe(
        'Material "桑蚕丝 (silk)" is referenced by active costing standards (STD-1); disable or update those standards before deleting',
      );
      expect(uiText('只有申请人或当前风险负责人可以撤回申请')).toBe(
        'Only the requester or the current risk owner can withdraw this request',
      );
      expect(uiText('订单条目→订单')).toBe('Order line → Order');
      expect(uiText('质检任务→来源对象')).toBe('QC task → Source record');
      writeDevice('locale', 'zh-CN');
      expect(uiText('组织归属')).toBe('组织归属');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 33: covers W32-NEW-1..3 drawer capsule avoidance, Xiaozhu suggestions/sources, approval kinds, pricing & data scope EN parity', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff01-\uff5e]/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    // 1. W32-NEW-1: patterns.css drawer avoidance rules + scrollbar redline preserved
    const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');
    expect(patternsCss).toContain('.mist-root:has(> .mist-drawer) .mist-ai-capsule { right: 434px; }');
    expect(patternsCss).toContain('.mist-root:has(> .mist-drawer[data-size="lg"]) .mist-ai-capsule { right: 594px; }');
    expect(patternsCss).toContain('.mist-root:has(> .mist-drawer) .mist-ai-capsule { bottom: calc(80px + env(safe-area-inset-bottom)); }');
    expect(patternsCss).toContain('html, body, .mist-root, .mist-root * { scrollbar-width: none; scrollbar-gutter: auto; }');

    // 2. AST duplicate-key check across services/locales/en-US-reviewed.ts
    const reviewedPath = path.resolve(__dirname, '../../services/locales/en-US-reviewed.ts');
    const reviewedSrc = fs.readFileSync(reviewedPath, 'utf8');
    const sf = ts.createSourceFile(reviewedPath, reviewedSrc, ts.ScriptTarget.Latest, true);
    const seenKeys = new Set<string>();
    const dupKeys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'reviewedEnglish' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        for (const prop of node.initializer.properties) {
          if (ts.isPropertyAssignment(prop) && (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name))) {
            const k = prop.name.text;
            if (seenKeys.has(k)) dupKeys.push(k);
            seenKeys.add(k);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(dupKeys).toEqual([]);

    const wave33Keys = [
      '根据当前事实建议下一步',
      '哪些信息还需要核实',
      '订单审批',
      '报价偏差',
      '采购审批',
      '合同变更',
      '索赔方案',
      '风险处置',
      '在制承接',
      '让步接收',
      '低于标准',
      '见报表中心 · 订单核算',
      '面料标准参数 V{0}：成本加成 {1}%、佣金 {2}%（{3} 起生效）',
      '成衣标准参数 V{0}：成本加成 {1}%、佣金 {2}%（{3} 起生效）',
      // Track 3 (#744)
      '数据关联问题',
      '关联开发案不可见或不存在',
      '关联索样申请不可见或不存在',
      '已离港但没有有效的 CI',
      '未归属公司银行账户',
      '原件操作未完成',
      '法定数量',
      '第二数量',
      '全部颜色',
      '出运没有明细',
      '出运明细的订单条目不可用',
      '尚未装箱：法定数量（千克）须取装箱净重',
      '款号 {0}：请先核对每件面料的颜色',
      '款号 {0}：装箱颜色数量与出运数量不一致',
      '款号 {0} 尚未建立商品归类',
      '商品项 {0} 项，超过一份报关单 {1} 项上限，请拆分出运',
      // Track 1 (#748)
      '客户已停用，不能关联索样申请',
      '客户已停用，不能新建索样申请',
      '报价截止日不能晚于需求交期',
      '开发案已结案，不能再询价',
      '开发案不存在',
    ];

    for (const key of wave33Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    // 3. Verify every Chinese suggestion string in WorkspaceApp.tsx buildAiSuggestions translates cleanly
    const workspaceSrc = fs.readFileSync(path.resolve(__dirname, '../../dev-ui-preview/mist-atelier/app/WorkspaceApp.tsx'), 'utf8');
    const suggBlock = workspaceSrc.match(/function buildAiSuggestions[\s\S]*?\n\}/)?.[0] ?? '';
    const suggStrings = [...new Set([...suggBlock.matchAll(/'([^']+)'/g)].map(m => m[1]))].filter(s => HAS_ZH.test(s));
    expect(suggStrings.length).toBeGreaterThan(50);

    try {
      writeDevice('locale', 'en-US');

      for (const s of suggStrings) {
        const translated = uiText(s);
        expect(HAS_ZH.test(translated), `untranslated buildAiSuggestions string: ${s} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `fullwidth in buildAiSuggestions translation: ${s} -> ${translated}`).toBe(false);
      }

      // 4. Verify all APPROVAL_KIND_LABEL values translate cleanly in en-US
      for (const [kind, label] of Object.entries(APPROVAL_KIND_LABEL)) {
        const translated = uiText(label);
        expect(HAS_ZH.test(translated), `untranslated APPROVAL_KIND_LABEL.${kind}: ${label} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `fullwidth in APPROVAL_KIND_LABEL.${kind}: ${label} -> ${translated}`).toBe(false);
      }

      // 5. Verify W32-NEW-3 runtime outputs (AdminAccounts dataScopePreview templates, PricingPage params & quote row)
      const samples: Array<[string, string]> = [
        [uiText('保存时未设置标准参数'), 'Standard parameters were not configured when saved'],
        [ui`第 ${1} 行`, 'Row 1'],
        [uiText('米'), 'm'],
        [uiText('低于标准'), 'Below standard'],
        [uiText('见报表中心 · 订单核算'), 'See Reports · Order accounting'],
        [uiText(pricingParamsText({ id: 'p1', family: 'fabric', version: 2, profitMargin: 18, commissionRate: 3, effectiveFrom: '2026-06-01' })), 'Fabric standard parameters V2: markup 18%, commission 3% (effective 2026-06-01)'],
        [uiText(pricingParamsText({ id: 'p2', family: 'garment', version: 1, profitMargin: 20, commissionRate: 5, effectiveFrom: '2026-01-01' })), 'Garment standard parameters V1: markup 20%, commission 5% (effective 2026-01-01)'],
        [ui`整个「${'Fabric Dept'}」及下级部门（部门主管自动派生审批与管理权限）`, 'All of "Fabric Dept" and sub-departments (department head approval & management scope)'],
        [ui`本人及「${'Fabric Dept'}」业务线`, 'Own records and "Fabric Dept" line'],
        [ui`小组（${'Team A, Team B'}）`, 'Team (Team A, Team B)'],
        [uiText('报价偏差'), 'Quotation deviation'],
        [uiText('订单审批'), 'Order approval'],
        [uiText('根据当前事实建议下一步'), 'Suggest next steps based on current facts'],
        [uiText('哪些信息还需要核实'), 'What information still needs verification'],
        [uiText('关联开发案不可见或不存在'), 'Linked development is unavailable or missing'],
        [uiText('关联索样申请不可见或不存在'), 'Linked sample request is unavailable or missing'],
        [uiText('原件操作未完成'), 'Original file operation failed'],
        [uiText('款号 ST-01 尚未建立商品归类'), 'Style ST-01 has no HS classification yet'],
        [uiText('商品项 55 项，超过一份报关单 50 项上限，请拆分出运'), '55 customs items exceed the 50-item limit per declaration; split the shipment'],
        [uiText('客户已停用，不能关联索样申请'), 'Customer is archived and cannot be linked to a sample request'],
        [uiText('报价截止日不能晚于需求交期'), 'Quote deadline cannot be later than the required delivery date'],
        [uiText('开发案已结案，不能再询价'), 'Development is closed and cannot be quoted again'],
      ];
      for (const [actual, expected] of samples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }

      // 6. Verify AssistantDrawer translates m.sources and suggestion chips (and sends translated chip text)
      const onSend = vi.fn();
      const drawerHost = document.createElement('div');
      document.body.append(drawerHost);
      const drawerRoot = createRoot(drawerHost);
      try {
        act(() => {
          drawerRoot.render(
            <MistRoot>
              <AssistantDrawer
                open
                onClose={() => {}}
                messages={[{ role: 'assistant', content: 'Ready.', sources: ['当前公司'] }]}
                suggestions={['根据当前事实建议下一步', '哪些信息还需要核实']}
                onSend={onSend}
              />
            </MistRoot>,
          );
        });
        const srcText = document.body.querySelector('.mist-msg-src')?.textContent ?? '';
        expect(srcText).toContain('Current Company');
        expect(HAS_ZH.test(srcText)).toBe(false);
        const chipButtons = [...document.body.querySelectorAll<HTMLButtonElement>('.mist-sugg button')];
        expect(chipButtons.map(b => b.textContent)).toEqual([
          'Suggest next steps based on current facts',
          'What information still needs verification',
        ]);
        act(() => { chipButtons[0].click(); });
        expect(onSend).toHaveBeenCalledWith('Suggest next steps based on current facts');
      } finally {
        act(() => drawerRoot.unmount());
        drawerHost.remove();
      }
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 34: covers W33-NEW-1..3 and Tracks 1-4 EN catalogue keys with zero duplicates, zero conflicts, and zero CJK/fullwidth/permission-code leakage', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const HAS_PERM_CODE = /\b[a-z_]+:[a-z_:]+\b/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    // AST duplicate-key check across services/locales/en-US-reviewed.ts
    const reviewedPath = path.resolve(__dirname, '../../services/locales/en-US-reviewed.ts');
    const reviewedSrc = fs.readFileSync(reviewedPath, 'utf8');
    const sf = ts.createSourceFile(reviewedPath, reviewedSrc, ts.ScriptTarget.Latest, true);
    const seenKeys = new Set<string>();
    const dupKeys: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'reviewedEnglish' &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        for (const prop of node.initializer.properties) {
          if (ts.isPropertyAssignment(prop) && (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name))) {
            const k = prop.name.text;
            if (seenKeys.has(k)) dupKeys.push(k);
            seenKeys.add(k);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(dupKeys).toEqual([]);

    const wave34Keys = [
      // W33-NEW-1..3
      '早上好',
      '本地操作员',
      '输入非负长度',
      '填写长宽高与整数箱数',
      '输入任一克重',
      '输入大于零的细度',
      '输入金额',
      '英支 Ne',
      '公支 Nm',
      '旦尼尔 D',
      '折人民币',
      '{0}（{1} 月末）',
      '染整',
      '尾检',
      '本周完成',
      '本月完成',
      '{0} 移至{1}',
      '{0} 已移至{1}',
      '{0} · 原完工数量 {1} {2}（{3}）。原记录保留在撤回留痕中。',
      '标准成本加成率须为 0–{0} 之间的数字，最多两位小数',
      '标准佣金率须为 0–{0} 之间的数字，最多两位小数',
      '请选择生效日',
      '生效日不能早于今天；参数不追溯已保存的定价记录',
      '请填写调整原因',
      '仅管理层（定价管理权限）可修改标准参数',
      '正在保存，请稍候',
      '尚未设置标准参数',
      '未能保存标准参数',
      '已新增{0}标准参数版本；已保存的定价记录不变',
      '待生效：V{0} 加成 {1}% · 佣金 {2}%（{3} 起）',
      // Track 4 (#777)
      '当前实时连接过多，请关闭部分页面后重试',
      '当前实时连接已达上限，请稍后重试',
      '当前设备已退出，请重新登录',
      // Track 2 (#779)
      '文件大小超过 {0} MB 上限，请拆分后重新导入',
      '工作表数据超出最大解析范围（{0} 行 × {1} 列），请清理多余行列后重试',
      '工作表单元格数量超出解析上限，请拆分文件或清理空白行列后重试',
      'CSV 引号结束后存在无效内容。',
      'CSV 单元格引号位置无效。',
      'CSV 引号未闭合，请检查文件。',
      'CSV 包含重复的业务列。',
      '请提供日期、付款方、金额、币种、附言五列。',
      '流水数量须为1至2000行。',
      '第 {0} 行的日期、付款方、金额或币种无效。',
      '第 {0} 行的金额无效。',
      '下载{0}模板',
      '共 {0} 行',
      '仅显示前 {0} 行',
      '存在 {0} 处无效日期，请修正后重新导入',
      '导入未执行，共 {0} 行不通过（行号按表格计，第 1 行为表头）：',
      '……另有 {0} 行',
      '{0}未填写',
      '{0}须为 YYYY-MM-DD',
      '{0}须为非负数字',
      '{0}须为非负整数',
      '类别须为 成衣 / 面料 / 辅料',
      '供应商“{0}”不存在，请先导入供应商',
      '客户经理“{0}”不是本公司成员',
      '客户经理“{0}”有重名成员，请改填账号',
      '填写了联系方式但缺少联系人姓名',
      '无法确定客户经理',
    ];

    for (const key of wave34Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      const samples: Array<[string, string]> = [
        [uiText('早上好'), 'Good morning'],
        [uiText('本地操作员'), 'Local Operator'],
        [uiText('输入非负长度'), 'Enter a non-negative length'],
        [uiText('填写长宽高与整数箱数'), 'Enter L/W/H and a whole number of cartons'],
        [uiText('输入任一克重'), 'Enter either fabric weight'],
        [uiText('输入大于零的细度'), 'Enter a yarn count greater than 0'],
        [uiText('输入金额'), 'Enter an amount'],
        [uiText('英支 Ne'), 'Cotton count (Ne)'],
        [uiText('公支 Nm'), 'Metric count (Nm)'],
        [uiText('旦尼尔 D'), 'Denier (D)'],
        [uiText('染整'), 'Dyeing & finishing'],
        [uiText('尾检'), 'Final inspection'],
        [uiText('标准成本加成率须为 0–200 之间的数字，最多两位小数'), 'Standard markup rate must be a number between 0 and 200 with up to 2 decimal places'],
        [uiText('标准佣金率须为 0–50 之间的数字，最多两位小数'), 'Standard commission rate must be a number between 0 and 50 with up to 2 decimal places'],
        [uiText('尚未设置标准参数'), 'No standard parameters set yet'],
        [uiText('当前实时连接过多，请关闭部分页面后重试'), 'Too many active live connections. Close some tabs and try again'],
        [uiText('当前实时连接已达上限，请稍后重试'), 'Live connection limit reached. Please try again later'],
        [uiText('当前设备已退出，请重新登录'), 'This device has been signed out. Please sign in again'],
        [uiText('文件大小超过 16 MB 上限，请拆分后重新导入'), 'File exceeds the 16 MB size limit. Split the file and import again'],
        [uiText('工作表数据超出最大解析范围（20000 行 × 200 列），请清理多余行列后重试'), 'Sheet exceeds the maximum supported range (20000 rows × 200 columns). Trim extra rows or columns and try again'],
        [uiText('存在 3 处无效日期，请修正后重新导入'), '3 invalid date(s) found. Fix them and import again'],
        [uiText('供应商“North Mill”不存在，请先导入供应商'), 'Supplier "North Mill" does not exist. Import suppliers first'],
      ];
      for (const [actual, expected] of samples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }
      writeDevice('locale', 'zh-CN');
      expect(uiText('早上好')).toBe('早上好');
      expect(uiText('当前实时连接过多，请关闭部分页面后重试')).toBe('当前实时连接过多，请关闭部分页面后重试');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 35: covers W34-NEW-1..3 and Tracks 1-4 additions with zero duplicates, conflicts, Chinese/fullwidth/permission-code leaks', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】《》“”‘’、]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    const wave35Keys = [
      // W34-NEW-1 & MarketingPage completion
      '截至 {0} · 按币种分别统计',
      '按币种分别统计',
      '同币种产出 / 费用',
      '已成交（线索实际额）',
      '转出商机（预计）',
      '{0} 倍',
      '开始活动',
      '暂停活动',
      '完成活动',
      '取消活动',
      '恢复活动',
      '没有营销写权限',
      '仅策划中或暂停的活动可编辑',
      '需要邮件权限',
      '本活动线索没有邮箱',
      // Track 4 (#812): PdfPreviewDialog & W34-NEW-3 MistDev.state
      '单据预览',
      '下载 PDF',
      '无法直接打印',
      '当前环境无法直接调起打印，请先下载 PDF 后打印',
      '开发通知单',
      '成果已留档',
      '已认可',
      '待改版',
      '本版不采用',
      'QC 不通过 · 已重新打样',
      '有保留通过 · 待确认',
      'QC 待复评',
      '待 QC 认领',
      '待后续安排',
      '前道打样中',
      '待工厂试样',
      '工厂制作中',
      // Track 1 (#817)
      '直采成品',
      // Track 2 (#819)
      '后整理“{0}”需填写大于零的复合材料价',
      '核价查看权限',
      '当前账号无权读取面料核价标准与执行核价计算（需核价查看权限）',
      'finishAddonBackingPrices 须为以后整理 id 为键、复合材料价（CNY/米）为值的对象',
      // Track 3 (#822)
      '包含未收录的权限项，请刷新权限目录后重试。',
    ];

    for (const key of wave35Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      // W34-NEW-1: DashboardPage aging subtitle must not be hijacked by greedy "截至 {0}"
      expect(ui`截至 ${'2026-12-13'} · 按币种分别统计`).toBe('As of 2026-12-13 · By currency');
      expect(uiText('截至 2026-12-13 · 按币种分别统计')).toBe('As of 2026-12-13 · By currency');

      // W34-NEW-2: MarketingPage campaign status segmented options
      const statusSamples: Array<[string, number, string]> = [
        ['全部', 2, 'All · 2'],
        ['策划中', 0, 'Planning · 0'],
        ['进行中', 1, 'In Progress · 1'],
        ['已暂停', 1, 'Paused · 1'],
        ['已完成', 0, 'Completed · 0'],
        ['已取消', 0, 'Cancelled · 0'],
      ];
      for (const [label, count, expected] of statusSamples) {
        const rendered = `${uiText(label)} · ${count}`;
        expect(rendered, label).toBe(expected);
        expect(HAS_ZH.test(rendered), rendered).toBe(false);
      }

      // W34-NEW-3 & Tracks 1-4 runtime translation checks
      const samples: Array<[string, string]> = [
        [uiText('直采成品'), 'Direct-sourced finished fabric'],
        [uiText('后整理“贴膜复合”需填写大于零的复合材料价'), 'Finishing "贴膜复合" requires a backing material price greater than 0'],
        [uiText('核价查看权限'), 'Costing view permission'],
        [uiText('包含未收录的权限项，请刷新权限目录后重试。'), 'Contains unrecognized permissions. Refresh the permission catalog and try again.'],
        [uiText('单据预览'), 'Document preview'],
        [uiText('下载 PDF'), 'Download PDF'],
        [uiText('无法直接打印'), 'Unable to print directly'],
        [uiText('当前环境无法直接调起打印，请先下载 PDF 后打印'), 'Direct printing is unavailable in this environment. Download the PDF to print it'],
        [uiText('开发通知单'), 'Development notice'],
        [uiText('成果已留档'), 'Outcome archived'],
        [uiText('QC 不通过 · 已重新打样'), 'QC failed · Resampling'],
        [uiText('有保留通过 · 待确认'), 'Passed with remarks · Pending confirmation'],
        [uiText('前道打样中'), 'Upstream sampling in progress'],
        [ui`${'2.5'} 倍`, '2.5x'],
      ];
      for (const [actual, expected] of samples) {
        expect(actual).toBe(expected);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(ui`截至 ${'2026-12-13'} · 按币种分别统计`).toBe('截至 2026-12-13 · 按币种分别统计');
      expect(uiText('直采成品')).toBe('直采成品');
      expect(uiText('单据预览')).toBe('单据预览');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 36: seals W35-NEW-1a/1b (100.0/100.0), MistDev/seed statuses, Track 2 shipping plan copy, and Track 1 AI guide presets', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】《》“”‘’、]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    // W35-NEW-1b: en-US.json:698 exact concise status + unshifted neighbors
    expect(english['QC 待评审']).toBe('Pending QC review');
    expect(english['整改中 · 待复检']).toBe('Under rectification · Pending recheck');
    expect(english['创建开发案']).toBe('Create development case');
    expect(english['更多']).toBe('More');

    const wave36Keys = [
      // W35-NEW-1a & remaining MistDev.state / mistSeed statuses
      '待新样复验',
      '实物已返样',
      'QC 中',
      '未返样，无 QC',
      '寻样中',
      '待发起人确认',
      '采购中',
      // Track 2 (#863 + mistShippingPlan.ts:486)
      '出运明细与所选出运计划没有重合条目，不能关联该计划',
      '出运明细数量超过出运计划对应条目的计划数量',
      '由出运计划 {0} 部分转出运自动保留余量计划 {1}',
      '收货方或运输方式与来源合同不符',
      '修改既有出运单不能重新关联其他出运计划',
      // Track 1 AI guide presets & labels
      '填写开发对象名称',
      '选择对应客户',
      '进入下一步',
      '创建正式开发案',
      '暂存开发草稿',
      '按步骤完成建档',
      '办理期末调汇',
      '执行期末结账',
      '提交供应商结算',
      '检索应付单据',
      '填写公司中文抬头',
      '填写公司英文抬头',
      '补充出口与收款信息',
      '进入迁入与期初',
      '刷新公司数据',
      '切换迁入与期初',
      '查看数据总览',
      '导入客户资料',
      '导入供应商资料',
      '确认无历史旧账',
      '返回数据总览',
      '查看履行中订单',
      '排查逾期订单',
      '跟进逾期应收',
      '处理待办风险',
      '查看账龄明细',
      '切换团队看板',
      '返回业务全景',
      '刷新业务数据',
      '保存银行账户',
      '团队看板',
      '账号管理',
      '印章管理',
      '搜索应付单据',
      '结算',
      '待登记来源',
      '反结账',
    ];

    for (const key of wave36Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      const samples: Array<[string, string]> = [
        [uiText('QC 待评审'), 'Pending QC review'],
        [uiText('待新样复验'), 'Pending re-sample inspection'],
        [uiText('实物已返样'), 'Sample returned'],
        [uiText('QC 中'), 'In QC'],
        [uiText('未返样，无 QC'), 'Not returned, no QC'],
        [uiText('寻样中'), 'Sourcing'],
        [uiText('待发起人确认'), 'Pending requester confirmation'],
        [uiText('采购中'), 'In procurement'],
        [uiText('整改中 · 待复检'), 'Under rectification · Pending recheck'],
        [uiText('出运明细与所选出运计划没有重合条目，不能关联该计划'), 'Shipment lines do not overlap with the selected shipping plan and cannot be linked'],
        [uiText('出运明细数量超过出运计划对应条目的计划数量'), 'Shipment line quantity exceeds the planned quantity on the shipping plan'],
        [ui`由出运计划 ${'SPL-2026-00001'} 部分转出运自动保留余量计划 ${'SPL-2026-00002'}`, 'Remaining plan SPL-2026-00002 auto-created from partial conversion of shipping plan SPL-2026-00001'],
        [uiText('收货方或运输方式与来源合同不符'), 'Consignee or shipping mode does not match the source contract'],
        [uiText('修改既有出运单不能重新关联其他出运计划'), 'Cannot relink an existing shipment to a different shipping plan'],
        [uiText('结算'), 'Settlement'],
        [uiText('待登记来源'), 'Unbilled sources'],
        [uiText('填写公司中文抬头'), 'Enter Chinese legal name'],
        [uiText('确认无历史旧账'), 'Confirm no opening balance'],
        [uiText('查看履行中订单'), 'View active orders'],
      ];
      for (const [actual, expected] of samples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('QC 待评审')).toBe('QC 待评审');
      expect(uiText('待新样复验')).toBe('待新样复验');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 37: seals W36-NEW-2 (DevRounds / mistDevelopmentCompare all 10 statuses & flags) and Wave 37 Tracks 1–4 copy with zero conflicts or Chinese remnants', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】《》“”‘’、]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    const wave37Keys = [
      // W36-NEW-2: DevRounds / mistDevelopmentCompare missing statuses, flags & comparison labels
      '待返样',
      '小版本',
      '已留档',
      '未编号轮次',
      '时间无效',
      '未返样',
      '未登记编号',
      '单位未登记',
      '尚无确认',
      '客户意见',
      '轮次',
      '返样',
      '评审人 / 时间',
      'QC 意见',
      '最新确认',
      '实物形态 / 颜色',
      '目标成分（非实测）',
      '目标克重（非实测）',
      '目标幅宽（非实测）',
      '打样尺码',
      '本厂要求',
      // Track 3 (#899)
      '来源产品已不可见',
      '保留原始参考记录，不猜配其他产品。',
      '来源开发版本已不可见',
      '保留原始参考记录，不猜配其他开发版本。',
      '来源已不可见',
      '保留原始参考记录，不猜配其他来源。',
      '（已取消）',
      '（已作废）',
      '来源订单已取消，不能关联参考成本',
      '来源订单已作废，不能关联参考成本',
      '来源产品档案已归档，不能关联参考成本',
      // Track 1 (#900)
      '去采购收货',
      '进入来料 QC',
      '待仓库放行',
      '已放行入库',
      '已通过',
      '已到港',
      '待指定',
      '返回开发案',
      '面料直采：成品采购 → 直采收货 → 来料检验 → 出运',
      '面料直采：成品采购 → 直采收货 → 来料检验 → 内部交付',
      '{0} 张已批',
      '{0} / {1} 已批',
      '{0} {1} 已收齐',
      '已收 {0} / {1} {2}',
      '{0} / {1} 已放行',
      '{0} 结论 NOK，需要复检或由仓库拒收处理。',
      '{0} 有保留通过，须由业务确认接受后再放行。',
      '采购被退回',
      '{0} 审批被退回，需要修改后重新提交。',
      '未排出运',
      '客户已签收 {0} {1}',
      '已到港 {0} {1}',
      '已离港 {0} / {1} {2}',
      '已接收 {0} / {1} {2}',
      // Track 2 (AST diff scan of repository.ts)
      '任务已达到模型轮次上限',
      '任务已更新，请核对状态',
      // Track 4 (#901)
      '查看全部供应商',
      // Red-team diff audit closure (#924)
      '适用于',
      '尚未开立生产',
      '成衣：产前样 → 面辅料 → 开裁 → 生产检验 → 完工登记 → 出运',
      '面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 出运',
      '面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 内部交付',
      '模型服务暂不可用，请重试',
      '模型调用失败',
      '成品计价单位',
      '请填写成品计价单位',
    ];

    for (const key of wave37Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      writeDevice('locale', 'en-US');
      // All 10 mistDevelopmentCompare versionTimelineStatus labels + 3 flags must render concise English with 0 Chinese remnants
      const compareStatusesAndFlags: Array<[string, string]> = [
        ['待返样', 'Awaiting sample return'],
        ['待 QC 认领', 'Awaiting QC assignment'],
        ['QC 中', 'In QC'],
        ['整改待复检', 'Correction Pending Re-inspection'],
        ['QC 不通过', 'QC Failed'],
        ['已重新打样', 'Re-sampled'],
        ['不采用', 'Rejected'],
        ['待确认', 'Awaiting confirmation'],
        ['认可', 'Approved'],
        ['需修改', 'Needs changes'],
        ['需关注', 'Need to pay attention'],
        ['小版本', 'Minor version'],
        ['已留档', 'Archived'],
      ];
      for (const [zh, expected] of compareStatusesAndFlags) {
        const actual = uiText(zh);
        expect(actual, zh).toBe(expected);
        expect(HAS_ZH.test(actual), `${zh} -> ${actual}`).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), `${zh} -> ${actual}`).toBe(false);
        expect(HAS_PERM_CODE.test(actual), `${zh} -> ${actual}`).toBe(false);
      }

      // Wave 37 Tracks 1–4 runtime static & interpolated translation checks
      const w37RuntimeSamples: Array<[string, string]> = [
        [uiText('去采购收货'), 'Record purchase receipt'],
        [uiText('进入来料 QC'), 'Open incoming QC'],
        [uiText('待仓库放行'), 'Pending warehouse release'],
        [uiText('已放行入库'), 'Released to stock'],
        [uiText('返回开发案'), 'Back to development'],
        [uiText('面料直采：成品采购 → 直采收货 → 来料检验 → 出运'), 'Direct fabric: Finished purchase → Direct receipt → Incoming QC → Shipment'],
        [ui`${2} 张已批`, '2 approved'],
        [ui`${1} / ${2} 已批`, '1 / 2 approved'],
        [ui`${500} ${'m'} 已收齐`, '500 m fully received'],
        [ui`已收 ${200} / ${500} ${'m'}`, 'Received 200 / 500 m'],
        [ui`${1} / ${2} 已放行`, '1 / 2 released'],
        [ui`${'IQC-01'} 结论 NOK，需要复检或由仓库拒收处理。`, 'IQC-01 failed (NOK); re-inspection or warehouse rejection required.'],
        [ui`${'IQC-02'} 有保留通过，须由业务确认接受后再放行。`, 'IQC-02 passed with remarks; sales acceptance is required before release.'],
        [uiText('任务已达到模型轮次上限'), 'Task reached the model turn limit'],
        [uiText('任务已更新，请核对状态'), 'Task was updated; please check its status'],
        [uiText('来源产品已不可见'), 'Source product is no longer visible'],
        [uiText('来源开发版本已不可见'), 'Source development version is no longer visible'],
        [uiText('来源已不可见'), 'Source is no longer visible'],
        [uiText('（已取消）'), '(Cancelled)'],
        [uiText('（已作废）'), '(Void)'],
        [uiText('来源订单已取消，不能关联参考成本'), 'Source order is cancelled and cannot be linked to a reference cost'],
        [uiText('来源订单已作废，不能关联参考成本'), 'Source order is void and cannot be linked to a reference cost'],
        [uiText('来源产品档案已归档，不能关联参考成本'), 'Source product is archived and cannot be linked to a reference cost'],
        [uiText('查看全部供应商'), 'View all suppliers'],
        [uiText('适用于'), 'Applicable to'],
        [uiText('尚未开立生产'), 'No production opened yet'],
        [uiText('成衣：产前样 → 面辅料 → 开裁 → 生产检验 → 完工登记 → 出运'), 'Garment: pre-production sample → materials → cutting → production QC → completion → shipment'],
        [uiText('面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 出运'), 'Fabric: greige / dyeing → pioneer sample → production QC → completion → shipment'],
        [uiText('面料：坯布 / 染整 → 先锋样 → 生产检验 → 完工 → 内部交付'), 'Fabric: greige / dyeing → pioneer sample → production QC → completion → internal handover'],
        [uiText('模型服务暂不可用，请重试'), 'Model service temporarily unavailable, please retry'],
        [uiText('模型调用失败'), 'Model request failed'],
        [uiText('成品计价单位'), 'Finished goods pricing unit'],
        [uiText('请填写成品计价单位'), 'Please enter the finished goods pricing unit'],
      ];
      for (const [actual, expected] of w37RuntimeSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      writeDevice('locale', 'zh-CN');
      expect(uiText('待返样')).toBe('待返样');
      expect(uiText('小版本')).toBe('小版本');
      expect(uiText('查看全部供应商')).toBe('查看全部供应商');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });

  it('Wave 38: seals W37-NEW-1 (BomPage/ModuleWorkbench), W37-NEW-2 (DevDetailPage/DevNoticeCard) and Wave 38 Tracks 1–4 copy with zero conflicts or Chinese remnants', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】《》“”‘’、]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    const wave38Keys = [
      // W37-NEW-1: BomPage 新建参考成本表单缺词与校验
      '参考成本依据',
      '物料明细',
      '单位人工成本',
      '单位其他费用',
      '回执缺少准确参考记录，请核对原请求',
      '第{0}行请按物料｜数量｜单位｜损耗%｜单价填写',
      '第{0}行用量须明确填写非负数字，最多四位小数；零值请填写0',
      '第{0}行损耗须明确填写非负数字，最多四位小数；零值请填写0',
      '第{0}行单价须明确填写非负数字，最多四位小数；零值请填写0',
      '单位人工成本须明确填写非负数字，最多四位小数；零值请填写0',
      '单位其他费用须明确填写非负数字，最多四位小数；零值请填写0',
      '{0}须明确填写非负数字，最多四位小数；零值请填写0',
      // W37-NEW-2: DevDetailPage & DevNoticeCard 缺词
      '未选择版本',
      '本版 QC 通过或有保留通过后才能转为产品档案',
      '本版 QC 不通过，不能转为产品档案',
      '服装开发通知单',
      '面料试样通知单',
      '面料开发通知单',
      '本版没有轮次记录（历史版本），不能生成通知单',
      '先在 设置 › 公司档案 填写公司抬头，才能生成通知单',
      '小版本 {0} 不单独发试样通知单，沿用大版本的通知单',
      '开发案已取消，不能再生成通知单',
      '开发案已归档，不能再生成通知单',
      '开发案已结案，不能再生成通知单',
      '开发案已取消，请先恢复后继续工厂任务',
      '开发案已归档，请先恢复后继续工厂任务',
      '开发案已结案，请先恢复后继续工厂任务',
      '本工厂任务已完成，请先恢复工厂任务',
      '本工厂任务已终止，请先恢复工厂任务',
      '开发案已取消，不能再开新一轮',
      '开发案已归档，不能再开新一轮',
      '开发案已结案，不能再开新一轮',
      '面料开发没有小版本，调整请开新一轮',
      '{0} 是小版本，请在大版本 {1} 上记录小调整',
      '开发案已取消，不能再记录小调整',
      '开发案已归档，不能再记录小调整',
      '开发案已结案，不能再记录小调整',
      '本版已放弃，不能记录小调整',
      '本版已重新打样，请在新一轮版本上继续',
      '大版本须先登记返样实物，才能记录小调整',
      '大版本 QC 通过或有保留通过后，才能记录小调整',
      '本版已留档，不能再记录小调整',
      '请先选择版本',
      '已发起开票，费用已锁定，不能追加实物或寄样',
      '收费',
      '单位待登记',
      '待记录',
      '待分析',
      '未记录意见',
      '内部需求 · {0}',
      '客户要求 · 复刻',
      '客户要求 · 我方设计',
      '客户要求 · 其他',
      // Wave 38 Track 1 diff audit
      '当前公司部门归属不唯一',
      // Wave 38 Track 2 (#952 + diff audit)
      '采购承诺须由申请人以外的承诺审批人或上级领导审批，请先配置其他审批人',
      '当前账号不在当前有效审批名单',
      '{0} 报价审批已批准',
      '{0} 报价审批已退回',
      '{0} 在制承接审批已批准',
      '{0} 在制承接审批已退回',
      '{0} 让步接收审批已批准',
      '{0} 让步接收审批已退回',
      '{0} 盘点调整审批已批准',
      '{0} 盘点调整审批已退回',
      '当前账号不在本次及当前有效审批名单',
      '当前账号不在提交时及当前有效供应商审批名单',
      '当前账号不是本次报价的指定审批人',
      '当前账号不是本次风险申请的有效审批主管',
      '仅当前有效的指定审批人可决定',
      '处置不在待审批状态',
      '你已签过本次付款申请的一级审批，另一级须由其他审批人签；还差：5 万元及以下档',
      '你已签过本次付款申请的一级审批，另一级须由其他审批人签；还差：5 万元以上档',
      '你已签过本次付款申请的一级审批，另一级须由其他审批人签；还差：首笔付款加签（总经理级）',
      '你已签过本次付款申请的一级审批，另一级须由其他审批人签；还差：{0}',
      '审批事项不存在',
      '该审批已处理，无需提级',
      '仅当前直管审批人可主动提级上报',
      '当前没有更高层审批人可提级',
      '提级说明未填写或格式无效',
      '审批提级上报：{0}（{1}）',
      '该审批不属于当前账号',
      '附件不在提交的审批快照中',
      '审批已处理，请刷新记录',
      // Wave 38 Track 3 (#947 + diff audit)
      '该发票当前无可用可分配额度（已受订单定金或专款占用）',
      '{0} 核销金额超出该笔到账可分配额度（已含订单定金或客户余额占用）',
      '{0} 金额超出支持范围',
      '{0} 折算后到账核销金额不足 0.01 {1}',
      '请填写付款方关系依据',
      '请至少填写一张发票的核销金额',
      '{0} 金额无效或超过未收',
      '{0} 请填写汇率',
      '订单 {0} 扣除贷项抵扣、核销更正等非现金冲减后，有效可收净上限为 {1}，当前剩余可归属空间 {2}，本次归属后累计将达 {3}；请缩减归属金额或改登为客户余额',
      '订单 {0} 已无剩余可收空间，建议将 {1} 改登回客户余额或释放',
      '订单 {0} 仅余 {1} 可收空间，建议将超出的 {2} 改登回客户余额或释放',
      '此到账金额 {0}，归属与核销合计将达 {1}，超出到账金额，不能重复计入；请核对本次金额或该到账已有的归属',
      '出运 {0} 存在未关联订单条目的售后实物退货记录，请先核对退货明细后再申报出口退税',
      '出运 {0} 对应货物已全额发生售后实物退货（净出口数量为 0），不能申报出口退税',
      '{0} 对应货物在本票出运已全额售后退货（净出口数量为 0），不能申报出口退税',
      '{0} 在本票出运中无可拆配数量',
      '没有适用于 HS {0}（出口日期 {1}）的退税率，请先登记退税率版本',
      'HS {0} 适用退税率为 0，不能申报退税',
      '{0} 的货物不在本报关单的商品项中',
      '登记退税申报 {0}：报关单 {1} · {2} 张专票 · 应退 {3} CNY（按 {4} 个退税率逐项计算，已扣减售后实物退货 {5}）',
      '登记退税申报 {0}：报关单 {1} · {2} 张专票 · 应退 {3} CNY（按 {4} 个退税率逐项计算）',
      '登记退税申报 {0}：报关单 {1} · {2} 张专票 · 应退 {3} CNY（{4}%，已扣减售后实物退货 {5}）',
      '登记退税申报 {0}：报关单 {1} · {2} 张专票 · 应退 {3} CNY（{4}%）',
      '按 {0} 个退税率逐项计算',
      '，已扣减售后实物退货 {0}',
      '汇率格式无效',
      '汇率须为正数，最多六位小数',
      '汇率必须大于零',
      '发票金额（分）须为非负安全整数',
      '到账余额（分）须为非负安全整数',
      // Wave 38 Track 4 diff audit
      '登录凭据或服务地址已变化，请重新登录以核验当前账号',
      '会话操作已被新的请求替代',
      '公司连接超时，请重试',
      '密码已更新，请重新登录。',
      '登录已超过 90 天，请重新登录。',
    ];

    for (const key of wave38Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      const w38RuntimeSamples: Array<[string, string]> = [
        // W37-NEW-1: BomPage + ModuleWorkbench BackLink
        [uiText('参考成本依据'), 'Reference cost basis'],
        [uiText('物料明细'), 'Material breakdown'],
        [uiText('单位人工成本'), 'Unit labor cost'],
        [uiText('单位其他费用'), 'Unit overhead'],
        [ui`返回${uiText('参考成本')}`, 'Back to Reference cost'],
        [uiText('第2行请按物料｜数量｜单位｜损耗%｜单价填写'), 'Row 2: enter Material | Quantity | Unit | Loss % | Unit price'],
        [uiText('单位人工成本须明确填写非负数字，最多四位小数；零值请填写0'), 'Unit labor cost must be a non-negative number with up to 4 decimal places; enter 0 for zero'],
        // W37-NEW-2: DevDetailPage + DevNoticeCard
        [uiText('第 1 轮'), 'Round 1'],
        [uiText('未编号轮次'), 'Unnumbered round'],
        [uiText('本版 QC 通过或有保留通过后才能转为产品档案'), 'Convert to product archive after this version passes QC (with or without remarks)'],
        [uiText('本版 QC 不通过，不能转为产品档案'), 'This version failed QC and cannot be converted to a product archive'],
        [uiText('服装开发通知单'), 'Garment development notice'],
        [uiText('面料试样通知单'), 'Fabric sampling notice'],
        [uiText('面料开发通知单'), 'Fabric development notice'],
        [uiText('本版没有轮次记录（历史版本），不能生成通知单'), 'This version has no round record (legacy version) and cannot generate a notice'],
        [uiText('小版本 R1-A-1.1 不单独发试样通知单，沿用大版本的通知单'), 'Minor version R1-A-1.1 does not issue a separate sampling notice; use the major version notice'],
        [uiText('开发案已取消，不能再生成通知单'), 'Development case is cancelled; notices can no longer be generated'],
        [uiText('收费'), 'Billable'],
        [uiText('内部需求 · 林澈'), 'Internal request · 林澈'],
        [uiText('客户要求 · 复刻'), 'Customer request · Replication'],
        // Track 2 (#952)
        [uiText('采购承诺须由申请人以外的承诺审批人或上级领导审批，请先配置其他审批人'), 'Procurement commitments must be approved by an authorized approver or manager other than the requester; configure another approver first'],
        [uiText('当前账号不在当前有效审批名单'), 'Current account is not on the active approver list'],
        [uiText('QT-2026-001 报价审批已批准'), 'QT-2026-001 quotation approval approved'],
        [uiText('QT-2026-001 报价审批已退回'), 'QT-2026-001 quotation approval returned'],
        [uiText('BR-01 在制承接审批已批准'), 'BR-01 WIP intake approval approved'],
        [uiText('BR-01 在制承接审批已退回'), 'BR-01 WIP intake approval returned'],
        [uiText('QC-01 让步接收审批已批准'), 'QC-01 concession approval approved'],
        [uiText('QC-01 让步接收审批已退回'), 'QC-01 concession approval returned'],
        [uiText('ST-01 盘点调整审批已批准'), 'ST-01 stocktake adjustment approval approved'],
        [uiText('ST-01 盘点调整审批已退回'), 'ST-01 stocktake adjustment approval returned'],
        [uiText('你已签过本次付款申请的一级审批，另一级须由其他审批人签；还差：首笔付款加签（总经理级）'), 'You already signed one level of this payment request; another approver must sign the remaining level: first-payment countersign (GM level)'],
        // Track 3 (#947)
        [uiText('该发票当前无可用可分配额度（已受订单定金或专款占用）'), 'No allocatable room is currently available for this invoice (reserved by order deposit or earmarked funds)'],
        [uiText('INV-01 核销金额超出该笔到账可分配额度（已含订单定金或客户余额占用）'), "INV-01 reconciliation amount exceeds this receipt's allocatable limit (including order deposits or customer balance reservations)"],
        [uiText('INV-01 金额超出支持范围'), 'INV-01 amount exceeds the supported range'],
        [uiText('INV-01 折算后到账核销金额不足 0.01 USD'), 'INV-01 converted receipt amount is below 0.01 USD'],
        [uiText('请填写付款方关系依据'), 'Please enter the payer relationship basis'],
        [
          uiText('订单 SO-01 扣除贷项抵扣、核销更正等非现金冲减后，有效可收净上限为 800.00 USD，当前剩余可归属空间 200.00 USD，本次归属后累计将达 900.00 USD；请缩减归属金额或改登为客户余额'),
          'After non-cash reductions (credit notes and reconciliation adjustments), order SO-01 has an effective net collectible cap of 800.00 USD with 200.00 USD remaining room, and this assignment would bring the total to 900.00 USD; reduce the assigned amount or record it as customer balance',
        ],
        [uiText('订单 SO-01 已无剩余可收空间，建议将 200.00 USD 改登回客户余额或释放'), 'Order SO-01 has no remaining collectible room; reassign 200.00 USD to customer balance or release it'],
        [uiText('订单 SO-01 仅余 100.00 USD 可收空间，建议将超出的 50.00 USD 改登回客户余额或释放'), 'Order SO-01 only has 100.00 USD collectible room remaining; reassign the excess 50.00 USD to customer balance or release it'],
        [uiText('出运 SHP-01 存在未关联订单条目的售后实物退货记录，请先核对退货明细后再申报出口退税'), 'Shipment SHP-01 has after-sales physical return records not linked to an order line; verify return details before filing export rebate'],
        [uiText('出运 SHP-01 对应货物已全额发生售后实物退货（净出口数量为 0），不能申报出口退税'), 'All goods on shipment SHP-01 have been physically returned (net export quantity is 0); export rebate cannot be filed'],
        [uiText('VAT-01 对应货物在本票出运已全额售后退货（净出口数量为 0），不能申报出口退税'), 'All goods on VAT-01 for this shipment have been physically returned (net export quantity is 0); export rebate cannot be filed'],
        [uiText('登记退税申报 RB-01：报关单 CD-01 · 1 张专票 · 应退 130.00 CNY（13%，已扣减售后实物退货 20）'), 'Filed export rebate RB-01: declaration CD-01 · 1 VAT invoices · refundable 130.00 CNY (13%, after deducting 20 returned units)'],
        [uiText('，已扣减售后实物退货 20'), ', after deducting 20 returned units'],
        // Track 4 & Track 1 diff audit
        [uiText('当前公司部门归属不唯一'), 'Department assignment in the current company is not unique'],
        [uiText('登录已超过 90 天，请重新登录。'), 'Your session has exceeded 90 days. Please sign in again.'],
      ];

      for (const [actual, expected] of w38RuntimeSamples) {
        expect(actual).toBe(expected);
        if (!actual.includes('林澈')) expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      setInterfaceLanguage('zh-CN');
      expect(uiText('参考成本依据')).toBe('参考成本依据');
      expect(uiText('服装开发通知单')).toBe('服装开发通知单');
      expect(ui`返回${uiText('参考成本')}`).toBe('返回参考成本');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('Wave 39: seals W38-NEW-1 (FinanceMultiAllocate & PAYER_RELATIONS), W38-NEW-2 (MeasurementTable & mistDevelopmentSamples), and Wave 39 Tracks 1–3 copy with zero conflicts or Chinese remnants', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    const wave39Keys: string[] = [
      // W38-NEW-1: FinanceMultiAllocate & PAYER_RELATIONS
      '本次核销',
      '汇率（1 {0} =）',
      '仅同客户 · {0}',
      '母公司代付',
      '子公司 / 关联公司代付',
      '采购代理代付',
      '客户书面指定付款方',
      '第三方支付平台',
      // W38-NEW-2: MeasurementTable toleranceLabel & mistDevelopmentSamples blockers
      '{0} 公差 ±{1}{2}',
      '本版还没有入库实物',
      '本版实物已无可用余额',
      '只有面料版本可以追加实物形态',
      '小版本沿用大版本实物，不登记新实物',
      '开发案已取消',
      '本版已留档，请在新版本登记实物',
      '本版已放弃',
      '本版已重新打样，请在新一轮版本登记实物',
      '请先登记本版返样',
      // Wave 39 Track 1 (#984 + AST scan)
      '据单寄出索样需要产品开发编辑与样品间办理权限',
      '据单寄出索样需要样品间办理权限',
      '客户已停用，不能寄出索样',
      '已归档关系档案的附件已冻结',
      '已准备或归档画册的附件已冻结',
      '已转化线索的附件已冻结',
      '已完成或已取消活动的附件已冻结',
      '克重须为大于零的数字（g/m²）',
      '门幅须为大于零的数字（cm）',
      '索样 {0} 样品费 {1} 已驳回，请重开 {2} {3}',
      '归档产品须先恢复再编辑',
      '审批中或已发送的报价附件已冻结',
      '该供应来源不存在',
      '此活动状态不可直接转换',
      '活动 {0} → {1}',
      '客户不存在',
      '订单不存在',
      '订单不属于该客户',
      '主推产品',
      '已归档产品不可用于新活动',
      '活动不存在',
      '活动状态无效',
      '未知索样操作',
      '规格格式无效',
      '克重格式无效',
      '门幅格式无效',
      '组织格式无效',
      '纱支 / 原料格式无效',
      '后整理格式无效',
      '款号格式无效',
      '品类格式无效',
      '尺码段格式无效',
      '主面料格式无效',
      '辅料类型格式无效',
      '规格尺寸格式无效',
      '起订量格式无效',
      '该附件不属于展会线索',
      '展会线索不存在',
      '附件所属对象不存在',
      '数字档案不存在',
      '移除原因未填写或格式无效',
      '没有供应商资料读取权限',
      // Wave 39 Track 2 (#983 + AST scan)
      '该订单已有已签发汇票，请先作废对应汇票',
      'CI 已有索赔或贷项事实，请先走财务更正',
      'CI 已有收款，请先走财务更正',
      '补料须为本票有效提单补料单',
      '已注销的信用证不能追加附件',
      '修改书日期不能早于前次修改书日期 {0}',
      '远期天数须为 1–360 的整数',
      '请填写修改后金额',
      '修改后金额须为大于零、最多两位小数的金额',
      '请填写单据要求',
      '单据要求过长',
      '出运已离港或已取消',
      '先处理下列问题',
      '后续',
      '已请申请人接受',
      '已更正重交',
      '改为托收',
      '附件列表无效',
      '请明确是否允许',
      // Wave 39 Track 3 (#982 + AST scan)
      '返回客户商机',
      '应收 · {0} · {1} {2}',
      '未命名开发案',
    ];

    for (const key of wave39Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      const w39RuntimeSamples: Array<[string, string]> = [
        // W38-NEW-1: FinanceMultiAllocate & PAYER_RELATIONS
        [uiText('本次核销'), 'Reconcile now'],
        [ui`汇率（1 ${'EUR'} =）`, 'Rate (1 EUR =)'],
        [ui`仅同客户 · ${1}`, 'Same customer only · 1'],
        [uiText('母公司代付'), 'Paid by parent company'],
        [uiText('子公司 / 关联公司代付'), 'Paid by subsidiary or affiliate'],
        [uiText('采购代理代付'), 'Paid by buying agent'],
        [uiText('客户书面指定付款方'), 'Payer designated in writing by customer'],
        [uiText('第三方支付平台'), 'Third-party payment platform'],
        // W38-NEW-2: MeasurementTable & mistDevelopmentSamples
        [ui`${'Body length'} 公差 ±${0.5}${'cm'}`, 'Body length tolerance ±0.5cm'],
        [uiText('本版还没有入库实物'), 'No physical samples have been received for this version yet'],
        [uiText('本版实物已无可用余额'), 'No available physical sample balance remains for this version'],
        // Track 1
        [uiText('据单寄出索样需要产品开发编辑与样品间办理权限'), 'Fulfilling a sample request requires both product development edit and sample room permissions'],
        [uiText('据单寄出索样需要样品间办理权限'), 'Fulfilling a sample request requires sample room permission'],
        [uiText('客户已停用，不能寄出索样'), 'Customer is archived; cannot fulfill sample request'],
        [uiText('已归档关系档案的附件已冻结'), 'Attachments on archived relation records are frozen'],
        [uiText('已准备或归档画册的附件已冻结'), 'Attachments on ready or archived lookbooks are frozen'],
        [uiText('已转化线索的附件已冻结'), 'Attachments on converted leads are frozen'],
        [uiText('已完成或已取消活动的附件已冻结'), 'Attachments on completed or cancelled campaigns are frozen'],
        [uiText('克重须为大于零的数字（g/m²）'), 'Fabric weight must be a number greater than zero (g/m²)'],
        [uiText('门幅须为大于零的数字（cm）'), 'Fabric width must be a number greater than zero (cm)'],
        [uiText('索样 SR-2612-001 样品费 INV-2612-009 已驳回，请重开 120.00 USD'), 'Sample fee INV-2612-009 for request SR-2612-001 was rejected; reissue 120.00 USD'],
        [uiText('已归档产品不可用于新活动'), 'Archived products cannot be used in active campaigns'],
        [uiText('活动不存在'), 'Campaign not found'],
        [uiText('活动状态无效'), 'Invalid campaign status'],
        [uiText('未知索样操作'), 'Unknown sample request action'],
        [uiText('规格格式无效'), 'Invalid specification format'],
        [uiText('克重格式无效'), 'Invalid fabric weight format'],
        [uiText('门幅格式无效'), 'Invalid fabric width format'],
        [uiText('组织格式无效'), 'Invalid weave format'],
        [uiText('纱支 / 原料格式无效'), 'Invalid yarn count / fiber format'],
        [uiText('后整理格式无效'), 'Invalid finish format'],
        [uiText('款号格式无效'), 'Invalid style number format'],
        [uiText('品类格式无效'), 'Invalid category format'],
        [uiText('尺码段格式无效'), 'Invalid size range format'],
        [uiText('主面料格式无效'), 'Invalid shell fabric format'],
        [uiText('辅料类型格式无效'), 'Invalid trim type format'],
        [uiText('规格尺寸格式无效'), 'Invalid specification size format'],
        [uiText('起订量格式无效'), 'Invalid minimum order quantity format'],
        [uiText('该附件不属于展会线索'), 'Attachment does not belong to this trade-show lead'],
        [uiText('展会线索不存在'), 'Trade-show lead not found'],
        [uiText('附件所属对象不存在'), 'Attachment target record not found'],
        [uiText('数字档案不存在'), 'Product archive not found'],
        [uiText('移除原因未填写或格式无效'), 'Removal reason is missing or invalid'],
        [uiText('没有供应商资料读取权限'), 'No permission to view supplier records'],
        // Track 2
        [uiText('该订单已有已签发汇票，请先作废对应汇票'), 'An issued draft (DFT) exists for this order; void the draft first'],
        [uiText('CI 已有索赔或贷项事实，请先走财务更正'), 'This commercial invoice has claims or credit records; process a finance adjustment first'],
        [uiText('CI 已有收款，请先走财务更正'), 'This commercial invoice has receipts recorded; process a finance adjustment first'],
        [uiText('补料须为本票有效提单补料单'), 'Shipping instructions must be an active SI document for this shipment'],
        [uiText('已注销的信用证不能追加附件'), 'Cannot attach files to a cancelled letter of credit'],
        [uiText('修改书日期不能早于前次修改书日期 2026-12-01'), 'Amendment date cannot be earlier than the previous amendment date 2026-12-01'],
        [uiText('金额容差比例须为 0–10 的整数'), 'Amount tolerance must be a whole percentage from 0 to 10.'],
        [uiText('交单期须为 1–365 的整数'), 'Presentation period must be 1–365 whole days.'],
        [uiText('远期天数须为 1–360 的整数'), 'Usance days must be an integer between 1 and 360'],
        [uiText('请填写修改后金额'), 'Enter the amended amount'],
        [uiText('修改后金额须为大于零、最多两位小数的金额'), 'Amended amount must be greater than zero with up to 2 decimal places'],
        [uiText('请填写单据要求'), 'Enter required documents'],
        [uiText('单据要求过长'), 'Required documents text is too long'],
        [uiText('已请申请人接受'), 'Waiver requested'],
        [uiText('已更正重交'), 'Corrected & re-presented'],
        [uiText('改为托收'), 'Converted to collection'],
        // Track 3
        [uiText('返回客户商机'), 'Back to customer opportunities'],
        [uiText('应收 · INV-2612-001 · 500.00 USD'), 'Receivable · INV-2612-001 · 500.00 USD'],
        [uiText('未命名开发案'), 'Untitled development'],
      ];

      for (const [actual, expected] of w39RuntimeSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      // Guard against greedy {0} prefix template producing mixed Chinese-English output
      expect(uiText('期数须为 1–12 的整数')).toBe('期数须为 1–12 的整数');

      // Live DOM check for W38-NEW-2 MeasurementTable toleranceLabel in en-US
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      act(() => {
        root.render(
          <MeasurementTable rows={[{ point: 'Body length', standard: 70, actual: 70.2, tolerance: 0.5 }]} unit="cm" />,
        );
      });
      const tolEl = host.querySelector('.mist-tol');
      expect(tolEl?.getAttribute('title')).toBe('Body length tolerance ±0.5cm');
      expect(tolEl?.getAttribute('aria-label')).toBe('Body length tolerance ±0.5cm');
      expect(HAS_ZH.test(host.textContent || '')).toBe(false);

      setInterfaceLanguage('zh-CN');
      expect(uiText('本次核销')).toBe('本次核销');
      expect(ui`汇率（1 ${'EUR'} =）`).toBe('汇率（1 EUR =）');
      expect(ui`仅同客户 · ${1}`).toBe('仅同客户 · 1');
      expect(ui`${'Body length'} 公差 ±${0.5}${'cm'}`).toBe('Body length 公差 ±0.5cm');
      expect(uiText('返回客户商机')).toBe('返回客户商机');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('Wave 40 Track 2 W39-NEW-1 secondary detail preview card EN closure', () => {
  it('validates all Wave 40 keys in en-US-reviewed.ts with zero conflicts, zero Chinese/fullwidth/permission-code leaks, and runtime en-US rendering', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[（），。：；！？「」『』【】、]/;
    const HAS_PERM_CODE = /\b[a-z][a-z0-9_-]*:[a-z0-9:_-]+\b/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    const wave40Keys: string[] = [
      // DocumentCenterPage & mistDocumentGeneration / mistDocumentTypes
      '出运已离港',
      '出运已离港或已取消，单据保留为历史',
      '请先生成或上传正式单据文件',
      '请先上传外部机构签发的原件',
      '相同来源已有有效版本，请先作废',
      '装箱分配与计划数量不一致',
      '该类单据由外部机构签发，只能归档原件',
      '请先补全公司抬头',
      '离港后才能出装船通知',
      '请选择本票的准确订单',
      '请先登记装箱分配',
      '报关商品项已过期，请先重新生成商品项',
      '本票没有对应的有效信用证',
      '请先签发本订单 CI',
      '已有有效签发版本，请先作废再生成新版本',
      '需要单证权限',
      '生成文件',
      '提单信息',
      '作废草稿',
      '整票出运',
      '尚未签发',
      '提单号',
      '放货方式',
      '正本 {0} 份',
      '补料',
      '草稿核对',
      '电放 / 放货',
      '未放货',
      '已随 CI 作废',
      '商业发票 CI',
      '装箱单 PL',
      '订舱委托书',
      '提单补料',
      '装船通知',
      '受益人证明',
      '汇票',
      '报关单草稿',
      '报关委托书',
      '提单 BL',
      '原产地证 CO',
      '保险单',
      '检验证书',
      '其他外部单据',
      '正本提单',
      '电放',
      '海运单',
      '单据操作未完成',
      '{0}原件记录异常，请重新生成{1}草稿',
      '单据已不在草稿状态，请重新打开后核对附件',
      '保存为草稿',
      '准确出运',
      '单据类型',
      '实际单据编号',
      '如 PRLS2612005（选填）',
      '应收到期日',
      '提单 {0}',
      '正本份数',
      '提单草稿核对依据',
      '电放 / 放货依据',
      '归档原件',
      '实际签发时间',
      '原件来源依据',
      '作废后该草稿不再显示在有效单据中；原记录保留为历史。',
      '将生成应收 {0} {1}，{2}，{3}。',
      '到期 {0}',
      '待财务核对验收资料',
      '待财务确认金额',
      // CustomsDeclarationPanel
      '导出商品项 Excel',
      '生成报关单草稿',
      '生成报关委托书',
      '请先生成申报商品项',
      '建立归类',
      '商品编号（10 位）',
      '多个款号用逗号分隔',
      '留空适用全部颜色；多个颜色用逗号分隔',
      '品牌类型',
      '出口享惠情况',
      '法定第一单位',
      '法定第二单位',
      '留空按编号默认（西服套装为套，其他服装为件）',
      '留空按编号默认（机织面料为米，针织面料为千克）',
      '默认{0}',
      '保存调整',
      '法定数量（{0}）',
      '第二数量（{0}）',
      '款号 {0}：已有归类限定了颜色，但本票装箱未登记颜色；请把归类改为适用全部颜色，或在装箱中登记面料颜色',
      // LetterOfCredits
      '允许',
      '不允许',
      '须实际出运且含本证下可交单货物',
      '装运后 {0} 天内，且在有效期内',
      '信用证已注销',
      '可用余额为零',
      '还有未承付或未拒付的交单',
      '待银行审单',
      '单证相符',
      '存在不符点',
      '已承付',
      '已拒付',
      '已用完',
      '已注销',
      '第 {0} 次 · {1}',
      '装运 {0} · 交单 {1}（截止 {2}）',
      '第 {0} 次修改 · {1}',
      '交单期（天）',
      '单据要求',
      '迟装：装运日 {0} 晚于最晚装运日 {1}',
      '信用证过期：交单日 {0} 晚于有效期 {1}',
      '迟交单：交单日 {0} 晚于交单期截止 {1}（装运后 {2} 天）',
      '不允许分批装运，但已有交单',
      '已过最晚装运日 {0}',
      '距最晚装运日 {0} 天',
      '距有效期 {0} 天',
      '信用证号',
      '保兑信用证',
      '付款期限',
      '远期天数',
      '信用证金额',
      '到期地点',
      '交单期（装运后天数）',
      '允许分批装运',
      '允许转运',
      '单据要求（46A）',
      '登记修改',
      '修改书日期',
      '金额（{0}）',
      '修改说明',
      '{0} · 可用余额 {1}',
      '装运日（运输单据日）',
      '交单日',
      '交单金额（{0}）',
      '提交单据',
      '已知不符点',
      '登记结果',
      '{0} · {1} · 交单日 {2} · 承付或拒付后不可修改',
      '银行结论',
      '银行通知日',
      '不符点',
      '承付金额（{0}）',
      '注销',
      '注销日',
      '注销原因',
      '第 {0} 次交单 · 不符点处理',
      '请申请人接受不符点',
      '更正单据重新交单',
      '处理日',
      // Red-team #1019 zero-mix closure
      '服装',
      '平方米',
      '适用颜色',
      '0 无品牌',
      '1 境内自主品牌',
      '2 境内收购品牌',
      '3 境外品牌（贴牌生产）',
      '4 境外品牌（其它）',
      '0 出口货物在最终目的国（地区）不享受优惠关税',
      '1 出口货物在最终目的国（地区）享受优惠关税',
      '2 出口货物不能确定在最终目的国（地区）享受优惠关税',
      '织造方法',
      '种类',
      '成分含量',
      '品牌',
      '染整方法',
      '规格（幅宽、克重）',
      '法定数量须大于 0',
      '第二数量须大于 0',
      '数量须大于 0',
      '法定数量按件计，须为整数',
      '法定数量按套计，须为整数',
      '法定数量按条计，须为整数',
      '法定数量按双计，须为整数',
      '法定数量按个计，须为整数',
      '第二数量按件计，须为整数',
      '第二数量按套计，须为整数',
      '第二数量按条计，须为整数',
      '第二数量按双计，须为整数',
      '第二数量按个计，须为整数',
      '{0}（{1}）：法定数量须大于 0',
      '{0}（{1}）：第二数量须大于 0',
      '{0}（{1}）：法定数量按件计，须为整数',
      '{0}（{1}）：法定数量按套计，须为整数',
      '{0}（{1}）：法定数量按条计，须为整数',
      '{0}（{1}）：法定数量按双计，须为整数',
      '{0}（{1}）：法定数量按个计，须为整数',
      '{0}（{1}）：第二数量按件计，须为整数',
      '{0}（{1}）：第二数量按套计，须为整数',
      '{0}（{1}）：第二数量按条计，须为整数',
      '{0}（{1}）：第二数量按双计，须为整数',
      '{0}（{1}）：第二数量按个计，须为整数',
      '款号 （未填写） · {0} 尚未建立商品归类',
      '{0}（{1}）：成交单位“{2}”无法换算为法定单位“{3}”，请核对归类档案的法定单位',
      '{0}（{1}）：成交单位“{2}”无法换算为第二单位“{3}”，请核对归类档案的法定单位',
      '{0}（{1}）：第二单位“{2}”取不到装箱净重',
      '还没有成衣出运单据',
      '还没有面料出运单据',
      '还没有登记成衣信用证',
      '还没有登记面料信用证',
      '{0} 缺少正式原件',
    ];

    for (const key of wave40Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      const w40RuntimeSamples: Array<[string, string]> = [
        // DocumentCenterPage W39-NEW-1
        [uiText('出运已离港'), 'Shipment has departed'],
        [uiText('出运已离港或已取消，单据保留为历史'), 'Shipment has departed or been cancelled; document is kept as history'],
        [uiText('请先生成或上传正式单据文件'), 'Generate or upload the official document file first'],
        [uiText('请先上传外部机构签发的原件'), 'Upload the original document issued by the external agency first'],
        [uiText('商业发票 CI'), 'Commercial Invoice (CI)'],
        [uiText('正本提单'), 'Original B/L'],
        [ui`正本 ${3} 份`, '3 originals'],
        [uiText('整票出运'), 'Whole shipment'],
        [uiText('尚未签发'), 'Not yet issued'],
        [uiText('已随 CI 作废'), 'Voided with CI'],
        // CustomsDeclarationPanel W39-NEW-1
        [uiText('导出商品项 Excel'), 'Export items Excel'],
        [uiText('生成报关单草稿'), 'Generate customs draft'],
        [uiText('生成报关委托书'), 'Generate customs POA'],
        [uiText('请先生成申报商品项'), 'Generate customs declaration items first'],
        [ui`法定数量（${'pcs'}）`, 'Statutory quantity (pcs)'],
        // LetterOfCredits W39-NEW-1
        [uiText('允许'), 'Allowed'],
        [uiText('不允许'), 'Not allowed'],
        [uiText('须实际出运且含本证下可交单货物'), 'Requires an actually departed shipment with presentable goods under this L/C'],
        [ui`装运后 ${21} 天内，且在有效期内`, 'Within 21 days after shipment, within validity'],
        [uiText('信用证已注销'), 'Letter of credit is cancelled'],
        [uiText('可用余额为零'), 'Available balance is zero'],
        [uiText('还有未承付或未拒付的交单'), 'Pending presentations are neither honoured nor refused'],
        [ui`第 ${2} 次 · ${'SHP-2612-001'}`, 'Presentation #2 · SHP-2612-001'],
        [ui`装运 ${'2026-12-01'} · 交单 ${'2026-12-05'}（截止 ${'2026-12-22'}）`, 'Shipped 2026-12-01 · Presented 2026-12-05 (due 2026-12-22)'],
        [ui`第 ${1} 次修改 · ${'2026-12-03'}`, 'Amendment #1 · 2026-12-03'],
        // Red-team #1019 zero-mix runtime checks
        [uiText('服装'), 'Garment'],
        [uiText(`新建${uiText('服装')}商品归类`), 'Create new Garment product classification'],
        [ui`${uiText('服装')}商品归类 · ${3}`, 'Garment product classification · 3'],
        [ui`${uiText('面料')}商品归类 · ${2}`, 'Fabric product classification · 2'],
        [ui`尚未建立${uiText('服装')}商品归类`, 'No Garment HS classifications yet'],
        [ui`${uiText('服装')}业务已有 ${3} 条有效归类`, 'Garment has 3 active classification(s)'],
        [ui`切换到${uiText('服装')}业务`, 'Switch to Garment'],
        [uiText('适用颜色'), 'Applicable colors'],
        [uiText('0 无品牌'), '0 No brand'],
        [uiText('3 境外品牌（贴牌生产）'), '3 Foreign brand (OEM)'],
        [uiText('0 出口货物在最终目的国（地区）不享受优惠关税'), '0 Export goods do not enjoy preferential tariffs at final destination'],
        [uiText('规格（幅宽、克重）'), 'Specification (width, weight)'],
        [uiText('法定数量须大于 0'), 'Statutory quantity must be greater than 0'],
        [uiText('第二数量须大于 0'), 'Secondary quantity must be greater than 0'],
        [uiText('法定数量按件计，须为整数'), 'Statutory quantity in pcs must be a whole number'],
        [uiText('第二数量按套计，须为整数'), 'Secondary quantity in sets must be a whole number'],
        [uiText('Wool Coat（ST-1）：法定数量按件计，须为整数'), 'Wool Coat (ST-1): statutory quantity in pcs must be a whole number'],
        [uiText('款号 （未填写） · Wool Coat 尚未建立商品归类'), 'Style (blank) · Wool Coat has no HS classification yet'],
        [uiText('Wool Coat（ST-1）：成交单位“pcs”无法换算为法定单位“kg”，请核对归类档案的法定单位'), 'Wool Coat (ST-1): transaction unit "pcs" cannot convert to statutory unit "kg"; check the classification statutory unit'],
        [uiText('Wool Coat（ST-1）：成交单位“pcs”无法换算为第二单位“kg”，请核对归类档案的法定单位'), 'Wool Coat (ST-1): transaction unit "pcs" cannot convert to secondary unit "kg"; check the classification statutory unit'],
        [uiText('Wool Coat（ST-1）：第二单位“kg”取不到装箱净重'), 'Wool Coat (ST-1): secondary unit "kg" has no packing net weight'],
        [uiText('还没有成衣出运单据'), 'No garment shipment documents yet'],
        [uiText('还没有面料出运单据'), 'No fabric shipment documents yet'],
        [uiText('还没有登记成衣信用证'), 'No garment letters of credit registered yet'],
        [uiText('还没有登记面料信用证'), 'No fabric letters of credit registered yet'],
        [ui`${'CI-2612-001'} 缺少正式原件`, 'CI-2612-001 is missing an official original file'],
      ];

      for (const [actual, expected] of w40RuntimeSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      // Live ActionBar DOM check for all three W39-NEW-1 preview card hotspots
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      act(() => {
        root.render(
          <ActionBar
            actions={[
              { label: '作废当前版本', onClick: () => {}, reason: '出运已离港或已取消，单据保留为历史' },
              { label: '导出商品项 Excel', onClick: () => {}, reason: '请先生成申报商品项' },
              { label: '生成报关单草稿', onClick: () => {}, reason: '出运已离港' },
              { label: '生成报关委托书', onClick: () => {}, reason: '出运已离港' },
              { label: '登记交单', onClick: () => {}, reason: '须实际出运且含本证下可交单货物' },
            ]}
          />,
        );
      });
      const rendered = host.textContent || '';
      expect(rendered).toContain('Export items Excel: Generate customs declaration items first');
      expect(rendered).toContain('Generate customs draft: Shipment has departed');
      expect(rendered).toContain('Generate customs POA: Shipment has departed');
      expect(rendered).toContain('Shipment has departed or been cancelled; document is kept as history');
      expect(rendered).toContain('Requires an actually departed shipment with presentable goods under this L/C');
      expect(HAS_ZH.test(rendered), rendered).toBe(false);
      expect(HAS_FULLWIDTH.test(rendered), rendered).toBe(false);

      setInterfaceLanguage('zh-CN');
      expect(uiText('导出商品项 Excel')).toBe('导出商品项 Excel');
      expect(uiText('生成报关单草稿')).toBe('生成报关单草稿');
      expect(uiText('生成报关委托书')).toBe('生成报关委托书');
      expect(uiText('出运已离港')).toBe('出运已离港');
      expect(uiText('须实际出运且含本证下可交单货物')).toBe('须实际出运且含本证下可交单货物');
      expect(ui`装运后 ${21} 天内，且在有效期内`).toBe('装运后 21 天内，且在有效期内');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('validates all Wave 41 keys in en-US-reviewed.ts with zero conflicts, zero Chinese/fullwidth/permission-code leaks, and runtime en-US rendering', async () => {
    const HAS_ZH = /[\u4E00-\u9FFF]/;
    const HAS_FULLWIDTH = /[，。；：！？（）【】「」『』、]/;
    const HAS_PERM_CODE = /\b(?:customs|tax|invoices|orders|shipments|sensitive):[a-z_]+\b/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    const wave41Keys: string[] = [
      '暂无可配专票，请先核对供应商票据',
      '需要退税申报权限',
      '需要「税基查看」权限才能核对专票计税金额',
      '报关单尚未海关放行',
      '出运尚未登记实际离港（出口日期）',
      '没有未分配的人民币到账流水，请先导入退税到账水单',
      '已有到账勾稽，请先冲回',
      '按商品项：{0}',
      '按商品项（待登记）',
      '{0}% · {1} 起',
      '按商品项 {0}%（HS {1}）',
      '{0}%（HS {1}）',
      '未离港',
      '待税务审核',
      '{0} 张',
      '第 {0} 项 {1}%',
      '暂无未付',
      '暂无已登记金额',
      '已登记付款记录',
      '包件数',
      '报关方式',
      '快件运单号',
      '快递 / 承运商',
      '一般贸易报关',
      '暂无未结金额',
      '去应付详情冲回',
      '期初日',
      '缺少来源客户标识，请核对',
    ];

    for (const key of wave41Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      const w41RuntimeSamples: Array<[string, string]> = [
        // 1. CustomsPage / RebatePanel detail closure
        [uiText('暂无可配专票，请先核对供应商票据'), 'No matchable VAT special invoices yet; verify supplier invoices first'],
        [uiText('需要退税申报权限'), 'Requires export rebate filing access'],
        [uiText('需要「税基查看」权限才能核对专票计税金额'), 'Requires tax base visibility access to verify taxable amounts'],
        [uiText('报关单尚未海关放行'), 'Customs declaration has not been cleared yet'],
        [uiText('出运尚未登记实际离港（出口日期）'), 'Actual departure (export date) has not been recorded for this shipment'],
        [ui`${0} 张`, '0 invoices'],
        [ui`${3} 张`, '3 invoices'],
        [ui`已配 ${2} 张`, '2 matched'],
        [ui`可配 ${1} 张`, '1 available'],
        [uiText('未登记'), 'Not registered'],
        [uiText('件'), 'pcs'],
        [uiText('未离港'), 'Not departed'],
        [uiText('待税务审核'), 'Pending tax review'],
        [uiText('按商品项（待登记）'), 'By item (not registered)'],
        [ui`按商品项：${'13%'}`, 'By item: 13%'],
        [ui`${13}% · ${'2026-01-01'} 起`, '13% · effective 2026-01-01'],
        [ui`按商品项 ${13}%（HS ${'61091000'}）`, 'By item 13% (HS 61091000)'],
        [ui`${13}%（HS ${'61091000'}）`, '13% (HS 61091000)'],
        [ui`第 ${1} 项 ${13}%`, 'Item 1 13%'],
        [ui`第 ${1} 项 ${'61091000'} · ${13}% · 计税 ${'1,000.00'} → ${'130.00'}`, 'Item 1 61091000 · 13% · Taxable 1,000.00 → 130.00'],
        [ui`；不在商品项 ${'200.00'} 不计`, '; Not in product item 200.00 not counted'],
        [uiText('包件数'), 'Packages'],
        [uiText('报关方式'), 'Declaration channel'],
        [uiText('快件运单号'), 'Courier waybill no.'],
        [uiText('快递 / 承运商'), 'Courier / carrier'],
        [uiText('一般贸易报关'), 'General trade customs'],
        // 2. payment-vouchers & invoices stat cards
        [uiText('暂无'), 'None'],
        [uiText('暂无未付'), 'No unpaid bills'],
        [uiText('暂无未结金额'), 'No open amount'],
        [uiText('暂无已登记金额'), 'No recorded amount'],
        [ui`${'USD 1,200.00'} · 在财务管理办理`, 'USD 1,200.00 · Handled in financial management'],
        [uiText('已登记付款记录'), 'Recorded payment'],
        [uiText('去应付详情冲回'), 'Reverse in payable detail'],
        [uiText('期初日'), 'Opening date'],
        [uiText('缺少来源客户标识，请核对'), 'Missing source customer ID; please verify'],
        // 3. Login / auth brand copy
        [uiText(BAMBOOK_BRAND.headline[0]), 'From development to production,'],
        [uiText(BAMBOOK_BRAND.headline[1]), 'manage every order in one place.'],
        [uiText(BAMBOOK_BRAND.description), 'Textiles & apparel · Business collaboration'],
      ];

      for (const [actual, expected] of w41RuntimeSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      setInterfaceLanguage('zh-CN');
      expect(uiText('暂无可配专票，请先核对供应商票据')).toBe('暂无可配专票，请先核对供应商票据');
      expect(ui`${0} 张`).toBe('0 张');
      expect(uiText('暂无')).toBe('暂无');
      expect(uiText('暂无未付')).toBe('暂无未付');
      expect(uiText(BAMBOOK_BRAND.headline[0])).toBe(BAMBOOK_BRAND.headline[0]);
      expect(uiText(BAMBOOK_BRAND.headline[1])).toBe(BAMBOOK_BRAND.headline[1]);
      expect(uiText(BAMBOOK_BRAND.description)).toBe(BAMBOOK_BRAND.description);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('validates all Wave 42 keys in en-US-reviewed.ts with zero conflicts, zero Chinese/fullwidth/permission-code leaks, and runtime en-US zero-remnant rendering', async () => {
    const HAS_ZH = /[\u4E00-\u9FFF]/;
    const HAS_FULLWIDTH = /[，。；：！？（）【】「」『』、]/;
    const HAS_PERM_CODE = /\b(?:customs|tax|invoices|orders|shipments|sensitive):[a-z_]+\b/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    const wave42Keys: string[] = [
      '可申报',
      '缺单证',
      '临近期限',
      '已过期限',
      '申报期限',
      '缺失单证',
      '报关单未放行',
      '报关单附件',
      '单证处理中',
      '待实际出运',
      '已清关',
      '先在 设置 › 公司档案 填写公司抬头，才能生成对账单',
      '该客户截至今天没有未结应收或待核销到账，无需对账单',
      '公司未加载',
      '生成对账单需要应收写权限（财务）',
      '没有未结应收或待核销到账的客户',
      '{0} 对账单已生成',
      '对账单尚未生成',
      '对账单文件不可用或无权读取',
      '对账单下载失败',
      '登记银行扣费',
      '登记银行扣费 · {0}',
      '登记扣费',
      '先把到账核销到本票',
      '本票银行扣费已达 {0} {1} 上限',
      '尾差核销',
      '尾差核销 · {0}',
      '核销',
      '尾差说明',
      '未收超过 {0} {1}，不属于尾差',
      '红冲更正',
      '红冲更正 · {0}',
      '红冲',
      '红冲金额（{0}）',
      '红冲签字',
      '需要坏账核销审批权限',
      '需要核销审批权限',
      '没有准确 CI 关联，不能从票据号猜来源',
      '没有准确出运关联',
      '准确来源订单不可见',
      '历史草稿未形成应收',
      '应收待财务确认，确认前不能登记收款核销',
      '已作废票据不可新增核销',
      '已有收款核销，须先冲回核销',
      '已有贷项抵扣',
      '财务驳回',
      '已确认入账',
      '需要客户关系登记权限（业务员）',
      '未找到来源客户，不能登记催收',
      '更正验收日 · {0}',
      '核对账期 · {0}',
      '已逾期 {0} 天',
    ];

    for (const key of wave42Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      const w42RuntimeSamples: Array<[string, string]> = [
        // 1. RebatePanel deadlines & badges
        [uiText('缺单证'), 'Missing docs'],
        [uiText('可申报'), 'Ready to file'],
        [uiText('临近期限'), 'Due soon'],
        [uiText('已过期限'), 'Overdue'],
        [uiText('申报期限'), 'Filing deadline'],
        [uiText('缺失单证'), 'Missing documents'],
        [uiText('报关单未放行'), 'Customs not cleared'],
        [uiText('报关单附件'), 'Customs attachment'],
        [ui` · 剩 ${12} 天`, ' · 12 d left'],
        [ui` · 超 ${5} 天`, ' · 5 d overdue'],
        // 2. fulfillmentKit timeline & status pills
        [uiText('已登记放行'), 'Customs release recorded'],
        [uiText('已登记申报'), 'Declaration recorded'],
        [uiText('报关资料已保存'), 'Customs details saved'],
        [uiText('单证处理中'), 'Preparing docs'],
        [uiText('待实际出运'), 'Ready to ship'],
        [uiText('已清关'), 'Cleared'],
        // 3. CustomerStatements blocker
        [uiText('先在 设置 › 公司档案 填写公司抬头，才能生成对账单'), 'Complete the company legal name in Settings > Company Profile before generating statements'],
        [uiText('该客户截至今天没有未结应收或待核销到账，无需对账单'), 'No open receivables or unapplied receipts for this customer as of today'],
        // 4. InvoicePage ActionBar buttons & disabled reasons
        [uiText('登记银行扣费'), 'Record bank charge'],
        [uiText('尾差核销'), 'Write off difference'],
        [uiText('红冲更正'), 'Credit adjustment'],
        [uiText('没有准确 CI 关联，不能从票据号猜来源'), 'No exact CI link; cannot guess the source from invoice number'],
        [uiText('未收超过 50 USD，不属于尾差'), 'Open balance exceeds 50 USD; not a minor difference'],
        [uiText('本票银行扣费已达 100 USD 上限'), 'Bank charges on this invoice reached the 100 USD limit'],
        [uiText('需要坏账核销审批权限'), 'Requires bad-debt write-off approval access'],
        [uiText('需要核销审批权限'), 'Requires write-off approval access'],
        // 5. Nested template interpolation fixes (RebatePanel fileSpec, InvoicePage dueSpec & collectSpec)
        [
          ui`${'INV-1'} · ${'Sup A'}${ui` · 拆配 ${'50%'}`} · 本票计税 ${'100.00 CNY'} → 退 ${'13.00 CNY'}${''}`,
          'INV-1 · Sup A · Split 50% · Batch taxable 100.00 CNY -> Rebate 13.00 CNY',
        ],
        [
          ui`${'INV-2'} · ${'Sup B'}${''} · 本票计税 ${'90.00 CNY'} → 退 ${'11.70 CNY'}${ui`（${'10.00 CNY'} 不在商品项中不计）`}`,
          'INV-2 · Sup B · Batch taxable 90.00 CNY -> Rebate 11.70 CNY (10.00 CNY excluded from items)',
        ],
        [ui`更正验收日 · ${'INV-1'}`, 'Correct acceptance date · INV-1'],
        [ui`核对账期 · ${'INV-1'}`, 'Verify payment due date · INV-1'],
        [ui`${'CustA'} · 未收 ${'100.00 USD'}${` · ${uiText('待核对账期')}`}`, 'CustA · Open 100.00 USD · Terms to verify'],
        [ui`${'CustA'} · 未收 ${'100.00 USD'}${` · ${ui`已逾期 ${5} 天`}`}`, 'CustA · Open 100.00 USD · Overdue 5 days'],
        [ui`${'CustA'} · 未收 ${'100.00 USD'}${` · ${uiText('未逾期')}`}`, 'CustA · Open 100.00 USD · Not overdue'],
      ];

      for (const [actual, expected] of w42RuntimeSamples) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
        expect(HAS_PERM_CODE.test(actual), actual).toBe(false);
      }

      // Render InvoicePage detail ActionBar in en-US and verify zero Chinese remnants
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      act(() => {
        root.render(
          <ActionBar
            actions={[
              { label: '来源 CI / 作废回程', onClick: () => {}, reason: '没有准确 CI 关联，不能从票据号猜来源' },
              { label: '登记银行扣费', onClick: () => {}, reason: '先把到账核销到本票' },
              { label: '尾差核销', onClick: () => {}, reason: '未收超过 50 USD，不属于尾差' },
              { label: '红冲更正', onClick: () => {}, reason: '需要核销审批权限' },
            ]}
          />,
        );
      });
      const rendered = host.textContent || '';
      expect(rendered).toContain('Record bank charge');
      expect(rendered).toContain('Write off difference');
      expect(rendered).toContain('Credit adjustment');
      expect(rendered).toContain('No exact CI link; cannot guess the source from invoice number');
      expect(rendered).toContain('Open balance exceeds 50 USD; not a minor difference');
      expect(HAS_ZH.test(rendered), rendered).toBe(false);
      expect(HAS_FULLWIDTH.test(rendered), rendered).toBe(false);

      setInterfaceLanguage('zh-CN');
      expect(uiText('缺单证')).toBe('缺单证');
      expect(uiText('申报期限')).toBe('申报期限');
      expect(uiText('登记银行扣费')).toBe('登记银行扣费');
      expect(uiText('尾差核销')).toBe('尾差核销');
      expect(uiText('红冲更正')).toBe('红冲更正');
      expect(uiText('未收超过 50 USD，不属于尾差')).toBe('未收超过 50 USD，不属于尾差');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('Wave 43: seals fixed mistFulfillment state.events audit titles (100.0/100.0) with zero duplicates, zero cross-locale conflicts, and clean en-US runtime rendering', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】《》“”‘’、]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    // AST duplicate-key check across services/locales/en-US-reviewed.ts
    const reviewedPath = path.resolve(__dirname, '../../services/locales/en-US-reviewed.ts');
    const reviewedSrc = fs.readFileSync(reviewedPath, 'utf8');
    const sf = ts.createSourceFile(reviewedPath, reviewedSrc, ts.ScriptTarget.Latest, true);
    const seenKeys = new Set<string>();
    const dupKeys: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'reviewedEnglish' &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        for (const prop of node.initializer.properties) {
          if (ts.isPropertyAssignment(prop) && (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name))) {
            const k = prop.name.text;
            if (seenKeys.has(k)) dupKeys.push(k);
            seenKeys.add(k);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(dupKeys).toEqual([]);

    const wave43Keys = [
      // Targeted 99.8 -> 100.0 document audit events (mistFulfillment.ts:3793, 3841, 3852)
      '保存单据版本',
      '签发单据并返回来源',
      '已归档外部机构签发原件',
      // Remaining fixed system audit event titles in server/src/shared/mistFulfillment.ts
      '登记实体样品',
      '确认大货内随本批出运口径',
      '确认独立实物口径',
      '更新样品资料',
      '已发起准确来源QC',
      'QC认领任务',
      '业务记录需求方样品确认',
      '登记实际生产尺码计划',
      '登记客户接受最终数量差异',
      '已登记批准合同线下发出',
      '已登记供应商线下确认',
      '采购承诺已提交审批',
      '申请人撤回采购审批，退回草稿',
      '登记实际库存交接',
      '隔离料已送复检',
      '隔离料复检通过后恢复可用',
      '不合格隔离料已报废',
      '不合格隔离料已退供应商',
      '负责人确认隔离料追偿',
      '撤回隔离料追偿决定',
      '负责人确认隔离料不追偿',
      '撤回不追偿决定',
      '登记已核实合同收货与分批条款',
      '提交本票出运交接',
      '后勤接手本票出运',
      '仓库完成本票出库交运',
      '冲回本票仓库出库交运',
      '核对原签发单据并补充面料颜色明细',
      '核对原签发单据并补充分色分码装箱明细',
      '保存数量守恒的装箱分配',
      '已登记到港',
      '单据准备完毕，返回业务发送',
      '内销发货准备完毕，可登记发货',
      '业务已登记对客发送CI/PL',
      '已登记实际出运',
    ];

    for (const key of wave43Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');

      for (const key of wave43Keys) {
        const translated = uiText(key);
        expect(translated, key).toBe(reviewedEnglish[key]);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_PERM_CODE.test(translated), `${key} -> ${translated}`).toBe(false);
      }

      // Explicit runtime assertions for the two 99.8 -> 100.0 closure items
      expect(uiText('保存单据版本')).toBe('Saved document version');
      expect(uiText('签发单据并返回来源')).toBe('Issued document and returned to source');
      expect(uiText('已归档外部机构签发原件')).toBe('Archived original issued by external authority');

      setInterfaceLanguage('zh-CN');
      expect(uiText('保存单据版本')).toBe('保存单据版本');
      expect(uiText('签发单据并返回来源')).toBe('签发单据并返回来源');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('Wave 45 i18n zero-mix closure', () => {
  it('ensures all 4 Wave 45 Track A backing material keys have zero duplicates, zero cross-file conflicts, zero Chinese/fullwidth/perm-code remnants, and accurate runtime translation', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    // AST duplicate-key check across services/locales/en-US-reviewed.ts
    const reviewedPath = path.resolve(__dirname, '../../services/locales/en-US-reviewed.ts');
    const reviewedSrc = fs.readFileSync(reviewedPath, 'utf8');
    const sf = ts.createSourceFile(reviewedPath, reviewedSrc, ts.ScriptTarget.Latest, true);
    const seenKeys = new Set<string>();
    const dupKeys: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'reviewedEnglish' &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        for (const prop of node.initializer.properties) {
          if (ts.isPropertyAssignment(prop) && (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name))) {
            const k = prop.name.text;
            if (seenKeys.has(k)) dupKeys.push(k);
            seenKeys.add(k);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(dupKeys).toEqual([]);

    const wave45Keys: Array<[string, string]> = [
      ['要求填写复合材料价', 'Require backing material price'],
      ['须填写大于 0 的复合材料价', 'Enter a backing material price greater than 0'],
      ['{0}（+{1}% · 必填复合材料价）', '{0} (+{1}% · backing material price required)'],
      ['{0} · 复合材料价（CNY/米）', '{0} · Backing material price (CNY/m)'],
    ];

    for (const [key, expected] of wave45Keys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(reviewedEnglish[key], `value mismatch for ${key}`).toBe(expected);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');

      expect(uiText('要求填写复合材料价')).toBe('Require backing material price');
      expect(uiText('须填写大于 0 的复合材料价')).toBe('Enter a backing material price greater than 0');
      expect(ui`${'TPU复合'}（+${12}% · 必填复合材料价）`).toBe('TPU复合 (+12% · backing material price required)');
      expect(ui`${'TPU复合'} · 复合材料价（CNY/米）`).toBe('TPU复合 · Backing material price (CNY/m)');
      expect(uiText('TPU复合（+12% · 必填复合材料价）')).toBe('TPU复合 (+12% · backing material price required)');
      expect(uiText('TPU复合 · 复合材料价（CNY/米）')).toBe('TPU复合 · Backing material price (CNY/m)');

      setInterfaceLanguage('zh-CN');
      expect(uiText('要求填写复合材料价')).toBe('要求填写复合材料价');
      expect(uiText('须填写大于 0 的复合材料价')).toBe('须填写大于 0 的复合材料价');
      expect(ui`${'TPU复合'}（+${12}% · 必填复合材料价）`).toBe('TPU复合（+12% · 必填复合材料价）');
      expect(ui`${'TPU复合'} · 复合材料价（CNY/米）`).toBe('TPU复合 · 复合材料价（CNY/米）');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('Wave 46 Track D status pill & conclusion en-US closure', () => {
  it('ensures all Wave 46 Track D keys have zero duplicates, zero cross-6-file conflicts, zero Chinese/fullwidth/perm-code remnants, and accurate runtime translation', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const HAS_PERM_CODE = /\b[a-z]+:(?:read|write|admin|approve|reconcile|inspect|system)\b/i;
    const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort();

    // AST duplicate-key check across services/locales/en-US-reviewed.ts
    const reviewedPath = path.resolve(__dirname, '../../services/locales/en-US-reviewed.ts');
    const reviewedSrc = fs.readFileSync(reviewedPath, 'utf8');
    const sf = ts.createSourceFile(reviewedPath, reviewedSrc, ts.ScriptTarget.Latest, true);
    const seenKeys = new Set<string>();
    const dupKeys: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'reviewedEnglish' &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        for (const prop of node.initializer.properties) {
          if (ts.isPropertyAssignment(prop) && (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name))) {
            const k = prop.name.text;
            if (seenKeys.has(k)) dupKeys.push(k);
            seenKeys.add(k);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(dupKeys).toEqual([]);

    const wave46NewKeys: Array<[string, string]> = [
      ['主动建议已关闭', 'Proactive suggestions off'],
      ['仍可手动打开小竹。', 'You can still open Xiaozhu manually.'],
      ['QC任务', 'QC task'],
      ['{0} 份', '{0} reports'],
      ['已拒收 {0} {1}', 'Rejected {0} {1}'],
      ['超分卷', 'Over-point rolls'],
      ['未回传', 'Not returned'],
      ['待检锁定', 'Locked for inspection'],
      ['已处置', 'Disposed'],
      ['开发返样', 'Development returned sample'],
      ['开发版本返样', 'Development version returned sample'],
      ['已恢复可用', 'Restored to available'],
      ['已退供应商', 'Returned to supplier'],
      ['已报废', 'Scrapped'],
      ['复检通过', 'Re-inspection passed'],
      ['复检未通过', 'Re-inspection failed'],
      ['复检有保留', 'Re-inspection conditional'],
      ['已关联出运', 'Linked to shipment'],
      ['财务已核对', 'Finance verified'],
      ['采购结算待核对', 'Procurement settlement pending check'],
      ['待按批准去向处置', 'Awaiting disposal per approved destination'],
      ['本批没有待处置数量。', 'No quantity awaiting disposal in this batch.'],
      ['按公斤采购的坯布须填写每米重量（公斤/米）', 'Enter weight per metre (kg/m) for greige purchased by kg'],
      ['约定加工损耗须在 0–50 之间', 'Agreed processing loss must be between 0 and 50'],
      ['每米坯布重量须在 0.01–10 之间', 'Greige weight per metre must be between 0.01 and 10'],
    ];

    for (const [key, expected] of wave46NewKeys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(reviewedEnglish[key], `value mismatch for ${key}`).toBe(expected);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    const wave46AllStatusLabels = [
      '待认领',
      '处理中',
      '报告已回传',
      '质量阻断',
      '待业务恢复',
      '通过',
      '有保留通过',
      '不通过',
      '面料QC',
      '成衣QC',
      '样品评审',
      '生产检验',
      '退料复检',
      '来料检验',
      '巡检',
      '可用',
      '待来料检验',
      '隔离待处置',
      '借样在外',
      '已出清',
      '待检',
      '隔离中',
      '正在读取当前焦点',
      '主动建议已关闭',
      '仍可手动打开小竹。',
    ];

    try {
      setInterfaceLanguage('en-US');

      for (const [key, expected] of wave46NewKeys) {
        if (key.includes('{0}')) continue;
        const translated = uiText(key);
        expect(translated, key).toBe(expected);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_PERM_CODE.test(translated), `${key} -> ${translated}`).toBe(false);
      }
      expect(ui`${2} 份`).toBe('2 reports');
      expect(ui`已拒收 ${5} ${'pcs'}`).toBe('Rejected 5 pcs');

      for (const label of wave46AllStatusLabels) {
        const translated = uiText(label);
        expect(translated, label).not.toBe(label);
        expect(HAS_ZH.test(translated), `${label} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${label} -> ${translated}`).toBe(false);
        expect(HAS_PERM_CODE.test(translated), `${label} -> ${translated}`).toBe(false);
      }

      setInterfaceLanguage('zh-CN');
      expect(uiText('报告已回传')).toBe('报告已回传');
      expect(uiText('主动建议已关闭')).toBe('主动建议已关闭');
      expect(uiText('借样在外')).toBe('借样在外');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('Wave 58 Track C full-site W48-W57 en-US zero-mix closure', () => {
  it('covers AiGuideOverlay, uiAgentExecutor, aiGuide, ai.tsx, WorkspaceApp, HomePage, ShippingPlansPanel, FabricCostingPanel, FinancePage & BatchPurchaseEditor with zero conflicts, Chinese, fullwidth, or permission code leaks', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const HAS_PERM_CODE = /\b[a-z][a-z0-9_]*:(?:read|write|admin|approve|reconcile|inspect|system|export|import|delete|clear|handle|chat|salary)\b|INSUFFICIENT_SCOPE/i;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

    // AST check: zero duplicate direct keys in en-US-reviewed.ts
    const reviewedFile = path.resolve(process.cwd(), 'services/locales/en-US-reviewed.ts');
    const sf = ts.createSourceFile(reviewedFile, fs.readFileSync(reviewedFile, 'utf8'), ts.ScriptTarget.Latest, true);
    const seen = new Map<string, number>();
    const duplicates: string[] = [];
    const walk = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
          if (ts.isPropertyAssignment(prop) && (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name))) {
            const key = prop.name.text;
            const line = sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1;
            if (seen.has(key)) duplicates.push(`${key} (lines ${seen.get(key)} & ${line})`);
            else seen.set(key, line);
          }
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(sf);
    expect(duplicates).toEqual([]);

    const wave58NewKeys: Array<[string, string]> = [
      // AiGuideOverlay.tsx
      ['已填好，请核对后点击确认', 'Filled in - please review and click confirm'],
      ['正在识别新界面并续接…', 'Scanning new page to continue...'],
      ['正在填写…', 'Filling in...'],
      ['正在选择…', 'Selecting...'],
      ['正在打开…', 'Opening...'],
      ['正在前往…', 'Navigating...'],
      ['正在协助…', 'Assisting...'],
      ['请核对后点击确认', 'Review and click confirm'],
      ['请在此操作', 'Take action here'],
      ['正在前往：{0}', 'Navigating to: {0}'],
      ['正在填入：{0}', 'Filling in: {0}'],
      ['正在选择：{0}', 'Selecting: {0}'],
      ['正在打开：{0}', 'Opening: {0}'],
      ['正在点击…', 'Clicking...'],
      ['小竹正在续接 · {0}', 'Xiaozhu continuing · {0}'],
      ['小竹正在协助 ({0}/{1}) · {2}', 'Xiaozhu assisting ({0}/{1}) · {2}'],
      ['继续', 'Continue'],
      ['我来接管', 'Take over'],
      ['继续下一步', 'Next step'],
      // uiAgentExecutor.ts & aiGuide.ts
      ['请从相近项选择：', 'Choose from close matches: '],
      ['未找到匹配选项，请手动选择（相近项：', 'No exact option found; please select manually (closest: '],
      ['未找到匹配选项，请手动选择', 'No matching option found; please select manually'],
      ['正在前往目标页面…', 'Navigating to target page...'],
      ['请按提示操作', 'Follow the prompt'],
      ['已由你接管', 'Taken over by you'],
      ['页面跳转失败', 'Page navigation failed'],
      ['未找到目标控件，请手动继续', 'Target control not found; please continue manually'],
      ['无法自动切换此选项，请手动确认', 'Could not switch this option automatically; please confirm manually'],
      ['当前下拉不可编辑，请手动确认', 'This dropdown is not editable; please confirm manually'],
      ['无法自动填写此项，请手动输入', 'Could not fill this field automatically; please enter it manually'],
      ['正在识别新页面表单…', 'Scanning new page form...'],
      ['协助完成', 'Assistance complete'],
      ['已识别新页面，继续协助…', 'New page detected, continuing...'],
      ['…(共 {0} 项，更多项可直接 select 匹配)', '...({0} items total; select directly to match more)'],
      // components/mist/ai.tsx
      ['请允许麦克风权限后重试', 'Allow microphone permission and try again'],
      ['未检测到可用麦克风', 'No available microphone detected'],
      ['未听到语音，请重试', 'No speech detected; please try again'],
      ['语音识别网络异常，请重试', 'Voice recognition network error; please try again'],
      ['语音识别失败，请重试', 'Voice recognition failed; please try again'],
      ['当前浏览器不支持语音输入', 'Voice input is not supported in this browser'],
      ['语音识别启动失败，请重试', 'Could not start voice recognition; please try again'],
      ['让小竹在界面上帮我操作（{0} 步）', 'Let Xiaozhu do this on screen ({0} steps)'],
      ['正在聆听，请直接说出需求…', 'Listening - speak your request...'],
      ['停止语音输入', 'Stop voice input'],
      ['语音输入', 'Voice input'],
      ['松开将文件带入小竹分析', 'Drop files for Xiaozhu to analyze'],
      ['支持表格、PDF、单据图片', 'Supports spreadsheets, PDFs, and document images'],
      // WorkspaceApp.tsx
      ['财务今日工作从哪开始', 'Where should finance start today?'],
      ['帮我登记一笔银行到账并核销', 'Help me record a bank receipt and reconcile it'],
      ['查看本周出运计划', "View this week's shipping plans"],
      ['带我新建一票出运', 'Walk me through creating a shipment'],
      ['带我新建一笔面料订单', 'Walk me through creating a fabric order'],
      ['面料工艺核价怎么算', 'How is fabric process costing calculated?'],
      ['帮我查待下单采购合同', 'Find purchase contracts pending placement'],
      ['产前样与大货质检怎么推进', 'How do I advance pre-production samples and bulk QC?'],
      ['生产异常暂停怎么跟进恢复', 'How do I follow up and resume paused production?'],
      ['新公司上线初始化怎么配', 'How do I configure initial setup for a new company?'],
      ['怎么配置审批流与岗位权限', 'How do I configure approval flows and role permissions?'],
      ['公司数据尚未读取，请稍后再试。', 'Company data has not loaded yet. Please try again shortly.'],
      ['上一个问题仍在处理。内容已保留，请等待完成后重试。', 'The previous question is still running. Your draft was kept - wait for it to finish and try again.'],
      ['公司数据尚未读取，请完成读取后重试。', 'Company data has not loaded yet. Wait for loading to finish and try again.'],
      ['问题超过4000个字符，请缩短后重试。', 'Question exceeds 4,000 characters. Shorten it and try again.'],
      ['连接中断，回复未完成', 'Connection interrupted; reply incomplete'],
      ['助手响应格式无效，请重试', 'Invalid assistant response format; please try again'],
      ['模型请求未完成，请重试', 'Model request did not complete; please try again'],
      ['请结合当前「{0}」页面，为我梳理操作步骤并开启原地引导。', 'Review the current "{0}" page, outline the steps, and start on-page guidance.'],
      // HomePage.tsx
      ['业务员上手', 'Sales quickstart'],
      ['采购跟单上手', 'Procurement quickstart'],
      ['生产与 QC 上手', 'Production & QC quickstart'],
      ['船务单证上手', 'Logistics & docs quickstart'],
      ['财务工作台上手', 'Finance quickstart'],
      ['管理员工作台上手', 'Admin quickstart'],
      ['新建面料订单', 'New fabric order'],
      ['新建客户报价', 'New customer quote'],
      ['催办未到定金', 'Follow up unpaid deposits'],
      ['起草采购合同', 'Draft purchase contract'],
      ['填采购结算单', 'Create settlement'],
      ['查本周到期交货', 'Deliveries due this week'],
      ['填产前样评审', 'Review PP sample'],
      ['报大货进度', 'Log bulk progress'],
      ['查待检验任务', 'Pending QC tasks'],
      ['建出运计划', 'New shipping plan'],
      ['核对出运单据', 'Check shipping docs'],
      ['查 7 天截关', 'Cutoffs in 7 days'],
      ['复核采购结算', 'Review settlements'],
      ['查逾期应收', 'Overdue receivables'],
      ['打开待我审批', 'My pending approvals'],
      ['看经营汇总', 'Executive summary'],
      ['岗位手册', 'Role guide'],
      ['关闭岗位快捷上手', 'Dismiss role quickstart'],
      ['当前公司已变化，请重新打开待办', 'Active company changed; please reopen the task'],
      ['待办资料已更新，请重新打开后核对', 'Task details were updated; please reopen and verify'],
      ['待办资料不可用，请重新读取后核对', 'Task details unavailable; please reload and verify'],
      ['已完成事项', 'Task marked done'],
      ['已重新打开事项', 'Task reopened'],
      ['完成人', 'Completed by'],
      ['完成时间', 'Completed at'],
      ['交接范围', 'Handover scope'],
      ['核对内容', 'Verification items'],
      // ShippingPlansPanel.tsx
      ['不同客户的订单不能合并到同一出运计划，请先按单一客户勾选', 'Orders from different customers cannot be combined into one shipping plan; select a single customer first'],
      ['外贸出口与国内贸易订单不能合并到同一出运计划', 'Export and domestic trade orders cannot be combined into one shipping plan'],
      ['取消失败', 'Cancellation failed'],
      ['按已选条目新建出运计划', 'New shipping plan from selected lines'],
      ['请填写目标船期', 'Enter target sailing date'],
      ['请至少选择一条订单条目', 'Select at least one order line'],
      ['每条明细的计划数量须大于 0', 'Planned quantity for each line must be greater than 0'],
      // FabricCostingPanel.tsx
      ['CNY/米', 'CNY/m'],
      ['面料核价 {0}', 'Fabric costing {0}'],
      ['标准 {0} V{1}', 'Standard {0} V{1}'],
      ['含税出厂价 {0} CNY/米（原料 {1} + 工费 {2}）', 'Tax-incl. ex-factory {0} CNY/m (Material {1} + Processing {2})'],
      ['含税出厂价 {0} CNY/米（原料 {1} + 工费 {2} + 比例加项 {3}）', 'Tax-incl. ex-factory {0} CNY/m (Material {1} + Processing {2} + % Finish {3})'],
      ['请先选择启用的面料核价标准', 'Select an active fabric costing standard first'],
      ['请填写米克重、纱支、颜色数与起订米数', 'Enter weight (g/m), yarn count, color count, and order meters'],
      ['请完善每项纤维归类键与占比', 'Complete the fiber key and ratio for every composition line'],
      ['请完善其它特殊加工的名称与金额', 'Complete the name and fee for every custom processing line'],
      ['供应商实报价须为有效数字', 'Supplier quote must be a valid number'],
      ['复合材料价须为有效数字', 'Backing material price must be a valid number'],
      ['参数无效', 'Invalid parameters'],
      ['回执未包含核价快照编号', 'Receipt did not include a costing snapshot ID'],
      ['面料核价快照 {0} 已保存', 'Fabric costing snapshot {0} saved'],
      ['核价快照保存失败', 'Failed to save costing snapshot'],
      ['{0} g/m · {1} 支', '{0} g/m · {1}s'],
      ['单价 CNY/kg', 'Unit price CNY/kg'],
      ['特种用毛率格式错误：{0}，请使用 纤维键:用毛率', 'Invalid special yield format: {0}. Use fiberKey:yieldFactor'],
      ['特种混纺比例档位不能为空，请按 比例:加价 格式填写', 'Special blend tiers cannot be empty; use ratio:addon format'],
      ['特种混纺比例档位格式错误：{0}', 'Invalid special blend tier format: {0}'],
      ['已删除原料参考单价', 'Material reference price deleted'],
      ['删除失败', 'Delete failed'],
      ['核价标准已停用', 'Costing standard disabled'],
      ['核价标准已启用', 'Costing standard enabled'],
      ['状态切换失败', 'Failed to switch status'],
      // FinancePage.tsx & BatchPurchaseEditor.tsx
      ['付款币种', 'Payment currency'],
      ['保存合并草稿', 'Save batch draft'],
      ['没有匹配的发票', 'No matching invoices'],
      ['还没有发票', 'No invoices yet'],
      ['文件下载失败，请稍后重试', 'File download failed; please try again'],
    ];

    for (const [key, expected] of wave58NewKeys) {
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `missing in reviewedEnglish: ${key}`).toBe(true);
      expect(reviewedEnglish[key], `value mismatch for ${key}`).toBe(expected);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      const val = reviewedEnglish[key];
      expect(HAS_ZH.test(val), `Chinese in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
      expect(slots(val), `Placeholder mismatch for ${key}`).toEqual(slots(key));
    }

    try {
      setInterfaceLanguage('en-US');
      for (const [key, expected] of wave58NewKeys) {
        if (key.includes('{0}')) continue;
        const translated = uiText(key);
        expect(translated, key).toBe(expected);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_PERM_CODE.test(translated), `${key} -> ${translated}`).toBe(false);
      }

      const templateAssertions: Array<[string, string]> = [
        [ui`正在前往：${'Orders'}`, 'Navigating to: Orders'],
        [ui`正在填入：${'Customer'}`, 'Filling in: Customer'],
        [ui`正在选择：${'USD'}`, 'Selecting: USD'],
        [ui`正在打开：${'New order'}`, 'Opening: New order'],
        [ui`小竹正在续接 · ${'Order wizard'}`, 'Xiaozhu continuing · Order wizard'],
        [ui`小竹正在协助 (${2}/${5}) · ${'Filling quantity'}`, 'Xiaozhu assisting (2/5) · Filling quantity'],
        [ui`让小竹在界面上帮我操作（${4} 步）`, 'Let Xiaozhu do this on screen (4 steps)'],
        [ui`面料核价 ${'FC-2026-001'}`, 'Fabric costing FC-2026-001'],
        [ui`标准 ${'Mill A'} V${2}`, 'Standard Mill A V2'],
        [ui`${420} g/m · ${24} 支`, '420 g/m · 24s'],
        [ui`含税出厂价 ${'68.50'} CNY/米（原料 ${'42.00'} + 工费 ${'26.50'}）`, 'Tax-incl. ex-factory 68.50 CNY/m (Material 42.00 + Processing 26.50)'],
        [ui`含税出厂价 ${'74.00'} CNY/米（原料 ${'42.00'} + 工费 ${'26.50'} + 比例加项 ${'5.50'}）`, 'Tax-incl. ex-factory 74.00 CNY/m (Material 42.00 + Processing 26.50 + % Finish 5.50)'],
        [ui`面料核价快照 ${'FC-001'} 已保存`, 'Fabric costing snapshot FC-001 saved'],
        [ui`特种用毛率格式错误：${'bad'}，请使用 纤维键:用毛率`, 'Invalid special yield format: bad. Use fiberKey:yieldFactor'],
        [ui`特种混纺比例档位格式错误：${'30:x'}`, 'Invalid special blend tier format: 30:x'],
      ];
      for (const [actual, expected] of templateAssertions) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
        expect(HAS_FULLWIDTH.test(actual), actual).toBe(false);
      }

      setInterfaceLanguage('zh-CN');
      expect(uiText('业务员上手')).toBe('业务员上手');
      expect(uiText('CNY/米')).toBe('CNY/米');
      expect(uiText('付款币种')).toBe('付款币种');
      expect(uiText('保存合并草稿')).toBe('保存合并草稿');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('Wave 59A: translates 6-role alignment and shipping plan collaboration copy with zero CJK or permission-code leaks', async () => {
    await ensureEnglishCatalogue();
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[（），。：；！？【】「」『』、]/;
    const HAS_PERM_CODE = /\b(?:orders|shipments|logistics|qc|production|customs|finance):[a-z_]+\b/;
    const wave59Keys: Array<[string, string]> = [
      ['由业务员发起转正式出运', 'Conversion to formal shipment is initiated by sales'],
      ['部门主管上手', 'Sales manager quickstart'],
      ['QC 质检上手', 'QC inspection quickstart'],
      ['后勤单证上手', 'Logistics & docs quickstart'],
      ['查风险与放行', 'Risks & releases'],
      ['看本组进度', 'Team progress'],
      ['登记尾期质检', 'Log final QC'],
      ['协同出运计划', 'Shipping plan collaboration'],
      ['接手本票装箱', 'Accept & pack shipment'],
      ['核对报关单证', 'Check customs & docs'],
      ['后勤怎么接手本票、装箱并完成单证准备', 'How does logistics accept a shipment, pack cartons, and complete document preparation?'],
      ['客户冻结后怎么审批带风险放行', 'How do I approve a controlled risk release when a customer is frozen?'],
      ['产前样评审与大货巡检怎么推进', 'How do I advance pre-production sample reviews and bulk patrols?'],
      ['梳理本组待我审批的报价、订单和采购合同', "Review my team's pending quote, order, and purchase approvals"],
      ['汇总本组当前高风险预警与客户冻结情况', "Summarize my team's high-risk alerts and frozen customers"],
      ['哪些本组订单已过交期，逐张说明原因和下一步？', 'Which team orders are past due? Explain the cause and next step for each'],
      ['帮我整理本周团队业务进展与催办清单', "Compile this week's team progress and follow-up checklist"],
      ['汇总近期产前样评审和大货尾检阻塞项', 'Summarize recent PP sample review and final bulk QC blockers'],
      ['哪些生产单处于异常暂停需要复检跟进？', 'Which production branches are paused and need re-inspection follow-up?'],
      ['帮我整理本周工厂验货排程与巡检重点', "Compile this week's factory inspection schedule and patrol priorities"],
      ['列出本周待协同排期的出运计划和在途出运单', 'List shipping plans to schedule collaboratively this week and active shipments'],
      ['汇总待接手和被退回的出运任务', 'Summarize shipments awaiting acceptance or returned'],
    ];
    try {
      setInterfaceLanguage('en-US');
      for (const [key, expected] of wave59Keys) {
        const translated = uiText(key);
        expect(translated, key).toBe(expected);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_PERM_CODE.test(translated), `${key} -> ${translated}`).toBe(false);
      }
      const planLine = ui`梳理 ${3} 份待排期或待转正式出运的出运计划`;
      expect(planLine).toBe('Review 3 shipping plans awaiting scheduling or conversion to formal shipment');
      expect(HAS_ZH.test(planLine)).toBe(false);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('Wave 61-Fix-B: translates all added P0/P1 UI and W61-3 missing keys with zero CJK or permission-code leaks', async () => {
    await ensureEnglishCatalogue();
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[（），。：；！？【】「」『』、]/;
    const HAS_PERM_CODE = /\b(?:orders|shipments|logistics|qc|production|customs|finance|invoices|tax|sensitive):[a-z_]+\b/;
    const wave61Keys: Array<[string, string]> = [
      ['无需收款', 'No payment required'],
      ['返回本票报关', 'Back to this declaration'],
      ['未签发，未形成应收。', 'Not issued; no receivable recorded.'],
      ['发票原件', 'Invoice original'],
      ['账期核对', 'Payment term verification'],
      ['银行扣费', 'Bank charges'],
      ['核销调整', 'Write-off adjustments'],
      ['须有催收记录或部分收款', 'A collection record or partial payment is required'],
      ['红冲更正须有本票到账核销记录', 'A receipt must be applied to this invoice before a correction can be recorded'],
      ['暂无催收记录', 'No collection records'],
      ['暂无操作记录', 'No activity'],
      ['结算确认后关联。', 'Link after settlement confirmation.'],
      ['直接付款分配', 'Direct payment allocations'],
      ['无未付票据', 'No unpaid invoices'],
      ['付款依据', 'Payment basis'],
      ['同刻回款待核对', 'Verify payment timing'],
      ['待二级审批', 'Pending level-2 approval'],
      ['增值税普通发票', 'VAT ordinary invoice'],
      ['其他票据', 'Other document'],
      ['待提交交接', 'Awaiting handoff submission'],
      ['待转正式出运', 'Pending shipment conversion'],
      ['业务员转正式出运', 'Sales converts to shipment'],
      ['目标发货日', 'Target dispatch date'],
      ['收货方 / 送达地址', 'Consignee / Delivery address'],
      ['请填写目标发货日', 'Enter a target dispatch date'],
      ['请填写取消原因', 'Enter a cancellation reason'],
      ['或（二选一）', 'Or (choose one)'],
      ['待核对（缺行单价）', 'Pending review (missing line unit price)'],
      ['余额资料无效，请刷新核对', 'Balance data is invalid. Refresh and verify.'],
      ['存在无效金额，请核对', 'Invalid amount detected. Please verify.'],
      ['请填写专票有效税额', 'Enter a valid tax amount for the VAT special invoice'],
      ['接收数量与拒收数量不能同时为 0', 'Accepted quantity and rejected quantity cannot both be 0'],
      ['退货运费不能为负数', 'Return freight cannot be negative'],
      ['扣款金额不能为负数', 'Deduction amount cannot be negative'],
      ['当前无合同约定以信用证付款的订单', 'No orders currently specify payment by letter of credit'],
      ['水单不可用', 'Bank slip unavailable'],
      ['候选成员读取失败，请重试', 'Failed to load candidate members. Please retry.'],
      ['账号已创建，但自动分配业务小组失败，请前往小组范围补配', 'Account created, but auto-assigning business groups failed. Configure them in team scopes.'],
      ['操作人名单读取失败，暂显示编号', 'Failed to load operator names; showing IDs temporarily'],
      ['已交接后勤，请在“出运准备”按票发起出运交接', 'Handed off to logistics; initiate per-shipment handoff under Shipping Preparation'],
      ['存在无效占比', 'Invalid percentage detected'],
      ['已收数量资料无效，请刷新核对', 'Received quantity data is invalid. Refresh and verify.'],
      ['预付 · 待结算抵扣', 'Prepayment · Pending settlement offset'],
      ['预付 · 部分已抵扣', 'Prepayment · Partially offset'],
      ['预付 · 已全部抵扣', 'Prepayment · Fully offset'],
      ['门幅：英寸', 'Width: inch'],
      ['门幅：cm', 'Width: cm'],
      ['长度：码', 'Length: yard'],
      ['长度：米', 'Length: meter'],
      ['请填写扣分', 'Enter points'],
    ];
    try {
      setInterfaceLanguage('en-US');
      for (const [key, expected] of wave61Keys) {
        const translated = uiText(key);
        expect(translated, key).toBe(expected);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_FULLWIDTH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(HAS_PERM_CODE.test(translated), `${key} -> ${translated}`).toBe(false);
      }
      const ciPending = ui`将生成应收：${uiText('待核对（缺行单价）')}，${'Net 30'}，${uiText('待财务确认金额')}。`;
      expect(ciPending).toBe('Will create receivable: Pending review (missing line unit price), Net 30, pending finance amount confirmation.');
      expect(HAS_ZH.test(ciPending)).toBe(false);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('Wave 70-Fix-A i18n EN coverage & hijack closure', () => {
  it('has zero placeholder slot mismatches in standalone en-US.json', () => {
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
    const mismatches = Object.entries(english).filter(([k, v]) => JSON.stringify(slots(k)) !== JSON.stringify(slots(v)));
    expect(mismatches).toEqual([]);
  });

  it('removes shadowed duplicate {0}原件记录异常 key and keeps :2736 active', async () => {
    expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, '{0}原件记录异常，请重新生成{0}草稿')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, '{0}原件记录异常，请重新生成{1}草稿')).toBe(true);
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('BL原件记录异常，请重新生成BL草稿')).toBe('Generated record for BL is invalid. Regenerate the BL draft.');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('validates all 69 Wave 70-Fix-A entries and translates priority Wave 67-68 & hijacked keys with zero CJK remnants', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const HAS_PERM_CODE = /\b[a-z]+(?:_[a-z]+)*:(?:read|write|approve|manage|admin|delete|create|export)\b/;
    const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
    const file = path.resolve(process.cwd(), 'services/locales/en-US-reviewed.ts');
    const source = fs.readFileSync(file, 'utf8');
    const marker = '// Wave 70-Fix-A: Wave 66-69 EN coverage & regex hijack fixes';
    const markerIdx = source.indexOf(marker);
    expect(markerIdx).toBeGreaterThan(-1);
    const slice = source.slice(markerIdx);
    const sf = ts.createSourceFile('wave70-slice.ts', `const x = {\n${slice}`, ts.ScriptTarget.Latest, true);
    const keys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && ts.isStringLiteral(node.initializer)) {
        const key = node.name.text;
        const val = node.initializer.text;
        keys.push(key);
        expect(HAS_ZH.test(val), `CJK in EN value for ${key}: ${val}`).toBe(false);
        expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
        expect(HAS_PERM_CODE.test(val), `Internal permission code in EN value for ${key}: ${val}`).toBe(false);
        expect(slots(val), `Slot mismatch for ${key}`).toEqual(slots(key));
        expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(auditEnglish, key), `conflicts with auditEnglish: ${key}`).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(connectionEnglish, key), `conflicts with connectionEnglish: ${key}`).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(mailReceivingEnglish, key), `conflicts with mailReceivingEnglish: ${key}`).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(sampleCustodyEnglish, key), `conflicts with sampleCustodyEnglish: ${key}`).toBe(false);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(keys.length).toBe(533);

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      const staticChecks: Array<[string, string]> = [
        // Hijack fixes
        ['发送待确认，请检查后重发', 'Delivery unconfirmed. Check and resend'],
        ['确认删除原料参考单价？', 'Delete material reference unit price?'],
        ['确认尚未保存', 'Confirmation not saved'],
        // Priority missing keys
        ['不合格待恢复', 'Failed, pending recovery'],
        ['发票不可用', 'Invoice unavailable'],
        ['财务数据读取失败', 'Failed to load finance data'],
        ['存在未填或无效汇率', 'Missing or invalid FX rate'],
        ['存在未填或无效汇率，请先填写有效的跨币种汇率', 'Missing or invalid FX rate. Enter a valid cross-currency rate first'],
        ['请为所选跨币种发票填写大于零的有效汇率后再核销。', 'Enter a valid FX rate greater than 0 for each selected cross-currency invoice before reconciling.'],
        ['米克重、纱支、颜色数与起订米数须为大于 0 的有效数字', 'Fabric weight (g/m), yarn count, color count, and MOQ meters must be valid numbers greater than 0'],
        ['覆盖原料单价须为大于 0 的有效数字', 'Override material unit price must be a valid number greater than 0'],
        ['其它特殊加工金额须为不小于 0 的有效数字', 'Other special processing amount must be a valid number of at least 0'],
        ['供应商实报价须为大于 0 的有效数字', 'Actual supplier quote must be a valid number greater than 0'],
        ['应付数据读取失败', 'Failed to load payables data'],
        ['当前账号无权查看应付与账务', 'This account cannot view payables and ledgers'],
        ['存在无效金额', 'Invalid amount detected'],
        ['名下暂无负责对象', 'No assigned records'],
        ['审批人已保存', ' approvers saved'],
        ['取消订舱', 'Cancel booking'],
        ['库存不可见', 'Inventory unavailable'],
        ['正在解析表格…', 'Parsing spreadsheet...'],
        ['订单导入进度', 'Order import progress'],
        ['正在加载批量导入…', 'Loading batch import...'],
        ['成员已加入公司', 'Member added to company'],
        ['暂不能转', 'Not transferable'],
        ['转入', 'Include'],
        ['历史整单转单', 'Legacy full-order conversion'],
        ['附件上传中，请稍候', 'Uploading attachment, please wait'],
        ['复制失败，请手动选中复制', 'Copy failed. Select and copy manually'],
        ['新版本尚未建立', 'New version not created'],
        ['尚未留档', 'Not archived yet'],
        ['计划尚未保存', 'Plan not saved'],
      ];
      for (const [zh, expected] of staticChecks) {
        const translated = uiText(zh);
        expect(translated, zh).toBe(expected);
        expect(HAS_ZH.test(translated), `${zh} -> ${translated}`).toBe(false);
      }

      const templateChecks: Array<[string, string]> = [
        [ui`移除第 ${2} 条`, 'Remove line 2'],
        [ui`第 ${2} 条明细已填写数量或备注，请先选择订单条目或移除该行`, 'Line 2 has a quantity or note. Select an order line or remove this row first'],
        [ui`移除 ${'spec.pdf'}`, 'Remove spec.pdf'],
        [ui`来源订单 ${'PO-1'}`, 'Source order PO-1'],
        [ui`${'ACME'} · 客户款归属`, 'ACME · Customer funds allocation'],
        [ui`确认导入 ${3} 笔`, 'Confirm import (3)'],
        [ui`银行流水已导入 ${3} 笔`, 'Imported 3 bank statement entries'],
        [ui`银行流水已导入 ${3} 笔，跳过 ${1} 笔已存在流水`, 'Imported 3 bank statement entries, skipped 1 existing'],
        [ui`重克重档 ${1} 下限 g/m`, 'Heavyweight tier 1 min g/m'],
        [ui`混纺规则 ${1} 主纤维键`, 'Blend rule 1 primary fiber key'],
        [ui`后整理 ${1} 计费方式`, 'Finishing 1 billing basis'],
        [ui`删除后“${'Cotton'}”将不再出现在原料参考单价表中。`, 'After deletion, "Cotton" will no longer appear in the material reference unit price table.'],
        [ui` · 结算 ${'ST-1'}`, ' · Settlement ST-1'],
        [ui`旧付款由 ${'Lin'} 于 ${'2026-12-01'} 对应到计划`, 'Legacy payment linked to plan by Lin on 2026-12-01'],
        [ui`同一张票只能对应同币种合同（${'USD'}）`, 'One bill can only match contracts in the same currency (USD)'],
        [ui`${'PO-1'} 本票金额`, 'PO-1 bill amount'],
        [ui`${'PO-1'} 关联结算`, 'PO-1 linked settlement'],
        [ui` · 可申请 ${'100.00 USD'}`, ' · Requestable 100.00 USD'],
        [ui`${'AP-1'} 申请金额`, 'AP-1 request amount'],
        [ui`${'Prepayment'}金额`, 'Prepayment amount'],
        [ui`名下 ${2} 项：${'A; B'}${''}`, '2 assigned: A; B'],
        [ui`调整${'Order'}审批人`, 'Edit Order approvers'],
        [ui`${'Order'}审批人`, 'Order approvers'],
        [ui`停用 ${'Provider'}`, 'Disable Provider'],
        [ui`启用 ${'Provider'}`, 'Enable Provider'],
        [ui`接入人 ${'Lin'}`, 'Connected by Lin'],
        [ui`${'Mill A'} · 历史工厂`, 'Mill A · Historical factory'],
        [ui`附件不可用（${'F-1'}）`, 'Attachment unavailable (F-1)'],
      ];
      for (const [actual, expected] of templateChecks) {
        expect(actual).toBe(expected);
        expect(HAS_ZH.test(actual), actual).toBe(false);
      }
      // Verify AdminApprovalAuthorities concatenation produces clean spacing with real row labels
      const approvalToast = uiText('面料订单') + uiText('审批人已保存');
      expect(approvalToast).toBe('Fabric orders approvers saved');
      expect(HAS_ZH.test(approvalToast)).toBe(false);
      expect(uiText('面料采购合同') + uiText('审批人已保存')).toBe('Fabric purchase contract approvers saved');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W111: translates dialogsW111English accurately with zero CJK/fullwidth remnants or conflicts', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】“”‘’、]/;
    for (const [key, val] of Object.entries(dialogsW111English)) {
      expect(HAS_ZH.test(val), `CJK in EN value for ${key}: ${val}`).toBe(false);
      expect(HAS_FULLWIDTH.test(val), `Fullwidth punctuation in EN value for ${key}: ${val}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
    }
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('签字')).toBe('Signature');
      expect(uiText('发往仓库')).toBe('Send to warehouse');
      expect(uiText('不关联档案')).toBe('No archive link');
      expect(uiText('归还样品')).toBe('Return');
      expect(uiText('归还')).toBe('Returned');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W112: uiUnit handles count unit 个 as pcs in en-US and sample verb keys preserve timeline past participles', async () => {
    const newVerbEntries = [
      ['借出样品', 'Lend'],
      ['寄出样品', 'Send'],
      ['移位样品', 'Relocate'],
    ] as const;
    for (const [key, expected] of newVerbEntries) {
      expect(sampleCustodyEnglish[key], key).toBe(expected);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
    }
    try {
      setInterfaceLanguage('zh-CN');
      expect(uiUnit('个')).toBe('个');
      expect(uiUnit('项')).toBe('项');
      expect(uiUnit(' 米 ')).toBe('米');
      expect(uiUnit('件')).toBe('件');
      expect(uiUnit('')).toBe('');
      expect(uiUnit(undefined)).toBe('');
      expect(uiUnit(null)).toBe('');

      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiUnit('个')).toBe('pcs');
      expect(uiUnit(' 个 ')).toBe('pcs');
      expect(uiUnit('项')).toBe('items');
      expect(uiUnit(' 项 ')).toBe('items');
      expect(uiUnit('米')).toBe('m');
      expect(uiUnit('件')).toBe('pcs');
      expect(uiUnit('')).toBe('');
      expect(uiUnit(undefined)).toBe('');
      expect(uiUnit(null)).toBe('');
      // KPI counter suffix in reviewedEnglish remains empty
      expect(uiText('个')).toBe('');
      expect(uiText('项')).toBe('');
      // Action verbs vs timeline past participles stay separated
      expect(uiText('借出样品')).toBe('Lend');
      expect(uiText('寄出样品')).toBe('Send');
      expect(uiText('移位样品')).toBe('Relocate');
      expect(uiText('借出')).toBe('Borrowed');
      expect(uiText('寄出')).toBe('Sent');
      expect(uiText('移位')).toBe('Relocated');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W113: translates SearchPage, TeamScopesSection, unit templates, and ModuleWorkbench validation patterns with zero CJK/conflicts', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】“”‘’、]/;
    const w113Entries: Array<[string, string]> = [
      ['关系档案', 'Relationship records'],
      ['索赔', 'Claims'],
      ['不限客户', 'Any customer'],
      ['不限供应商/工厂', 'Any supplier / factory'],
      ['不限', 'Any'],
      ['手选业务', 'Hand-picked records'],
      ['排除', 'Exclusions'],
      ['本次实收数量（{0}）', 'Received quantity this time ({0})'],
      ['实收数量（{0}）', 'Received quantity ({0})'],
      ['发往仓库数量（{0}）', 'Quantity sent to warehouse ({0})'],
      ['接收数量（{0}）', 'Accepted quantity ({0})'],
      ['拒收数量（{0}）', 'Rejected quantity ({0})'],
      ['退回数量（{0}）', 'Returned quantity ({0})'],
      ['单价（每{0}）', 'Unit price (per {0})'],
      ['MOQ（{0}）', 'MOQ ({0})'],
      ['需求数量（{0}）', 'Required quantity ({0})'],
      ['请填写{0}', 'Please fill in {0}'],
      ['{0}无效', '{0} is invalid'],
      ['请重新选择{0}', 'Please reselect {0}'],
      ['{0} {1} · {2} → {3}；只补费用，不改寄出数量。', '{0} {1} · {2} → {3}; Only add fee, do not change shipment quantity.'],
    ];
    for (const [key, expected] of w113Entries) {
      expect(dialogsW111English[key], key).toBe(expected);
      expect(HAS_ZH.test(expected), `CJK in EN value for ${key}: ${expected}`).toBe(false);
      expect(HAS_FULLWIDTH.test(expected), `Fullwidth punctuation in EN value for ${key}: ${expected}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
    }
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('关系档案')).toBe('Relationship records');
      expect(uiText('索赔')).toBe('Claims');
      expect(uiText('不限客户')).toBe('Any customer');
      expect(uiText('不限供应商/工厂')).toBe('Any supplier / factory');
      expect(uiText('不限')).toBe('Any');
      expect(uiText('手选业务')).toBe('Hand-picked records');
      expect(uiText('排除')).toBe('Exclusions');
      expect(uiText('本次实收数量（pcs）')).toBe('Received quantity this time (pcs)');
      expect(uiText('实收数量（m）')).toBe('Received quantity (m)');
      expect(uiText('发往仓库数量（m）')).toBe('Quantity sent to warehouse (m)');
      expect(uiText('接收数量（pcs）')).toBe('Accepted quantity (pcs)');
      expect(uiText('拒收数量（pcs）')).toBe('Rejected quantity (pcs)');
      expect(uiText('退回数量（pcs）')).toBe('Returned quantity (pcs)');
      expect(uiText('单价（每m）')).toBe('Unit price (per m)');
      expect(ui`MOQ（${'m'}）`).toBe('MOQ (m)');
      expect(uiText('MOQ（m）')).toBe('MOQ（m）');
      expect(uiText('需求数量（pcs）')).toBe('Required quantity (pcs)');
      expect(Object.prototype.hasOwnProperty.call(dialogsW111English, '请填写 {0}')).toBe(false);
      expect(ui`请填写${'Quantity (pcs)'}`).toBe('Please fill in Quantity (pcs)');
      expect(ui`${'Quantity (pcs)'}无效`).toBe('Quantity (pcs) is invalid');
      expect(uiText('请填写Quantity (pcs)')).toBe('请填写Quantity (pcs)');
      expect(uiText('请填写 Quantity (pcs)')).toBe('请填写 Quantity (pcs)');
      expect(uiText('Quantity (pcs)无效')).toBe('Quantity (pcs)无效');
      expect(uiText('请重新选择Quantity (pcs)')).toBe('Please reselect Quantity (pcs)');
      expect(HAS_ZH.test(ui`请填写${'Quantity (pcs)'}`)).toBe(false);
      expect(HAS_ZH.test(ui`${'Quantity (pcs)'}无效`)).toBe(false);
      expect(uiText('Tag card SMP-1 · 2 → Buyer；只补费用，不改寄出数量。')).toBe('Tag card SMP-1 · 2 → Buyer; Only add fee, do not change shipment quantity.');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W115: translates procurement transfer price, over-ship labels, SampleRequests, and DevSampleForms with zero CJK/conflicts', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[，。！？；：（）【】“”‘’、]/;
    const w115Dialogs: Array<[string, string]> = [
      ['新单价（每{0}）', 'New unit price (per {0})'],
      ['新单价', 'New unit price'],
      ['{0}：累计可出 {1}{2}（溢装上限 {3}{4}，超出 {5}{6}），{7}', '{0}: cumulative shippable {1}{2} (over-ship limit {3}{4}, excess {5}{6}), {7}'],
      ['{0}；审批意见：{1}', '{0}; Approval note: {1}'],
    ];
    for (const [key, expected] of w115Dialogs) {
      expect(dialogsW111English[key], key).toBe(expected);
      expect(HAS_ZH.test(expected), `CJK in EN value for ${key}: ${expected}`).toBe(false);
      expect(HAS_FULLWIDTH.test(expected), `Fullwidth punctuation in EN value for ${key}: ${expected}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
    }
    const w115SampleKeys: Array<[string, string]> = [
      ['据单寄出', 'Dispatch'],
      ['据单寄出 {0}', 'Dispatch {0}'],
      ['登记寄出', 'Record dispatch'],
      ['本次寄完', 'Mark request complete'],
      ['开具样品费', 'Issue sample fee'],
      ['开具样品费 · {0} {1}', 'Issue sample fee · {0} {1}'],
      ['待寄出', 'Pending dispatch'],
      ['修改索样 {0}', 'Edit sample request {0}'],
      ['取消索样 {0}', 'Cancel sample request {0}'],
      ['取消申请', 'Cancel request'],
      ['样品要求', 'Sample requirements'],
      ['需要日期', 'Needed by'],
      ['寄送地址', 'Shipping address'],
      ['关联订单', 'Linked order'],
      ['样品费币种', 'Sample fee currency'],
      ['索样单', 'Request'],
      ['寄送与收费', 'Shipping & fee'],
      ['可用 {0}', 'Available {0}'],
      ['挂卡', 'Hang tag'],
      ['色卡', 'Color card'],
      ['大货样', 'Bulk sample'],
      ['客户签收', 'Customer receipt'],
      ['请选择本版的准确实物', 'Select the exact physical item for this version'],
      ['请填写寄出数量', 'Enter the dispatch quantity'],
      ['按{0}计的实物须整数寄出', 'Items counted in {0} must be dispatched in whole numbers'],
      ['该实物须整数寄出', 'This item must be dispatched in whole numbers'],
      ['寄出数量超过可用余额 {0} {1}', 'Dispatch quantity exceeds available balance {0} {1}'],
      ['寄出数量超过可用余额 {0}', 'Dispatch quantity exceeds available balance {0}'],
      ['请填写收件方', 'Enter the recipient'],
      ['寄样费须为最多两位小数的金额和三位币种代码', 'Shipping fee must have at most 2 decimals and a 3-letter currency code'],
      ['所选位置可用数量不足：{0} {1}', 'Insufficient stock at selected location: {0} {1}'],
      ['所选位置可用数量不足：{0}', 'Insufficient stock at selected location: {0}'],
      ['请填写形态、数量和单位：米样按米或码，按份 / 张 / 个 / 色位计须为整数', 'Enter form, quantity, and unit: meter samples use m or yd; items counted in copies, sheets, pcs, or shades must be whole numbers'],
      ['已追加 {0} {1} {2}，样品仓库同一档案新增一行', 'Added {0} {1} {2}; a new row was added under the same sample archive'],
      ['已追加 {0} {1}，样品仓库同一档案新增一行', 'Added {0} {1}; a new row was added under the same sample archive'],
      ['已寄出 {0} {1}，样品仓库已出库并扣减余额', 'Dispatched {0} {1}; sample warehouse stock deducted'],
      ['已寄出 {0}，样品仓库已出库并扣减余额', 'Dispatched {0}; sample warehouse stock deducted'],
      ['请选择寄样记录', 'Select a dispatch record'],
      ['已登记签收', 'Receipt recorded'],
      ['请填写最多两位小数的金额和三位币种代码', 'Enter an amount with at most 2 decimals and a 3-letter currency code'],
      ['已补登寄样费', 'Sample shipping fee recorded'],
      ['操作失败，原内容已保留', 'Action failed; your input has been kept'],
    ];
    for (const [key, expected] of w115SampleKeys) {
      expect(sampleCustodyEnglish[key], key).toBe(expected);
      expect(HAS_ZH.test(expected), `CJK in EN value for ${key}: ${expected}`).toBe(false);
      expect(HAS_FULLWIDTH.test(expected), `Fullwidth punctuation in EN value for ${key}: ${expected}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(english, key), `conflicts with en-US.json: ${key}`).toBe(false);
    }
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('新单价（每pcs）')).toBe('New unit price (per pcs)');
      expect(uiText('新单价')).toBe('New unit price');
      expect(uiText('据单寄出 SR-1')).toBe('Dispatch SR-1');
      expect(uiText('登记寄出')).toBe('Record dispatch');
      expect(uiText('本次寄完')).toBe('Mark request complete');
      expect(uiText('开具样品费 · 12 USD')).toBe('Issue sample fee · 12 USD');
      expect(uiText('待寄出')).toBe('Pending dispatch');
      expect(uiText('挂卡')).toBe('Hang tag');
      expect(uiText('色卡')).toBe('Color card');
      expect(uiText('大货样')).toBe('Bulk sample');
      expect(uiText('客户签收')).toBe('Customer receipt');
      expect(ui`可用 ${5}`).toBe('Available 5');
      const base = ui`${'Approved'}：累计可出 ${'1,240'}${' pcs'}（溢装上限 ${'1,200'}${' pcs'}，超出 ${'40'}${' pcs'}），${'replacement'}`;
      expect(base).toBe('Approved: cumulative shippable 1,240 pcs (over-ship limit 1,200 pcs, excess 40 pcs), replacement');
      expect(ui`${base}；审批意见：${'ok'}`).toBe('Approved: cumulative shippable 1,240 pcs (over-ship limit 1,200 pcs, excess 40 pcs), replacement; Approval note: ok');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('W116 global EN traps and customs search placeholder', () => {
  it('restores 已关闭 to Closed globally, maps 自动收件已关闭 to Off, and covers compact customs search placeholder', async () => {
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('已关闭')).toBe('Closed');
      expect(uiText('自动收件已关闭')).toBe('Off');
      expect(uiText('搜索报关单号、出运号、客户或 HS 编码')).toBe('Search customs no., shipment, customer, or HS code');
      expect(uiText('原文依据')).toBe('Original evidence');
      expect(uiText('本人确认')).toBe('Confirmed by owner');
      expect(uiText('本人拒绝')).toBe('Rejected by owner');
      expect(uiText('操作记录读取失败')).toBe('Could not load operation history');
      expect(uiText('更多记录')).toBe('More records');
      expect(uiText('暂无操作记录')).toBe('No activity');
      expect(uiText('生产进度')).toBe('Production');
      expect(uiText('待核对')).toBe('Pending review');
      // W122 R2 anti-hijack guards: no generic 需要{0}权限, {0} {1} 已完工, or 待{0}（{1}） regexes
      // (Note: pre-existing "{0}权限" pattern in en-US-reviewed.ts is locked and out of W122 scope.)
      expect(uiText('需要付款登记权限')).not.toContain('permission required');
      expect(uiText('需要付款登记权限')).not.toBe('付款登记 permission required');
      expect(uiText('需要面料QC权限')).toBe('Fabric QC permission required');
      expect(uiText('需要成衣QC权限')).toBe('Garment QC permission required');
      expect(uiText('采购已批 · 已完工')).toBe('PO approved · Completed');
      expect(uiText('采购已批 · 已进生产')).toBe('PO approved · In production');
      expect(uiText('待确认（补充说明）')).toBe('待确认（补充说明）');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('keeps auditEnglish, connectionEnglish, and mailReceivingEnglish key sets pairwise disjoint', () => {
    const sets: Array<[string, Record<string, string>]> = [
      ['auditEnglish', auditEnglish],
      ['connectionEnglish', connectionEnglish],
      ['mailReceivingEnglish', mailReceivingEnglish],
    ];
    const overlaps: string[] = [];
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        for (const key of Object.keys(sets[i][1])) {
          if (Object.prototype.hasOwnProperty.call(sets[j][1], key)) {
            overlaps.push(`${sets[i][0]}/${sets[j][0]}: ${key}`);
          }
        }
      }
    }
    expect(overlaps).toEqual([]);
  });
});

describe('W122 LocalePack closure', () => {
  it('adds all 51 Wave 122 EN entries to en-US-ops-w118.ts with zero conflicts, dead keys, CJK, or regex hijacks', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const expectedEntries: Array<[string, string]> = [
      ['原邮件', 'Original message'],
      ['仅显示前 60 / {0}', 'Showing first 60 / {0}'],
      ['商品归类已更新，请重新打开后核对', 'HS classification changed. Reopen and review it.'],
      ['出运附件已更新，请重新打开后核对', 'Shipment attachments changed. Reopen and review them.'],
      ['发货附件已更新，请重新打开后核对', 'Dispatch attachments changed. Reopen and review them.'],
      ['按箱号段录入', 'Add by carton range'],
      ['任务暂无法恢复，请重试', 'Task cannot be resumed right now. Please try again.'],
      ['已批准待发送', 'Approved, pending send'],
      ['面料厂', 'Fabric mill'],
      ['成衣厂', 'Garment factory'],
      ['展会 · {0}', 'Trade show · {0}'],
      ['展会 · {0}（至 {1}）', 'Trade show · {0} (until {1})'],
      ['部分重复日程超出单次展开上限', 'Some recurring events exceeded the expansion limit'],
      ['工作', 'Work'],
      ['新单金额', 'New order value'],
      ['出运票数', 'Shipments'],
      ['出运数量', 'Shipped quantity'],
      ['新开发案', 'New developments'],
      ['赢单', 'Won'],
      ['流失', 'Lost'],
      ['收到督办', 'Nudges received'],
      ['完成督办', 'Nudges completed'],
      ['逾期督办', 'Overdue nudges'],
      ['当前过交期订单', 'Current past-due orders'],
      ['纱线 / 原料', 'Yarn / raw material'],
      ['织造', 'Weaving'],
      ['CMT 加工', 'CMT processing'],
      ['包装', 'Packaging'],
      ['银行费用', 'Bank charges'],
      ['供应商成品报价', 'Supplier finished-goods quote'],
      ['专业逐项拆解', 'Detailed cost breakdown'],
      ['建议报价', 'Suggested quote price'],
      ['已人工选择写入', 'Manually selected to apply'],
      ['仅保存依据，不改拟报价', 'Basis saved only; proposed price unchanged'],
      ['逐项拆解，不加成品基价', 'Itemized breakdown; no finished-goods base price'],
      ['目标销售毛利率', 'Target gross margin'],
      ['拆解路径，无成品报价基数', 'Breakdown mode; no supplier base quote'],
      ['凭据附件', 'Supporting attachments'],
      ['没有选取附件，依据为人工登记', 'No attachment selected; manual basis recorded'],
      ['无有效售价', 'No valid selling price'],
      ['逐项专业拆解，无成品基价', 'Itemized breakdown; no base quote'],
      ['没有额外成本项', 'No additional cost items'],
      ['供应商报价', 'Supplier quote'],
      ['待补齐核算输入', 'Complete costing inputs first'],
      ['报价条目或商业条件已变化，请重新载入后核算', 'Quotation line or commercial terms changed. Reload before costing.'],
      ['原请求仍待核对，请稍后重试', 'Original request is still pending verification. Try again later.'],
      ['请补齐本步来源', 'Complete the source details for this step'],
      ['请核对历史依据', 'Review the historical cost basis'],
      ['（汇率 {0}，单位系数 {1}；{2}）', ' (FX {0}, unit factor {1}; {2})'],
      ['本行整笔：{0} {1} × {2} {3} = {4} {5}；按本行 {6} {7} 分摊；单位计入 {8} {9}/{10}；{11}', 'Line total: {0} {1} × {2} {3} = {4} {5}; allocated over {6} {7}; unit cost {8} {9}/{10}; {11}'],
      ['每{0}：{1} {2} × {3} {4}；损耗 {5}%；单位计入 {6} {7}/{8}；{9}', 'Per {0}: {1} {2} × {3} {4}; loss {5}%; unit cost {6} {7}/{8}; {9}'],
      ['按码单录入', 'Add by roll list'],
      ['界面主题', 'Theme'],
      ['撤销操作', 'Undo'],
      ['已发布', 'Published'],
    ];

    for (const [k, v] of expectedEntries) {
      expect(opsW118English[k], k).toBe(v);
      expect(reviewedEnglish[k], `reviewedEnglish missing/mismatch for ${k}`).toBe(v);
      expect(k.trim(), `leading/trailing space in key: ${JSON.stringify(k)}`).toBe(k);
      expect(HAS_ZH.test(v), `CJK in EN value for ${k}: ${v}`).toBe(false);
      expect(HAS_FULLWIDTH.test(v), `Fullwidth punctuation in EN value for ${k}: ${v}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(english, k), `conflicts with en-US.json: ${k}`).toBe(false);
    }

    // Also verify AST integrity of en-US-ops-w118.ts
    expect(Object.keys(opsW118English).length).toBe(261);
    for (const k of Object.keys(opsW118English)) {
      expect(k.trim(), `dead key whitespace: ${JSON.stringify(k)}`).toBe(k);
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('原邮件')).toBe('Original message');
      expect(uiText('按码单录入')).toBe('Add by roll list');
      expect(uiText('仅显示前 60 / 85')).toBe('Showing first 60 / 85');
      expect(uiText('展会 · PV Paris（至 2027-02-11）')).toBe('Trade show · PV Paris (until 2027-02-11)');
      expect(uiText('展会 · PV Paris')).toBe('Trade show · PV Paris');
      expect(ui`展会 · ${'PV Paris'}（至 ${'2027-02-11'}）`).toBe('Trade show · PV Paris (until 2027-02-11)');
      expect(ui`展会 · ${'PV Paris'}`).toBe('Trade show · PV Paris');
      expect(ui`（汇率 ${'7.2'}，单位系数 ${'1'}；${'BOC'}）`).toBe(' (FX 7.2, unit factor 1; BOC)');
      expect(ui`本行整笔：${'1'} ${'lot'} × ${'100'} ${'USD'} = ${'100'} ${'USD'}；按本行 ${'10'} ${'pcs'} 分摊；单位计入 ${'10'} ${'USD'}/${'pcs'}；${'freight'}`)
        .toBe('Line total: 1 lot × 100 USD = 100 USD; allocated over 10 pcs; unit cost 10 USD/pcs; freight');
      expect(ui`每${'pcs'}：${'2'} ${'m'} × ${'3'} ${'USD'}；损耗 ${'5'}%；单位计入 ${'6.3'} ${'USD'}/${'pcs'}；${'mill'}`)
        .toBe('Per pcs: 2 m × 3 USD; loss 5%; unit cost 6.3 USD/pcs; mill');
      // Anti-hijack spot checks: unrelated strings must NOT be matched by new patterns
      expect(uiText('原邮件附件已下载')).toBe('原邮件附件已下载');
      expect(uiText('展示会 · Demo')).toBe('展示会 · Demo');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('W123 LocalePoisonAndUnits regression', () => {
  it('restores poisoned keys, aligns Receipts, drops dead keys, and maps uiUnit(票) without breaking KPI suffix', async () => {
    expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, ' · 品名')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, ' · 款号')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(english, ' · {0} 笔流水未归属账户')).toBe(false);
    expect(english['收款']).toBe('Receipts');
    try {
      setInterfaceLanguage('zh-CN');
      expect(uiUnit('票')).toBe('票');
      expect(uiUnit(' 票 ')).toBe('票');

      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiText('主题')).toBe('Subject');
      expect(uiText('界面主题')).toBe('Theme');
      expect(uiText('撤销')).toBe('Revoke');
      expect(uiText('撤销操作')).toBe('Undo');
      expect(uiText('方式')).toBe('Method');
      expect(uiText('操作')).toBe('Action');
      expect(uiText('发布')).toBe('Publish');
      expect(uiText('已发布')).toBe('Published');
      expect(uiText('收款')).toBe('Receipts');
      expect(uiUnit('票')).toBe('shipments');
      expect(uiUnit(' 票 ')).toBe('shipments');
      // KPI counter suffix in reviewedEnglish remains empty
      expect(uiText('票')).toBe('');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('W124 LocaleAndUnits closure', () => {
  it('aligns 10 en-US.json finance terms and adds 14 W123/Pricing EN entries to en-US-ops-w118.ts cleanly', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const HAS_FULLWIDTH = /[\u3000-\u303f\uff00-\uffef“”‘’]/;
    const financeExpectations: Array<[string, string]> = [
      ['收款核销', 'Receipt reconciliation'],
      ['收款与核销', 'Receipts & reconciliation'],
      ['逾期收款', 'Overdue receipts'],
      ['出口与收款', 'Export & receipts'],
      ['收款金额无法核对', 'Receipt amount cannot be verified'],
      ['待收款', 'Awaiting receipt'],
      ['已核销', 'Reconciled'],
      ['部分核销', 'Partially reconciled'],
      ['去收款核销', 'Reconcile receipts'],
      ['查看收款核销', 'View receipt reconciliation'],
    ];
    for (const [k, v] of financeExpectations) {
      expect(english[k], `en-US.json mismatch for ${k}`).toBe(v);
      expect(reviewedEnglish[k] ?? english[k], `effective EN mismatch for ${k}`).toBe(v);
    }

    const w124Entries: Array<[string, string]> = [
      ['预计金额须为最多两位小数的非负数', 'Expected amount must be a non-negative number with up to two decimal places'],
      ['{0} 个进行中商机金额格式无效，未计入合计', '{0} open opportunity amount(s) have an invalid format and are excluded from the total'],
      ['请先在编辑中关联实际订单', 'Link an actual order in Edit first'],
      ['。不能新建采购单或引用建档；', '. New purchase orders and reference records cannot be created; '],
      ['在手业务 {0} 单继续执行。', '{0} ongoing order(s) continue as scheduled.'],
      ['当前没有在手业务。', 'No ongoing business.'],
      ['。生效前仍可正常下单。', '. Orders can still be placed before this takes effect.'],
      ['请向供应商索取新证书并更新有效期；客户要求该认证的订单下单前须核对。', 'Request a renewed certificate from the supplier and update its expiry date; verify before placing orders that require it.'],
      ['暂无完成单', 'No completed orders'],
      ['暂无到货', 'No receipts yet'],
      ['{0}/{1} 批', '{0}/{1} batches'],
      ['面料业务或成衣业务', 'Fabric business or garment business'],
      ['资料已刷新，请关闭后重新打开。', 'Details have been refreshed. Close and reopen to continue.'],
      ['发布时间', 'Published'],
    ];
    for (const [k, v] of w124Entries) {
      expect(opsW118English[k], k).toBe(v);
      expect(reviewedEnglish[k], `reviewedEnglish mismatch for ${k}`).toBe(v);
      expect(k.trim(), `dead whitespace key: ${JSON.stringify(k)}`).toBe(k);
      expect(HAS_ZH.test(v), `CJK in EN value for ${k}: ${v}`).toBe(false);
      expect(HAS_FULLWIDTH.test(v), `Fullwidth punctuation in EN value for ${k}: ${v}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(english, k), `conflicts with en-US.json: ${k}`).toBe(false);
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      for (const [k, v] of financeExpectations) expect(uiText(k), k).toBe(v);
      expect(uiText('预计金额须为最多两位小数的非负数')).toBe('Expected amount must be a non-negative number with up to two decimal places');
      expect(ui`${2} 个进行中商机金额格式无效，未计入合计`).toBe('2 open opportunity amount(s) have an invalid format and are excluded from the total');
      expect(ui`在手业务 ${3} 单继续执行。`).toBe('3 ongoing order(s) continue as scheduled.');
      expect(ui`${1}/${4} 批`).toBe('1/4 batches');
      expect(uiText('发布时间')).toBe('Published');
      // Anti-hijack checks for short batch pattern
      expect(uiText('批量导入')).toBe('Batch import');
      expect(uiText('S0-A2 第 5 批')).toBe('S0-A2 第 5 批');
      expect(uiText('100/200 批订单')).toBe('100/200 批订单');
      // Preserved en-US.json entry and KPI suffix behavior
      expect(english['票']).toBe('Ticket');
      expect(uiText('票')).toBe('');
      expect(uiUnit('票')).toBe('shipments');
      expect(uiUnit('个')).toBe('pcs');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('W124 unit dropdown localization', () => {
  it('maps charge units in uiUnit without polluting uiText and localizes UNITS/CUSTOMS_UNITS/CHARGE_UNITS cleanly', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const allGroups = [
      { name: 'UNITS', list: UNITS },
      { name: 'CUSTOMS_UNITS', list: CUSTOMS_UNITS },
      { name: 'CHARGE_UNITS', list: CHARGE_UNITS },
    ];
    try {
      setInterfaceLanguage('zh-CN');
      expect(uiUnit('批')).toBe('批');
      expect(uiUnit('次')).toBe('次');
      expect(uiUnit('柜')).toBe('柜');
      for (const { name, list } of allGroups) {
        const opts = localizedUnitOptions(list);
        expect(opts.map(o => o.value), `${name} zh values`).toEqual(list.map(o => o.value));
        expect(opts.map(o => o.label), `${name} zh labels`).toEqual(list.map(o => o.label));
      }

      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(uiUnit('批')).toBe('batches');
      expect(uiUnit(' 批 ')).toBe('batches');
      expect(uiUnit('次')).toBe('times');
      expect(uiUnit('柜')).toBe('containers');
      expect(uiUnit('个')).toBe('pcs');
      expect(uiUnit('票')).toBe('shipments');
      // uiText must remain untouched (no global single-char key injection)
      expect(uiText('批')).toBe('批');
      expect(uiText('次')).toBe('次');
      expect(uiText('柜')).toBe('柜');
      expect(uiText('个')).toBe('');
      expect(uiText('票')).toBe('');

      for (const { name, list } of allGroups) {
        const opts = localizedUnitOptions(list);
        expect(opts.map(o => o.value), `${name} en values preserved`).toEqual(list.map(o => o.value));
        for (const opt of opts) {
          expect(opt.label.trim().length, `${name}:${opt.value} non-empty`).toBeGreaterThan(0);
          expect(HAS_ZH.test(opt.label), `${name}:${opt.value} -> ${opt.label} has no CJK`).toBe(false);
          // No secondary rewrite when Select calls uiText(option.label)
          expect(uiText(opt.label), `${name}:${opt.value} no double-uiText rewrite`).toBe(opt.label);
        }
      }
      expect(localizedUnitOptions(UNITS).find(o => o.value === '个')?.label).toBe('pcs');
      expect(localizedUnitOptions(CUSTOMS_UNITS).find(o => o.value === '个')?.label).toBe('pcs');
      expect(localizedUnitOptions(CHARGE_UNITS).find(o => o.value === '批')?.label).toBe('batches');
      expect(localizedUnitOptions(CHARGE_UNITS).find(o => o.value === '次')?.label).toBe('times');
      expect(localizedUnitOptions(CHARGE_UNITS).find(o => o.value === '柜')?.label).toBe('containers');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('W126 regex safety guards & B2 reconciliation/collection terminology', () => {
  it('blocks all template-only poison regexes from uiText fallback matching while preserving explicit ui`` templates', async () => {
    const { catalogue, patterns } = getEnglishBundle();
    const toRegexSource = (key: string) =>
      '^' +
      key
        .split(/(\{\d+\})/)
        .map(part => (/^\{\d+\}$/.test(part) ? '([\\s\\S]*?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$';
    const compiledSources = new Set(patterns.map(p => p.expression.source));

    const blockedKeys = [
      '请填写{0}',
      '{0}无效',
      '{0}金额',
      '{0}：{1}',
      '{0}权限',
      '已转 {0}',
      '{0} 张',
      '{0} 份',
      '确认{0}',
      '{0} 家',
      '{0} 条',
      '{0} 天',
      '{0} 个',
      '{0} 笔',
      '{0} 项',
      '{0} 人',
      '{0}受阻',
      '每{0}',
      '条目{0}{1}',
      '成本{0}{1}',
      '{0} 单',
      '{0} 年',
      '{0} 秒',
      '{0} 章',
      '{0} 倍',
      '致 {0}',
    ];
    for (const key of blockedKeys) {
      expect(TEMPLATE_ONLY_PATTERN_KEYS.has(key), `missing guard for ${key}`).toBe(true);
      expect(compiledSources.has(toRegexSource(key)), `leaked into patterns: ${key}`).toBe(false);
    }

    // Deleted dead/broken/shadowed keys stay absent
    expect(Object.prototype.hasOwnProperty.call(catalogue, '{0} 起{1}')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(catalogue, '请填写 {0}')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(english, '{0} 笔')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(english, '{0} 起{1}')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(dialogsW111English, '请填写 {0}')).toBe(false);

    // No future pattern without a CJK anchor (explicit allowlist for safe fullwidth-paren templates)
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const safeNoCjkAllowlist = new Set([
      toRegexSource('MOQ（{0}）'),
      toRegexSource('{0}%（HS {1}）'),
    ]);
    const unauthorizedNoCjk = patterns
      .filter(p => !HAS_ZH.test(p.anchor ?? '') && !HAS_ZH.test(p.expression.source))
      .map(p => p.expression.source)
      .filter(src => !safeNoCjkAllowlist.has(src));
    expect(unauthorizedNoCjk).toEqual([]);

    // No future pattern with <=1 CJK anchor char or adjacent wildcards {0}{1}
    const ADJACENT_WILDCARD = '([\\s\\S]*?)([\\s\\S]*?)';
    const grandfatheredShortOrAdjacent = new Set([
      '^([\\s\\S]*?) · ([\\s\\S]*?) · ([\\s\\S]*?) ([\\s\\S]*?)。原合同按“未执行即取消”办理([\\s\\S]*?)([\\s\\S]*?)；同时按新供应商报价生成采购草稿，须重新提交审批、线下发出并取得供应商确认。请先取得原供应商同意取消的书面确认。$',
      '^([\\s\\S]*?) · 未收 ([\\s\\S]*?)([\\s\\S]*?)。记录已发生的沟通；客户承诺付款时填写承诺日与金额，到期未兑现会在台账标出。$',
      '^([\\s\\S]*?)：累计可出 ([\\s\\S]*?)([\\s\\S]*?)（溢装上限 ([\\s\\S]*?)([\\s\\S]*?)，超出 ([\\s\\S]*?)([\\s\\S]*?)），([\\s\\S]*?)$',
      '^计划 ([\\s\\S]*?) · 已付 ([\\s\\S]*?)([\\s\\S]*?) · 已抵扣 ([\\s\\S]*?)([\\s\\S]*?)([\\s\\S]*?) ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) · ([\\s\\S]*?)([\\s\\S]*?) · 本票计税 ([\\s\\S]*?) → 退 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) · 同意 ([\\s\\S]*?) · 还可扣 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) · ([\\s\\S]*?) · 批准([\\s\\S]*?)([\\s\\S]*?) \\/ 已收([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) · ([\\s\\S]*?) · ([\\s\\S]*?) · 余 ([\\s\\S]*?)$',
      '^商业来源 · ([\\s\\S]*?)（最多([\\s\\S]*?)([\\s\\S]*?)）$',
      '^([\\s\\S]*?)% · 已 QC ([\\s\\S]*?)%$',
      '^([\\s\\S]*?) · 批准 ([\\s\\S]*?)([\\s\\S]*?)，已收 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) · 可退回 ([\\s\\S]*?)([\\s\\S]*?) · ([\\s\\S]*?)$',
      '^业务员选择转抵到 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) · 未还 ([\\s\\S]*?)([\\s\\S]*?) · ([\\s\\S]*?)$',
      '^检测到区间写法（([\\s\\S]*?)([\\s\\S]*?)）$',
      '^([\\s\\S]*?) g\\/m · ([\\s\\S]*?) 支$',
      '^内部订单实际成本 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^列表页使用「([\\s\\S]*?)」([\\s\\S]*?)([\\s\\S]*?)。$',
      '^已确认 ([\\s\\S]*?) \\/ ([\\s\\S]*?) ([\\s\\S]*?)([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) CNY\\/米（([\\s\\S]*?)）$',
      '^([\\s\\S]*?) · 未开票 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?)（([\\s\\S]*?) · ([\\s\\S]*?) 支）$',
      '^([\\s\\S]*?)([\\s\\S]*?) · ([\\s\\S]*?) 数量$',
      '^([\\s\\S]*?) CNY\\/米$',
      '^([\\s\\S]*?) · 剩余 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^合并多条新建([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?)% · ([\\s\\S]*?) 起$',
      '^([\\s\\S]*?)%（HS ([\\s\\S]*?)）$',
      '^([\\s\\S]*?) · 未收 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^名下 ([\\s\\S]*?) 项：([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) ([\\s\\S]*?)（([\\s\\S]*?) 笔）$',
      '^已拒收 ([\\s\\S]*?) ([\\s\\S]*?)([\\s\\S]*?)([\\s\\S]*?)([\\s\\S]*?)$',
      '^下次跟进 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?) 箱 · ([\\s\\S]*?)$',
      '^([\\s\\S]*?) · ([\\s\\S]*?) 起$',
      '^产品档案 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^MOQ（([\\s\\S]*?)）$',
      '^([\\s\\S]*?) · ([\\s\\S]*?) 笔$',
      '^([\\s\\S]*?) 票 · ([\\s\\S]*?)$',
      '^([\\s\\S]*?) 公差 ±([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?)（([\\s\\S]*?) 项([\\s\\S]*?)）$',
      '^接入人 ([\\s\\S]*?)([\\s\\S]*?)([\\s\\S]*?)$',
      '^· ([\\s\\S]*?) 次$',
      '^条目([\\s\\S]*?)([\\s\\S]*?)数量$',
      '^条目([\\s\\S]*?)([\\s\\S]*?)单位$',
      '^· 差 ([\\s\\S]*?)$',
      '^公差 ±([\\s\\S]*?)([\\s\\S]*?)$',
      '^（([\\s\\S]*?) 项）$',
      '^目标 ([\\s\\S]*?)([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?)([\\s\\S]*?) 数量$',
      '^([\\s\\S]*?) 至 ([\\s\\S]*?)$',
      '^实交 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^到账 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^还没有([\\s\\S]*?)([\\s\\S]*?)$',
      '^订单 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^计划 ([\\s\\S]*?)([\\s\\S]*?)$',
      '^([\\s\\S]*?)\\/([\\s\\S]*?) 批$',
    ]);
    const unauthorizedShortOrAdjacent = patterns
      .map(p => p.expression.source)
      .filter(src => {
        const zhCount = (src.replace(/\(\[\\s\\S\]\*\?\)/g, '').match(/[\u4e00-\u9fff]/g) || []).length;
        return (zhCount <= 1 || src.includes(ADJACENT_WILDCARD)) && !grandfatheredShortOrAdjacent.has(src);
      });
    expect(unauthorizedShortOrAdjacent).toEqual([]);

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      // Previously hijacked real-world strings must NOT be rewritten into mixed/wrong English
      const mustNotHijack = [
        '金额无效',
        '单笔核销金额字段',
        '确认某项',
        '- 起订量：',
        '已转 CRM，请从客户主线跟进',
        '合同第 7 条',
        '客户：Acme',
        '审批权限',
        '发货受阻',
        '每季度复盘',
        '条目A1',
        '成本A1',
        '第 2 单',
        '2026 年',
        '5 秒',
        '第 3 章',
        '2 倍',
        '致 客户',
      ];
      for (const s of mustNotHijack) {
        expect(uiText(s), `unexpected hijack for ${s}`).toBe(s);
      }
      expect(uiText('来源单位 / 单号')).toBe('Source / Ref no.');
      expect(uiText('每日汇总')).toBe('Daily digest');

      // Explicit tagged-template ui`` callers remain fully functional
      expect(ui`请填写${'Amount'}`).toBe('Please fill in Amount');
      expect(ui`${'Amount'}无效`).toBe('Amount is invalid');
      expect(ui`${'Prepayment'}金额`).toBe('Prepayment amount');
      expect(ui`${'A'}：${'B'}`).toBe('A: B');
      expect(ui`${'Order'}权限`).toBe('Order permissions');
      expect(ui`已转 ${2}`).toBe('2 converted');
      expect(ui`${3} 张`).toBe('3 invoices');
      expect(ui`${2} 份`).toBe('2 reports');
      expect(ui`确认${'Step'}`).toBe('Confirm Step');
      expect(ui`${2} 家`).toBe('2 factories');
      expect(ui`${4} 条`).toBe('4 Records');
      expect(ui`${14} 天`).toBe('14 days');
      expect(ui`${7} 个`).toBe('7');
      expect(ui`${3} 笔`).toBe('3 records');
      expect(ui`${5} 项`).toBe('5 items');
      expect(ui`${6} 人`).toBe('6 People');
      expect(ui`${'PO-1'}受阻`).toBe('PO-1 Blocked');
      expect(ui`每${'Mon'}`).toBe('Every Mon');
      expect(ui`${2} 单`).toBe('2 order(s)');
      expect(ui`${2026} 年`).toBe('2026 Year');
      expect(ui`${5} 秒`).toBe('5s');
      expect(ui`${3} 章`).toBe('3 chapters');
      expect(ui`${2} 倍`).toBe('2x');
      expect(ui`致 ${'Acme'}`).toBe('To Acme');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('removes receipt-reconciliation write-off/unwrite-off and Payment collection mistranslations while preserving bad-debt write-offs', () => {
    const allowedWrittenOffKeys = new Set(['已销账']);
    for (const [key, value] of Object.entries(english)) {
      if (allowedWrittenOffKeys.has(key)) continue;
      expect(/(?:write|written)[- ]?off/i.test(value), `en-US.json still has write-off for ${key}: ${value}`).toBe(false);
    }
    expect(auditEnglish['付款、核销、审批、作废等资金或不可逆操作，确认前须重新验证本人密码']).toBe(
      'Payments, reconciliations, approvals, voids and other irreversible actions require your password before confirming',
    );
    expect(english['{0} 条本月核销记录']).toBe('{0} reconciliation records this month');
    expect(english['提前到账可先登记资金归属。归属不生成核销、不减少流水余额；正式发票开立后再核销。登记金额是归属总额，当前未核销余额以上方流水为准。']).toContain(
      'unapplied balance',
    );
    expect(english['应收待核销']).toBe('Receivables to reconcile');
    expect(english['金额核对完成后显示收款比例。']).toBe('Collection ratio will be shown after amount verification is completed.');
    expect(english['已确认到账']).toBe('Confirmed receipts');
    expect(english['到账核销记录']).toBe('Receipt reconciliation records');
    expect(english['来源到账未找到']).toBe('Source receipt not found');
    expect(english['查看到账流水']).toBe('View receipt transaction');
    expect(english['尚无到账核销']).toBe('No receipt reconciliation yet');
    expect(english['回款']).toBe('Collections');
    // Legitimate bad-debt write-offs in en-US-reviewed.ts remain intact
    expect(reviewedEnglish['坏账核销']).toBe('Bad-debt write-off');
    expect(reviewedEnglish['核销坏账']).toBe('Write off bad debt');
    expect(reviewedEnglish['核销调整']).toBe('Write-off adjustments');
  });

  it('W152: covers all 24 missing en-US.json entries with zero Chinese remnants and zero sub-dictionary conflicts', () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const keys = [
      '此凭据仅显示一次，关闭后将无法再次查看。',
      '继续查看',
      '确认关闭',
      '关闭连接凭据？',
      '关闭长期凭据？',
      '关闭任务连接？',
      '还没有报价',
      '未能放弃变更草稿',
      '请稍后重新读取',
      '加工履行记录',
      '当前没有未取消的出运计划',
      'Agent连接读取失败',
      '任务详情读取失败',
      '任务记录读取失败',
      '通知操作未完成',
      'Agent 通知读取失败',
      '辅料操作未完成',
      '平台设置未完成',
      '小组范围读取失败',
      '审计日志导出未完成',
      '整理未完成',
      '上传原始凭据',
      '如：月结30天 / 30%定金',
      '尚未设置最低毛利率',
    ];
    try {
      setInterfaceLanguage('en-US');
      for (const key of keys) {
        expect(Object.prototype.hasOwnProperty.call(english, key), `missing in en-US.json: ${key}`).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `conflicts with en-US-reviewed.ts: ${key}`).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(opsW118English, key), `conflicts with en-US-ops-w118.ts: ${key}`).toBe(false);
        const translated = uiText(key);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(translated.trim().length, `empty translation for ${key}`).toBeGreaterThan(0);
      }
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W162: guards {0}格式不正确 as template-only so uiText never hijacks 邮箱格式不正确', async () => {
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      expect(TEMPLATE_ONLY_PATTERN_KEYS.has('{0}格式不正确')).toBe(true);
      expect(uiText('邮箱格式不正确')).toBe('邮箱格式不正确');
      expect(uiText('邮箱格式不正确')).not.toBe('邮箱 format is invalid');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W163: guards broad template patterns from hijacking unrelated copy and covers missing calendar/settings/team copy', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const { patterns } = getEnglishBundle();
    const toRegexSource = (key: string) =>
      '^' +
      key
        .split(/(\{\d+\})/)
        .map(part => (/^\{\d+\}$/.test(part) ? '([\\s\\S]*?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$';
    const compiledSources = new Set(patterns.map(p => p.expression.source));
    const guarded = [
      '{0}邮件',
      '{0}规格',
      '{0}的订单',
      '新建{0}',
      '客户 {0}',
      '适用{0}',
      '选择{0}',
      '{0}不能超过{1}字',
      '{0}成分',
      '订单 {0}{1}',
      '{0} 至 {1}',
      '{0}列表',
      '没有可关联的{0}',
      '{0}为空',
      '{0}倾向',
      '{0}经手人',
      '{0}同步失败',
      '寄出数量{0}',
      '入账本币金额{0}',
      '联系人 {0}',
      '放行 {0}',
      '{0} 张发票',
      '批量导入{0}',
      '还没有{0}',
      '还没有{0}{1}',
      '{0} · 待放行',
      '{0} 报价条目',
      '{0}供应商 {1}',
      '{0}{1} 数量',
      '发送{0}',
      '添加{0}',
      '返回{0}',
      '默认{0}',
      '{0}审批人',
      '订单 {0}',
      '来源订单 {0}',
      '{0} 数量',
      '{0} 项安排',
      '另有 {0} 条。',
      '{0} 督办',
      '本周 · 统计到 {0}',
      '由 {0} 于 {1}',
      '客户 · {0}',
      '供应商 · {0}',
      '报价 · {0}',
      '出运 · {0} · {1}',
    ];
    for (const key of guarded) {
      expect(TEMPLATE_ONLY_PATTERN_KEYS.has(key), `missing W163 guard: ${key}`).toBe(true);
      expect(compiledSources.has(toRegexSource(key)), `W163 pattern leaked: ${key}`).toBe(false);
    }

    // Verify new en-US.json keys have zero conflict with reviewedEnglish / opsW118English
    const addedStatic = [
      '请填写日程名称',
      '请选择有效时间',
      '共享日程不能改为个人日程',
      '仅创建人可改可见范围',
      '关联业务已不可用，请重新选择或取消关联',
      '日程已更新，请重新打开后核对',
      '日程资料不可用，请重新读取后核对',
      '日程已更新',
      '日程已创建',
      '日程保存失败，请重试',
      '日程已删除',
      '日程删除失败',
      '操作失败',
      '公司显示名称须为1至120字',
      '设置保存失败',
      '公司设置已保存',
      '当前设置已同步',
      '已全部标为已读',
      '工作区已切换，请重新打开后核对',
      '设置分区',
      '还没有面料出运',
      '还没有成衣出运',
      '新建成衣订单',
      '面料经手人',
      '成衣经手人',
    ];
    const addedTemplates = [
      '{0} 项安排',
      '另有 {0} 条。',
      '{0} 督办',
      '本周 · 统计到 {0}',
      '由 {0} 于 {1}',
      '客户 · {0}',
      '供应商 · {0}',
      '出运 · {0} · {1}',
    ];
    for (const key of [...addedStatic, ...addedTemplates]) {
      expect(Object.prototype.hasOwnProperty.call(english, key), `missing in en-US.json: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `conflicts with reviewedEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(opsW118English, key), `conflicts with opsW118English: ${key}`).toBe(false);
      expect(HAS_ZH.test(english[key]), `CJK left in en-US value for ${key}`).toBe(false);
    }

    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();

      // Anti-hijack regression assertions: must NOT become mixed Chinese-English
      const mustNotHijack = [
        '客户确认邮件',
        '最终规格',
        '并入的订单',
        '新建内部草稿',
        '新建印章失败',
        '客户 PO 备注字段',
        '适用核算快照',
        '选择下方码段，或直接输入',
        '银行信息变更原因不能超过500字',
        '材质与成分',
        '订单 / 款号',
        '样品编号须为 1 至 200 个唯一有效编号',
        'T3 宽表列表',
        '没有可关联的供应商',
        '样品照片内容为空',
        '业务经手人',
        '同步失败',
        '寄出数量必须为有效正数',
        '入账本币金额请按银行水单填写。',
        '联系人 / 公司',
        '放行 / 拒收依据',
        '一次最多核销 50 张发票',
        '批量导入基础资料',
        '还没有已确认的结算；未交货的合同请走合同取消',
        '来料复验样本 · 待放行',
        '来源订单 / 报价条目',
        '供应商 / 他人推荐',
        '· 数量',
        '发送测试通知邮件',
        '添加公司成员',
        '返回内容过大',
        '默认特种纤维用毛率',
        '同一位审批人',
      ];
      for (const s of mustNotHijack) {
        expect(uiText(s), `unexpected hijack for ${s}`).toBe(s);
      }

      // Exact entries win over guarded templates; action verb 停用 fixed from Deactivated
      expect(uiText('新建任务')).toBe('New task');
      expect(uiText('订单 / 款式')).toBe('Order / style');
      expect(uiText('停用')).toBe('Disable');

      // Explicit tagged-template ui`` lookups still work
      expect(ui`${3} 项安排`).toBe('3 events');
      expect(ui`另有 ${5} 条。`).toBe('5 more.');
      expect(ui`${'Alice'} 督办`).toBe('Nudged by Alice');
      expect(ui`本周 · 统计到 ${'2026-12-20'}`).toBe('This week · as of 2026-12-20');
      expect(ui`由 ${'Alice'} 于 ${'2026-12-20'}`).toBe('By Alice on 2026-12-20');
      expect(ui`客户 · ${'Acme'}`).toBe('Customer · Acme');
      expect(ui`供应商 · ${'Mill A'}`).toBe('Supplier · Mill A');
      expect(ui`报价 · ${'QT-1'}`).toBe('Quote · QT-1');
      expect(ui`出运 · ${'SH-1'} · ${'Acme'}`).toBe('Shipment · SH-1 · Acme');
      expect(ui`${'收件箱'}邮件`).toBe('收件箱 emails');
      expect(ui`新建${'PO'}`).toBe('Create New PO');
      expect(ui`客户 ${'Acme'}`).toBe('Client Acme');
      expect(ui`${3} 张发票`).toBe('3 invoices');
      expect(ui`订单 ${'SO-1'}`).toBe('Order SO-1');
      expect(ui`${'2026-12-01'} 至 ${'2026-12-10'}`).toBe('2026-12-01 to 2026-12-10');
      expect(uiText('在用')).toBe('Active');
      expect(uiText('已启用')).toBe('Active');
      expect(uiText('已停用')).toBe('Disabled');
      expect(uiText('新建面料订单')).toBe('New fabric order');

      // Existing uiText('逾期 58 天') remains intact
      expect(uiText('逾期 58 天')).toBe('Overdue by 58 days');

      // New static keys resolve cleanly with zero Chinese remnants
      for (const key of addedStatic) {
        const translated = uiText(key);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(translated.trim().length, `empty translation: ${key}`).toBeGreaterThan(0);
      }
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W164: fixes 暂停 action verb, refines W164-E dictionary keys without locked-dict conflict or dead keys', async () => {
    const bundle = getEnglishBundle();
    const toRegexSource = (key: string) =>
      '^' +
      key
        .split(/(\{\d+\})/)
        .map(part => (/^\{\d+\}$/.test(part) ? '([\\s\\S]*?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$';
    const compiledSources = new Set(bundle.patterns.map(p => p.expression.source));
    // Dead keys removed after aligning with W164-FE-CorePagesUx (reuses 当前 & · 所在小组 {0})
    expect(Object.prototype.hasOwnProperty.call(english, '(当前)')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(english, ' · 所在小组 {0}')).toBe(false);
    expect(TEMPLATE_ONLY_PATTERN_KEYS.has(' · 所在小组 {0}')).toBe(false);
    // Keep existing OrderDetailPage / CorePagesUx pattern intact
    expect(compiledSources.has(toRegexSource('· 所在小组 {0}'))).toBe(true);

    const addedKeys = ['超出待处理', '已登记发送', '历史单据'];
    for (const key of addedKeys) {
      expect(Object.prototype.hasOwnProperty.call(english, key), `missing in en-US.json: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `conflicts with reviewedEnglish: ${key}`).toBe(false);
    }

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    try {
      expect(uiText('暂停')).toBe('Pause');
      expect(uiText('已暂停')).toBe('Paused');
      expect(uiText('已批准')).toBe('Approved');
      expect(uiText('已退回')).toBe('Returned');
      expect(uiText('退回')).toBe('Return');
      expect(uiText('已启用')).toBe('Active');
      expect(uiText('启用')).toBe('Activate');
      expect(uiText('当前')).toBe('Current');
      expect(uiText('添加手选业务')).toBe('Add hand-picked records');
      expect(uiText('添加排除')).toBe('Add exclusions');
      expect(uiText('超出待处理')).toBe('Over-delivered · pending');
      expect(uiText('财务已核对')).toBe('Finance verified');
      expect(uiText('采购结算待核对')).toBe('Procurement settlement pending check');
      expect(uiText('已登记发送')).toBe('Dispatch recorded');
      expect(uiText('历史单据')).toBe('Archived document');
      expect(ui`· 所在小组 ${'Team A'}`).toBe('· Team Team A');
      expect(uiText(' · 所在小组 Team A')).toBe(' · Team Team A');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W179: blocks Object.prototype key leaks in uiText/ui and translates W178 settlement validation', async () => {
    setInterfaceLanguage('en-US');
    try {
      await ensureEnglishCatalogue();
      for (const protoKey of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
        expect(uiText(protoKey)).toBe(protoKey);
      }
      expect(uiText('请至少给一个合同行选择已确认结算。')).toBe('Select a confirmed settlement for at least one contract line.');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });

  it('W6-C: completes Wave 6A dictionary gaps, guards broad regex templates, and keeps en-US.json duplicate/conflict-free', async () => {
    const HAS_ZH = /[\u4e00-\u9fff]/;
    const rawJson = fs.readFileSync(path.resolve(__dirname, '../../services/locales/en-US.json'), 'utf8');
    // Check raw JSON has zero duplicate top-level keys
    const keyMatches = [...rawJson.matchAll(/^\s*"((?:[^"\\]|\\.)+)"\s*:/gm)].map(m => JSON.parse(`"${m[1]}"`) as string);
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const k of keyMatches) {
      if (seen.has(k)) dupes.push(k);
      else seen.add(k);
    }
    expect(dupes).toEqual([]);

    const w6Static = [
      'AQL 抽样数值无效：批量须为大于等于 2 的整数，抽检数须为 0 到批量之间的整数，致命/严重/轻微缺陷须为非负整数',
      '外观缺陷数量须为非负整数',
      '正在读取自动规则',
      '当前账号没有查看该页面的权限',
      '已留在当前页继续编辑',
      '请先清空或发送当前输入后再重新提问',
      '还没有线索。',
      '每日汇总',
      'API 服务已添加',
      '让步接收已提交审批',
      '业务接续历史',
      '颜色核对记录',
      '原审批结果已核对',
      '未填证书编号',
    ];
    for (const key of w6Static) {
      expect(Object.prototype.hasOwnProperty.call(english, key), `missing in en-US.json: ${key}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(reviewedEnglish, key), `conflicts with reviewedEnglish: ${key}`).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(opsW118English, key), `conflicts with opsW118English: ${key}`).toBe(false);
      expect(HAS_ZH.test(english[key]), `CJK left in en-US value for ${key}`).toBe(false);
    }

    const guardedTemplates = ['{0}须为非负整数', 'MOQ（{0}）', '报价（每{0}）', '{0}%（HS {1}）'];
    const bundle = getEnglishBundle();
    const toRegexSource = (key: string) =>
      '^' +
      key
        .split(/(\{\d+\})/)
        .map(part => (/^\{\d+\}$/.test(part) ? '([\\s\\S]*?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$';
    const compiledSources = new Set(bundle.patterns.map(p => p.expression.source));
    for (const tpl of guardedTemplates) {
      expect(TEMPLATE_ONLY_PATTERN_KEYS.has(tpl), `expected template guard: ${tpl}`).toBe(true);
      expect(compiledSources.has(toRegexSource(tpl)), `must not compile as loose regex: ${tpl}`).toBe(false);
    }

    setInterfaceLanguage('en-US');
    try {
      await ensureEnglishCatalogue();

      // Anti-hijack: unguarded uiText calls do not trigger guarded regexes
      expect(uiText('MOQ（m）')).toBe('MOQ（m）');
      expect(uiText('报价（每m）')).toBe('报价（每m）');
      expect(uiText('13%（HS 5112）')).toBe('13%（HS 5112）');
      expect(uiText('样品数须为非负整数')).toBe('样品数须为非负整数');

      // Explicit exact & ui`` tagged templates work cleanly
      expect(uiText('外观缺陷数量须为非负整数')).toBe('Appearance defects count must be a non-negative integer');
      expect(ui`MOQ（${'m'}）`).toBe('MOQ (m)');
      expect(ui`报价（每${'m'}）`).toBe('Quote (per m)');
      expect(ui`${13}%（HS ${'5112'}）`).toBe('13% (HS 5112)');
      expect(ui`${'Defects'}须为非负整数`).toBe('Defects must be a non-negative integer');
      expect(ui`成本${1}${uiText('名称')}`).toBe('Cost 1 Name');
      expect(uiText('自动规则')).toBe('Automation rules');
      expect(uiText('重新发送')).toBe('Resend');
      expect(uiText('正在读取自动规则')).toBe('Loading automation rules');
      expect(uiText('当前账号没有查看该页面的权限')).toBe('Your account does not have permission to view this page');
      expect(uiText('已留在当前页继续编辑')).toBe('Stayed on this page to continue editing');
      expect(uiText('请先清空或发送当前输入后再重新提问')).toBe('Clear or send the current input before asking again');
      expect(ui`仅显示前 ${50} 行、${10} 列，完整内容请下载原件。`).toBe('Showing first 50 rows and 10 columns only. Download the original file for full content.');
      expect(ui`已填写 AQL 抽样或缺陷记录，请补全${'Lot size and Inspected qty'}`).toBe('AQL sampling or defect records entered; please complete Lot size and Inspected qty');
      expect(ui`确认退回将清除当前 ${3} 条草稿装箱`).toBe('Confirming return will clear the current 3 draft packing rows');
      expect(ui`条目已全部排完 · ${'SO-1'} · ${'ST-1'}`).toBe('All line quantities scheduled · SO-1 · ST-1');
      expect(ui`已定位条目 · ${'SO-1'} · ${'ST-1'}`).toBe('Located line · SO-1 · ST-1');
      expect(ui`关联计划：${'SP-1'}`).toBe('Linked plans: SP-1');
      expect(ui`尚差 ${12}`).toBe('Short by 12');

      for (const key of w6Static) {
        const translated = uiText(key);
        expect(HAS_ZH.test(translated), `${key} -> ${translated}`).toBe(false);
        expect(translated.trim().length, `empty translation: ${key}`).toBeGreaterThan(0);
      }
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
