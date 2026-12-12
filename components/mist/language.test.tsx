// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSetting } from './LanguageSetting';
import { readDevice, writeDevice } from '../../dev-ui-preview/mist-atelier/app/runtime/devicePreferences';
import { ActionBar } from '../../dev-ui-preview/mist-atelier/app/pages/modules/pageKit';
import { interfaceLocale, localizedPageTitle, ui, uiText, useInterfaceLanguage } from '../../services/interfaceLanguage';
import english from '../../services/locales/en-US.json';
import { reviewedEnglish } from '../../services/locales/en-US-reviewed';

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
