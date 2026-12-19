/** Wave 111: missing en-US entries for high-frequency module dialogs and actions. */
export const dialogsW111English: Record<string, string> = {
  // OrderDetailPage
  '最近生成': 'Latest generated',
  // ApprovalsPage
  '审批轮次': 'Approval round',
  '签字': 'Signature',
  // ProcurementPage
  '请填写运费承担': 'Enter freight responsibility.',
  '登记发出': 'Record dispatch',
  '实际发出时间': 'Actual dispatch time',
  '发出方式与依据': 'Dispatch method and evidence',
  '登记确认': 'Record confirmation',
  '实际确认时间': 'Actual confirmation time',
  '供应商确认依据': 'Supplier confirmation evidence',
  '交期变更原因': 'Delivery date change reason',
  '发往仓库': 'Send to warehouse',
  '目标仓库': 'Target warehouse',
  '成品入我方仓库': 'Receive finished goods into warehouse',
  '结算已提交，等待财务复核': 'Settlement submitted; awaiting finance review.',
  // ShipmentsPage
  '合同收货与分批条款': 'Contract delivery and partial shipment terms',
  '允许分批': 'Partial shipments allowed',
  '条款核实日': 'Terms verification date',
  '运输安排说明': 'Shipping arrangement note',
  '货代（关系智库）': 'Freight forwarder (Directory)',
  '手填': 'Manual entry',
  '请先为来源订单核对合同收货条款': 'Verify contract delivery terms for the source order first.',
  '请填写本票实际收货方': 'Enter the actual consignee for this shipment.',
  '请填写起运港、目的港与贸易术语': 'Enter the port of loading, port of discharge, and Incoterm.',
  // QuotationsPage
  '作废报价草稿': 'Void quotation draft',
  '标记不再转': "Mark as won't convert",
  '标记后这些条目不能再转单。': 'Once marked, these items can no longer be converted to orders.',
  '请至少勾选一个客户接受的条目': 'Select at least one customer-accepted item.',
  '请填写本次订单交期': 'Enter the delivery date for this order.',
  '请选择业务负责人': 'Select a sales owner.',
  '订单草稿已创建': 'Order draft created.',
  // PricingPage
  '已写入报价单价': 'Applied to quotation unit price',
  '原料': 'Raw material',
  '市场': 'Market',
  '现货成交价': 'Spot transaction price',
  '计算与依据已保存；原有记录未改写': 'Calculation and basis saved; existing records were not overwritten.',
  // DevDetailPage
  '新一轮已建立，之前各轮记录保持不变': 'New round created; previous round records remain unchanged.',
  '共同要求已修改；各工厂任务需逐厂同步后才更新': 'Shared requirements updated; sync each factory task individually to apply.',
  '前道交接已登记': 'Prior-stage handover recorded.',
  '请填写本次修改要求': 'Enter the revision requirements.',
  '请写明本次调整了什么': 'Describe what was adjusted.',
  // FabricCandidates
  '不关联档案': 'No archive link',
  // Wave 113: SearchPage missing groups
  '关系档案': 'Relationship records',
  '索赔': 'Claims',
  // Wave 113: TeamScopesSection editor controls
  '不限客户': 'Any customer',
  '不限供应商/工厂': 'Any supplier / factory',
  '不限': 'Any',
  '手选业务': 'Hand-picked records',
  '排除': 'Exclusions',
  // Wave 113: InventoryPage / ProcurementPage / SourcingRequests unit templates
  '本次实收数量（{0}）': 'Received quantity this time ({0})',
  '实收数量（{0}）': 'Received quantity ({0})',
  '发往仓库数量（{0}）': 'Quantity sent to warehouse ({0})',
  '接收数量（{0}）': 'Accepted quantity ({0})',
  '拒收数量（{0}）': 'Rejected quantity ({0})',
  '退回数量（{0}）': 'Returned quantity ({0})',
  '单价（每{0}）': 'Unit price (per {0})',
  'MOQ（{0}）': 'MOQ ({0})',
  '需求数量（{0}）': 'Required quantity ({0})',
  // Wave 113: ModuleWorkbench validation templates
  '请填写{0}': 'Please fill in {0}',
  '请填写 {0}': 'Please fill in {0}',
  '{0}无效': '{0} is invalid',
  '请重新选择{0}': 'Please reselect {0}',
  // Wave 113: DevSampleForms fee dialog description with empty unit
  '{0} {1} · {2} → {3}；只补费用，不改寄出数量。': '{0} {1} · {2} → {3}; Only add fee, do not change shipment quantity.',
  // Wave 115: Procurement transfer unit price & OrderLineFulfillment over-ship label
  '新单价（每{0}）': 'New unit price (per {0})',
  '新单价': 'New unit price',
  '{0}：累计可出 {1}{2}（溢装上限 {3}{4}，超出 {5}{6}），{7}': '{0}: cumulative shippable {1}{2} (over-ship limit {3}{4}, excess {5}{6}), {7}',
  '{0}；审批意见：{1}': '{0}; Approval note: {1}',
};
