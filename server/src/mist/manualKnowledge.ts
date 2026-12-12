/**
 * Bambook 软件操作与 UI 门禁知识检索（只读，供小竹悬浮伴侣与内置 Agent 共用）。
 *
 * 双源融合：
 * 1. 内置核心导航与高频 UI 门禁速查表（确保打包后的服务端不携带 wiki/ 原文时依然 100% 可用）；
 * 2. 若运行目录存在仓库 wiki/pages 与 wiki/sop，则自动增量加载并按章节切分，与用户手册保持单一真源同步。
 */
import fs from 'node:fs';
import path from 'node:path';

export type ManualGuideHit = {
  id: string;
  title: string;
  module: string;
  source: string;
  content: string;
};

type GuideEntry = ManualGuideHit & { views: string[]; keywords: string };

const VIEW_LABELS: Record<string, string> = {
  home: '我的工作',
  cockpit: '我的工作',
  orders: '订单管理',
  'orders/new': '新建订单',
  'orders/detail': '订单详情',
  development: '开发与寻样',
  'development/detail': '开发案详情',
  'fabric-sourcing': '面料寻样 寻样答复',
  products: '产品档案 数字档案',
  samples: '样品仓库',
  quotations: '报价管理',
  procurement: '采购管理',
  'production-board': '生产进度',
  'qc-workbench': 'QC 工作台',
  inventory: '库存与仓储',
  shipments: '货运管理',
  customs: '外贸与报关 出口退税',
  'document-center': '单据中心',
  'payment-vouchers': '财务管理 收款 应付 结汇 结账',
  invoices: '应收票据 发票',
  pricing: '定价与利润',
  bom: '成本与利润核算',
  reports: '报表中心 订单核算 资金月报',
  crm: '客户关系管理',
  suppliers: '供应商管理',
  emails: '智能邮箱 邮件 收发 自动收件',
  risks: '风险管理与合规 风险预警 受控放行',
  claims: '售后索赔 客诉 追偿 贷项通知单',
  marketing: '市场与营销 展会 活动 线索 画册',
  'business-tools': '业务工具 汇率 尺码 装箱计算',
  'company-settings': '公司管理 账号 岗位 审批资格 公章',
  hr: '人事管理 部门 小组',
  approvals: '审批与放行',
  notifications: '通知中心',
  calendar: '日程',
  search: '全局搜索',
  account: '个人账号',
  'platform-admin': '平台运营 平台设置 模型配置',
  assistant: '小竹',
  manual: '使用手册 岗位上手',
};

const BUILTIN_GUIDES: GuideEntry[] = [
  {
    id: 'builtin:new-hire-role-quickstart',
    title: '新员工零基础按岗位快速上手：每天打开系统先看什么、做什么',
    module: '新手入门 / 按岗位快速上手',
    source: '内置手册 · 新员工岗位上手',
    views: ['home', 'cockpit', 'orders', 'procurement', 'production-board', 'shipments', 'payment-vouchers', 'assistant'],
    keywords: '新员工 新手 新来的 新人 第一天 刚入职 刚接手 入门 上手 怎么用 岗位 业务员 面料业务员 成衣业务员 跟单 采购 QC 质检 后勤 单证 财务 主管 总经理 每天先做什么 我的工作 侧栏 从哪开始 从哪一步开始 哪一步开始 第一步 起步 询价 报价 快速上手 流光引导 AI引导 19大模块 侧栏展开 跨页引导',
    content:
      '1. 每天开工先看「我的工作」（首页待办 + 预警 + 快捷入口），遇到不知道怎么操作直接点右下角「小竹」悬浮伴侣入口（⌘J / Ctrl+J，可进行悬浮浮窗对话或开启覆盖全站 19 大核心模块的跨页连续原地 AI 彩色流光引导——跨模块时自动展开折叠的侧栏导航分组并高亮目标入口，切页或打开弹窗后自动续接下一步），或点击顶栏右上角「使用手册」打开离线手册。\n' +
      '2. 按岗位核心入口：① 业务员/跟单：「客户关系管理」建客户 →「开发与寻样 / 报价管理」算价报价 →「订单管理」录单（15–50 单可用右上角「批量导入」上传 Excel/CSV 模板一键建草稿）→ 盯采购、生产与出运计划；② 采购：「采购管理」下采购/加工合同并登记收货与码单；③ QC：「QC 工作台」或「生产进度」分支详情原地验产前样与尾期检验；④ 后勤单证：「货运管理 → 出运计划」提前排期 → 一键转正式出运 → 原地签发 CI/PL 并一键建报关草稿；⑤ 财务：「财务管理」登记到账/核销/应付双签/月末汇率/结汇与退税勾稽；⑥ 领导/主管：「审批与放行」或 6 处单据详情页顶部原地手写审批条直接批单。',
  },
  {
    id: 'builtin:order-fulfillment-next-step-map',
    title: '订单履约全链路下一步速查：从客户报价到收款结案',
    module: '订单履约全链 / 下一步指引',
    source: '内置手册 · 履约全链下一步',
    views: ['home', 'orders', 'orders/detail', 'quotations', 'procurement', 'production-board', 'shipments', 'customs', 'payment-vouchers'],
    keywords: '全链路 全流程 履约 下一步 下一步做什么 审批通过后 合同确认后 完工后 订单流程 节点 断点 怎么流转 接下来 询价 报价 生成报价 报价转单 建采购 进生产 排船期 发运 收款 结案 操作路径 从哪一步开始',
    content:
      '1. 接单建档：客户（CRM）→ 报价（报价管理，面料可先在「定价与利润 → 面料工艺核价」算建议出厂价）→ 客户接受后「转订单」或在「订单管理」新建/「批量导入」订单草稿 → 提交审批（支持 PO 附件或客户确认邮件）。\n' +
      '2. 采购与生产：订单审批通过后，在订单详情直接进入「采购管理」建成品直采/委外加工/坯布采购合同并提交审批 → 供应商确认后成衣自动生成「生产进度」分支（原地登记尺码、产前样与 AQL QC），面料直采走「登记本次交付（录码单）」→ 面料四分制 QC 放行。\n' +
      '3. 出运、报关与收款：大货在产或完工后先在「货运管理 → 出运计划」按客户/工厂跨多 PO 排期，就绪后「转正式出运（SHP-*）」→ 装箱并原地签发盖章 CI/PL → 外贸点「一键建报关草稿」完成报关放行再登记离港（纯内销免报关与退税，走国内签收与 DVI 含税发票）→ 财务登记到账核销与退税勾稽后整单结案。',
  },
  {
    id: 'builtin:excel-deterministic-batch-import',
    title: 'Excel/CSV 确定性批量导入：订单、面料原料参考价与基础资料（含 GB18030、多 Sheet 与跳过合计行）',
    module: '批量导入 / Excel 模板',
    source: '内置手册 · 确定性批量导入',
    views: ['orders', 'pricing', 'crm', 'suppliers', 'assistant'],
    keywords: '批量导入 Excel CSV 导入订单 导入表格 模板下载 下载模板 批量建单 批量录单 15单 30单 50单 原料参考价 批量导入原料参考价 英文PO 英文表头 PO# Style No. Unit Price Ship Date ETD Color 重复PO 已有草稿 补齐PO 附件提审 分组聚合 零幻觉 GB18030 GBK 编码 乱码 多Sheet 多工作表 工作表 切换工作表 跳过封面 合计行 小计行 Total 汇总行 基础资料 客户导入 供应商导入',
    content:
      '1. 批量导入订单（需具备订单办理权限）：进入「订单管理」点击「批量导入」，可下载标准 `.xlsx` 模板，也支持直接上传通用外贸英文 PO 表（自动智能识别 `PO#`、`Style No.`、`Description`、`Qty`、`Unit Price (USD)`、`Ship Date`、`ETD`、`Color`、`Buyer` 等常见表头并提取币种）。系统自动按「PO/合同号 + 客户」分组聚合多行明细、确定性校验客户匹配与必填项（内销自动匹配 CNY）；遇到重复 PO 时除提醒外，行内直接提供「打开已有草稿 / 查看已有订单」按钮一键直达核对。预览确认后一键顺序创建全部草稿订单，结果表每行提供「查看订单」与「补齐 PO 附件与提审」快捷入口，单笔失败不阻断其余。\n' +
      '2. 批量导入面料原料参考价（需具备核价管理权限）与基础资料：在「定价与利润 → 核价标准配置」点击「批量导入原料参考价」可上传 `.xlsx`/`.xls`/`.csv` 维护私有原料价表；在客户、供应商、产品档案及期初应收/应付页也可点「批量导入」整批校验写入基础资料。\n' +
      '3. 实战表格兼容三大升级：① Windows 中文 Excel 另存的 **GB18030/GBK CSV** 自动识别防乱码（优先 UTF-8，自动回退 GB18030）；② 上传多工作表（多 Sheet）工作簿时自动跳过封面页与说明页定位有效数据工作表，并在界面提供「工作表」下拉一键切换重新解析；③ 订单与面料原料参考价导入自动跳过末尾「合计/小计/Total/Subtotal/Grand Total」等汇总行并提示跳过行数，同时严格保留真实含 `Total` 字样的有效品名行。\n' +
      '4. 非结构化资料（如客户邮件、PDF 合同、聊天记录）需要 AI 拆单建草稿时，交给「小竹」处理：7 类安全草稿单次任务支持连续入队至多 25 条，再在「待我确认」一键批量确认。',
  },
  {
    id: 'builtin:cold-start',
    title: '新公司冷启动：任命首位总经理、部门与多小组配置',
    module: '公司管理 / 人事管理',
    source: '内置手册 · 开始使用',
    views: ['company-settings', 'hr', 'home'],
    keywords: '冷启动 开户 侧栏 看不到 菜单 总经理 任命 部门 小组 成员业务分组 memberGroups 岗位 权限',
    content:
      '1. 初始开户管理员默认只有公司管理与人事权限，看不到业务侧栏。请先到「公司管理 → 账号」为自己或负责人授予「总经理」岗位，刷新页面即可解锁全部业务菜单。\n' +
      '2. 在「人事管理」创建部门并勾选业务属性（面料业务 / 成衣业务 / 财务 / 后勤等），可创建任意多个小组。\n' +
      '3. 在「公司管理 → 账号」新建或编辑员工时，可直接多选勾选 0 个、1 个或多个小组；保存后系统会自动根据部门和小组属性补齐成员业务线，无需重复配置。',
  },
  {
    id: 'builtin:approval-authorities',
    title: '审批资格配置与大额/首笔付款两级审批门禁',
    module: '公司管理 / 审批与放行',
    source: '内置手册 · 审批与资金风控',
    views: ['company-settings', 'procurement', 'payment-vouchers', 'approvals'],
    keywords: '审批资格 审批人 尚未配置 采购合同 加工合同 422 5万元以上 首笔付款加签 两级审批 不可读取 岗位权限',
    content:
      '1. 采购/加工合同提交审批提示「尚未配置当前业务的供应商承诺审批人」：到「公司管理 → 审批资格」，为对应业务域（面料/成衣采购合同或加工合同）显式勾选审批人并填写理由保存（仅老板或持数据字典写入权限的管理员可操作）。\n' +
      '2. 供应商大额付款（如 5 万元以上）且属新供应商/30天内新增收款账户时，会触发「5 万元以上档 + 首笔付款加签（总经理级）」两级审批，且两级必须由不同的人各签一级。若提示缺少第二位审批人，请由总经理到「公司管理 → 岗位与权限」为另一位管理岗位（如销售主管或领导）将「收付款与票据」设为「审批」并保存。\n' +
      '3. 供应商结算须跨人复核：提交人不能复核本人提交的结算，须由另一位有核销权限的财务同事打开结算并点击「确认结算」。',
  },
  {
    id: 'builtin:direct-fabric-vs-staged',
    title: '成品面料直采出运 vs 面料分段委外（坯布送染厂）与结构化码单',
    module: '采购管理 / 货运管理 / 库存与仓储',
    source: '内置手册 · 面料履约',
    views: ['procurement', 'shipments', 'inventory', 'orders/detail'],
    keywords: '成品面料 直采 出运 委外 加工单 生产分支 坯布 染厂 点收 损耗 码单 卷号 批量生成 同步到数量',
    content:
      '1. 成品面料直采（无需委外加工单与生产分支）：在「采购管理 → 面料业务 → 采购订单」新建采购单并将「采购内容」选为「面料」。审批、登记线下发出与供应商确认后，点击「登记本次交付」选「入我方仓库」，在「码单（逐卷明细）」可用「+ 添加一卷」「批量生成」或「从表格粘贴」录入并点「同步到数量」。经面料 QC 完成四分制来料检验放行后，即可直接到「货运管理 → 面料业务 → 新建出运」选中该订单条目装箱出运。\n' +
      '2. 面料分段委外（买坯布送染厂）：为同一面料条目分别建「坯布/纱线」采购单与「加工服务」委外加工单（填约定损耗 %）。坯布单「登记本次交付」选「供应商直送加工方」指向染整加工单；之后须由面料订单负责人本人在染整加工单「物料交接」点「登记点收」；染整完工后点「登记加工回交」入库，系统在「投入与产出」自动核算实际损耗与超耗预警。',
  },
  {
    id: 'builtin:garment-production-qc',
    title: '成衣生产进度、产前样/船样、结构化尺码、AQL QC 与检验台未保存防丢',
    module: '生产进度 / 样品仓库 / QC 工作台',
    source: '内置手册 · 成衣生产与检验',
    views: ['production-board', 'samples', 'qc-workbench', 'orders/detail'],
    keywords: '生产 产前样 PP样 船样 开产放行 尺码 常用码段 完工 QC AQL 拖移 相邻工序 数量口径 检验台 检验报告 未保存 离开确认 防丢',
    content:
      '1. 成衣采购/加工合同确认后，系统在「生产进度」自动生成生产分支。点开分支抽屉，先「登记生产尺码」（支持一键「常用码段 S/M/L/XL」与逐行编辑）。\n' +
      '2. 开产前须完成产前样（PP 样）：在「生产进度」分支详情页可直接原地快捷登记产前样/先锋样、发起样品 QC 评审，并在同一详情页原地查看最新 QC 报告、执行客户确认与业务继续（样品仓库与 QC 工作台保留作全量台账与专业检验入口）→ 满足条件后点击「放行开产 / 放行供货」。\n' +
      '3. 看板卡片须按相邻工序依次拖移（裁剪 → 车缝 → 整烫包装 → 尾期 QC），不可跨列跳拖；登记「最终实际完工数量」后发起「本分支生产 QC」（AQL 抽样），报告通过后看板自动流转至「已完成」，订单自动变为「待出运」。\n' +
      '4. QC 检验台未保存防丢保护：在「QC 工作台」填写 AQL 抽样、面料四分制验布、成衣专项核查及实测报告期间，误点返回、切换任务或刷新关闭标签页会自动弹出未保存离开确认框防丢检验草稿，正常提交后自动放行，失败则保留已录数据并恢复保护。',
  },
  {
    id: 'builtin:shipment-docs-departure',
    title: '按批次货运出运、三种货源路径、装箱防丢提醒、CI/PL 盖章、附件下载与离港门禁',
    module: '货运管理 / 单据中心 / 订单管理',
    source: '内置手册 · 出运与单证',
    views: ['shipments', 'document-center', 'orders/detail'],
    keywords: '出运 分批出运 核对合同收货条款 工厂直发 仓库出货 退回业务员 3步向导 出运向导 装箱 装箱编辑器 按码单录入 按箱号段录入 区间 批量生成 分色分码 卷号 尾箱 毛净重 净重 毛重 体积 未保存 离开确认 防丢提醒 CI PL 签发 盖章 附件下载 单据下载 下载乱码 兼容性 RFC5987 离港 门禁 船样 成品交接',
    content:
      '1. 按批次发起出运（不再强制整单先交接）：在「订单管理」或「货运管理」点击「新建出运」，选择待出运订单条目与本批数量，并先确认「核对合同收货条款」及付款/信用证前提（T/T 须满足约定出运前收款比例；L/C 须先登记有效来证）。\n' +
      '2. 三种实物货源路径：①「工厂直发」：已批准且终期 QC 放行的成衣加工合同，若同单尚无我方仓库实物库存，可直接工厂直发出运，无需先入我方仓库；②「我方仓库出货」：成品/面料已入我方仓库并完成质检放行，按库存批次分配出运；③「成品面料直采/委外回交」：完成收货入库与面料四分制检验放行后出运。整单已全量离港后，订单详情入口自动切换为「查看出运」。\n' +
      '3. 后勤退回业务员与长表单防丢提醒：出运准备阶段若单证后勤发现数量、条款、装箱或货源有误，可点「退回业务员」写明原因；单据进入已退回状态并展示退回提示与历史，由业务员修改后重新提交继续流转。在「新建/编辑出运」3 步向导与「装箱分配」逐箱装箱编辑器中产生未保存修改时，误点返回、取消、导航或刷新关闭标签页会自动弹出未保存离开确认框防丢草稿，提交保存成功后自动放行，失败则保留草稿并恢复提醒。\n' +
      '4. 装箱区间/分色分码/卷号批量生成、尾箱与毛净重校验：成衣点「按箱号段录入」支持起止箱号区间批量生成（保留前缀与前导零，单次最多 2000 箱）与外箱长宽高自动换算体积；可按计划数量推算满箱结束箱号，有余数时勾选「同时生成尾箱（+1 箱装余数）」按比例自动折算尾箱毛净重，还可勾选「每箱统一分色分码」一键填入单箱配比并校验合计等于每箱数量；面料点「按码单录入」支持 5 列卷号批量生成、从表格粘贴或库存码单带入并指定统一颜色；成衣与面料均强制校验净重必填大于 0、毛重不得小于净重、卷号不重复。\n' +
      '5. 船样、原地用印、单据附件下载兼容与离港：需船样的批次须确认船样与「数量口径」；在出运详情原地生成、预览并加盖电子公章签发 CI/PL（单据中心退居全局台账），下载正式单据与附件时服务端同时提供 UTF-8 原始文件名（RFC 5987）与安全 ASCII 回退文件名，兼顾现代浏览器完整保留中文单据名与旧版客户端下载不乱码；点击「一键建报关草稿」后在「外贸与报关」完成报关放行，再依次点「完成单证准备」→「登记已向客户发送 CI/PL」→「登记实际离港」。',
  },
  {
    id: 'builtin:customs-export-rebate',
    title: '外贸报关、离港后改单与退税补传、退税台账导出及「暂无可配专票」排查',
    module: '外贸与报关 / 财务管理',
    source: '内置手册 · 报关与退税',
    views: ['customs', 'payment-vouchers'],
    keywords: '报关 HS 编码 放行 出口退税 退税率 退税申报 按钮灰色 禁用 暂无可配专票 增值税专用发票 核对票种 勾稽到账 离港改单 报关改单 登记改单 补充附件 退税底单 登记退关 禁退关 已取消 退税台账 退税CSV 导出退税',
    content:
      '1. 报关流程与离港后改单/补传规则：在「外贸与报关 → 报关」为出运建立报关记录 → 在「商品归类」维护 HS 编码并生成申报商品项 → 生成报关单草稿 → 登记申报与海关放行。报关单已放行且关联出运已实际离港后，仍可正常办理「登记改单」与「补充附件」（例如离港后补传退税底单、改单回执），仅禁止「登记退关」；若关联出运已取消，则不可再办理报关改单、退关或补充附件。\n' +
      '2. 出口退税申报条件（3/3 具备）：① 报关单已海关放行；② 本票 CI 应收已全部收汇；③ 对应采购合同已在财务登记「增值税专用发票」；且「退税率版本」已登记该 HS 编码的有效退税率。在「外贸与报关 → 退税」页签点击「导出」，直接输出退税专属台账（`退税台账.csv`，含放行、收汇、专票、退税状态、应退金额与资料齐备共 11 列，默认带 UTF-8 BOM 并防 Excel 公式注入）。\n' +
      '3. 为什么「登记退税申报」按钮禁用/灰色提示「暂无可配专票」？通常是因为供应商发票未登记或误登成了「增值税普通发票」。请到「财务管理 → 应付待办 → 应付票据」打开对应票据，点击「核对票种」改为「增值税专用发票」并上传专票原件保存，再回退税页即可解锁申报。\n' +
      '4. 退税完整闭环：登记退税申报 → 登记税务核准（手写签字）→ 到「财务管理 → 应收待办 → 登记到账」录入国库人民币退税流水入 CNY 账户 → 回退税页点「勾稽到账」结清（注意：已关联信用证交单的银行到账流水不可再用于出口退税到账勾稽），订单核算中的「实际毛利 · 含退税」会自动更新。',
  },
  {
    id: 'builtin:finance-receipts-fx-close',
    title: '财务收款登记、流水 CSV 模板、结汇、月末汇率与期末结账',
    module: '财务管理',
    source: '内置手册 · 财务核销与结账',
    views: ['payment-vouchers', 'invoices'],
    keywords: '财务 登记到账 导入流水 CSV 模板 导出 安全CSV UTF-8 BOM Excel 乱码 公式注入 负金额 文件名清洗 会计凭证 凭证导出 整数分位 尾差 1分 核销 跨币种核销 采购链 订单定金 结汇 月末汇率 期末结账 反结账 账户余额',
    content:
      '1. 收款入账两种方式：在「财务管理 → 应收待办」点顶部「登记到账」手动录入单笔水单（编号如 BR-261210-01，选对币种自动匹配同币种公司账户）；或点到账流水底部「下载流水模板」获取 5 列 CSV 后「导入流水」批量导入。信用证承付到账后，具备应收核销权限的财务可在信用证详情点「关联到账」。\n' +
      '2. 核销、应付扣款与双签付款：收到账流水后可直接「核销到发票」或「关联订单定金」（跨币种收款核销与采购链合同/结算/应付金额全量采用整数分位精确计算，消除浮点舍入导致的 1 分尾差）；应付票据（AP-YYMM-NNN）支持按已确认的售后索赔登记「索赔扣款」（DD-YYMM-NNN）冲减未付余额，付款申请按分级金额双签审批后登记「供应商付款」（PAY-YYMMDD-NN）并自动生成平衡会计凭证。\n' +
      '3. 月末汇率、结汇与整数分位凭证折算：在「财务管理 → 账户与余额」点「登记月末汇率」录入各外币期末汇率；外币结汇时点「登记结汇」，选择外币卖出账户、人民币入账账户、填写水单号并勾选对应到账流水，保存后两账户余额自动划转。「应付与账务 → 凭证导出」支持在线预览与导出月度会计凭证，外币按月度汇率折算人民币统一采用整数分位精确折算，消除浮点舍入带来的 1 分尾差，确保借贷平衡。\n' +
      '4. 安全 CSV 导出与期末结账：全站财务台账与报表中心导出的 CSV 自动带 UTF-8 BOM（Excel 打开不乱码）、自动防公式注入转义同时保留合法负金额与千分位负数（如 -1,234.56），并自动清洗导出文件名非法字符。期末在「账户与余额 → 期末结账」按月份顺序结账；结账后该月及以前不能补登或修改，如需调整可由有权限主管点「反结账」写明原因重开最近已结月份。',
  },
  {
    id: 'builtin:reports-actual-cost',
    title: '报表中心与订单实际核算：为什么显示「缺汇率」或毛利为「—」',
    module: '报表中心 / 成本与利润核算',
    source: '内置手册 · 报表与核算',
    views: ['reports', 'bom', 'pricing'],
    keywords: '报表中心 订单核算 订单毛利 缺汇率 实际结汇 月末暂估 报价预计 资金月报 客户销售额 毛利率',
    content:
      '1. 「报表中心 → 订单核算」支持 3 种折算口径：① 人民币 · 实际结汇（已结汇部分按实际成交汇率，未结汇部分按月末汇率暂估）；② 人民币 · 月末暂估（按财务登记的月末汇率）；③ 人民币 · 报价预计（按报价版本冻结汇率）。\n' +
      '2. 若订单显示「缺汇率：USD」导致收入与毛利为「—」：请点击顶部提示中的「去维护汇率 / 结汇」按钮（或前往「财务管理 → 账户与余额」），补登当月月末汇率或银行结汇记录后，订单收入、毛利与毛利率会立即自动算清。\n' +
      '3. 「客户销售额」的已收/未收只统计已开立的有效发票；未开票定金请看「资金月报」或「财务管理 → 到账流水」。',
  },
  {
    id: 'builtin:internal-fabric-handover',
    title: '内部面料供料：分配、仓库发料/直送加工方与工厂点收',
    module: '订单管理 / 库存与仓储 / 采购管理',
    source: '内置手册 · 内部面料供料与点收',
    views: ['orders/detail', 'inventory', 'procurement', 'production-board'],
    keywords: '内部面料 内部供料 分配面料 调整分配 登记发料 供应商直送加工方 物料交接 登记点收 接收数量 拒收 退回 内部加成率 接收负责人',
    content:
      '1. 分配面料：面料组建立供给成衣订单的内部面料单（可填「内部加成率」）；成衣业务员在「订单管理」打开成衣订单对应条目，在「内部面料」点击「分配面料」选择内部面料订单与条目并保存米数。面料发出后不能直接改分配，须先按原交接办理退回。\n' +
      '2. 仓库发料或直送加工方：① 仓库发料：在「库存与仓储 → 面料业务」打开批次点击「登记出库 → 登记发料」，选择接收加工单并填写数量、交接地点与依据；② 供应商直送：面料业务员在「采购管理」打开供料合同点击「登记本次交付 → 供应商直送加工方」，选中准确加工单并上传送货单/码单。\n' +
      '3. 工厂点收：由成衣订单指定的接收负责人本人打开成衣订单条目「物料交接」，核对送货依据后点击「登记点收」，按工厂实点数填写「接收数量」「拒收数量」和点收依据。尚有待点收数量的直送交接不能提前办理供应商结算；点收完成不等于已开产，仍须完成尺码与产前样等开产条件。',
  },
  {
    id: 'builtin:team-privacy-scope',
    title: '多小组协作、联系人隐私隔离与业务部门主管派生权限边界',
    module: '公司管理 / 人事管理 / 数据范围',
    source: '内置手册 · 组织隐私与数据范围',
    views: ['company-settings', 'hr', 'crm', 'orders'],
    keywords: '小组 隐私 数据范围 同组可见 联系人 隐藏 防撞单 客户名单 公司顶层 部门主管 派生权限 毛利 采购单价 脱敏 调岗',
    content:
      '1. 部门与多小组编组：在「人事管理 → 组织」建部门并勾选业务属性（面料业务 / 成衣业务等）与部门负责人；总经理、财务、人事等共享职能岗位可归属「公司顶层」。在「公司管理 → 账号」可为员工多选 0 个、1 个或多个活跃小组，调岗时自动移出原部门旧小组。\n' +
      '2. 数据视野与防撞单隐私：岗位按「同组可见」生效时，员工所在全部活跃小组的数据范围取并集；为防止撞单，全公司客户名称列表可见，但非本数据范围客户的联系人、电话和邮箱由服务端裁剪隐藏。\n' +
      '3. 部门主管与敏感字段边界：活跃业务部门负责人自动派生本部门审批、评级、交接、督办及毛利管理权；后勤、QC 等非业务部门主管不派生毛利管理权，QC 岗位不开放「成本与利润核算」且采购单价全链路服务端脱敏。',
  },
  {
    id: 'builtin:email-setup-sync',
    title: '智能邮箱接入配置、草稿防丢保护、外发/同步频率保护与 AI 整理提交',
    module: '智能邮箱',
    source: '内置手册 · 智能邮箱配置与同步',
    views: ['emails'],
    keywords: '智能邮箱 接入邮箱 IMAP SMTP 授权码 自动收件 同步 原邮箱 共享邮箱 断开 重试同步 以原邮箱为准 AI 整理 复核 提交到业务对象 邮件模板 写信草稿 回复草稿 未保存 离开确认 防丢保护 频率保护 外发频率 同步频率 过于频繁',
    content:
      '1. 接入与自动收件：进入「智能邮箱 → 邮箱账号 → 接入邮箱」，填写 IMAP/SMTP 服务器、端口、加密方式、账号密码或授权码（共享邮箱同时选可见成员），点击「保存并验证登录」；验证通过后由接入人本人开启「自动收件」（服务器约每 5 分钟后台收件，关闭页面不中断，密码变更须「重新绑定凭据」并重开）。\n' +
      '2. 写信/回复草稿防丢与外发/同步频率保护：在写邮件、回复或转发草稿中填写未保存内容时，误点「关闭」「取消」、重复点「写邮件」、切换页面或关闭/刷新标签页会自动弹出未保存离开确认框防丢正文（保存草稿或发送成功后放行，失败自动恢复保护）；系统同时启用单账号频率保护（外发默认 30 次/分钟、手动同步默认 20 次/分钟），触发时提示「邮件外发过于频繁，请稍后再试」或「手动同步邮件过于频繁，请稍后再试」，稍候重试即可。\n' +
      '3. 原邮箱状态同步与 AI 整理：已接入真实邮箱中，已读、星标、归档、删除和恢复会同步回原邮箱；若提示「移动结果待核对」或同步失败，先点「重试同步」核对原结果，或选「以原邮箱为准」，不要反复点归档或删除。来信可点「AI 整理」→ 逐项对照原文「复核资料」并「保存复核」→「关联业务」后「提交到业务对象」派待办给负责人（私人邮箱不会因关联自动分享给无权查看者，跨人交接请用共享邮箱）。',
  },
  {
    id: 'builtin:claims-quote-order-change',
    title: '售后索赔、工厂追偿扣款与报价版本/订单变更处理',
    module: '售后索赔 / 报价管理 / 订单管理',
    source: '内置手册 · 售后索赔与报价订单变更',
    views: ['claims', 'quotations', 'orders/detail', 'risks'],
    keywords: '售后索赔 客诉 折让 退货退款 换货补发 贷项通知单 工厂追偿 索赔扣款 报价版本 还价 部分接受 作废草稿 订单变更 取消订单 结案 样品门禁',
    content:
      '1. 售后索赔与追偿闭环：进入「财务与成本 → 售后索赔」新建索赔单关联订单与商业发票并上传依据 → 提交折让/补发/退货退款处置方案审批（退货退款须先有实物收货记录）→ 在索赔详情发起「对供应商追偿」；工厂同意货款扣款后，财务在「财务管理 → 应付待办 → 应付票据」打开同供应商同币种未付票据点「登记索赔扣款」（DD-YYMM-NNN）自动冲减未付余额。\n' +
      '2. 报价版本与部分转单：报价已发送后点「客户接受」可只勾选部分条目；客户还价可在「客户反馈」点「按还价建新版本」；部分条目已转单时点「新建版本」仅带出未转条目；不再跟进的草稿可点「作废草稿」留痕；成本与报价不同币种/单位时请在「条目核算」填折算汇率与单位换算。\n' +
      '3. 订单变更与取消：订单变更批准后系统向业务/采购/财务/后勤发对应待办（不自动改下游单据，须逐项核对交期、数量、发票与出运）；已离港或已开票订单不能整单取消，请点「去结案」按实际数量结案。',
  },
  {
    id: 'builtin:domestic-trade-vat-invoice',
    title: '纯内销轻路径与国内含税发票（DVI-*）双边不含税核算',
    module: '纯内销 / 国内含税发票',
    source: '内置手册 · 国内贸易与税务',
    views: ['orders', 'orders/detail', 'shipments', 'invoices', 'reports'],
    keywords: '纯内销 内销 国内贸易 tradeScope domestic 国内含税发票 DVI 销项税 增值税 不含税 进项抵扣 内销不适用 红冲',
    content:
      '1. 建单与发运轻路径：新建内销订单或报价转单时将「贸易范围」设为「国内贸易（内销）」，自动跳过外贸默认条件；国内发运走国内发货签收流程，免填国际贸易术语及起运/目的港，豁免出口报关、出口退税与出口 CI/PL，且禁止内外销混装同票出运。\n' +
      '2. 开具国内含税发票（DVI-*）：财务在「应收票据」或「财务管理 → 应收待办」为人民币纯内销订单开具国内含税发票（选择 13%/9%/6%/3%/0% 税率并可填税务发票号），系统按分位精确倒算不含税收入与销项税额，凭证与红冲/贷项抵扣均同步拆借 6001 主营业务收入与 2221.01.02 销项税额。\n' +
      '3. 内销实际核算：在「订单实际核算」中，纯内销收入扣除销项税、已到票增值税专票按比例扣除可抵扣进项税（普票保持含税计成本），出口退税列直接显示「内销不适用」。',
  },
  {
    id: 'builtin:rebate-split-allocation',
    title: '一票专票拆配多张报关单退税与首批未出运额度保留',
    module: '出口退税 · 专票拆配',
    source: '内置手册 · 出口退税拆配',
    views: ['customs', 'payment-vouchers'],
    keywords: '一票多单 拆配 分批出运 专票拆配 剩余额度 部分出运 防超报 跨单防串账 撤回释放 守恒 退税申报',
    content:
      '1. 分批出运拆配规则：同一采购合同分批出运时，一张增值税专用发票可按各批出运数量占 max(采购总量, 全部非取消出运总量) 的比例拆配到多张报关单，并用最大余数法保证多批计税额与进项税上限合计与整票零分误差。\n' +
      '2. 首批未建二批前的防超报：当第一批实际出运量小于采购合同数量（且尚未办理最终短交结算使实收等于本批出运量）时，系统自动按首批占比申报并保留未出运部分额度给后续报关单，不会一次性吃光整票 100% 额度。\n' +
      '3. 跨单隔离与撤回释放：表头 HS 模式下跨订单专票仅归集并分摊本报关单参与订单的金额，绝不串账到未出口订单；撤回任一申报单后其占用额度立即释放，额度用尽时后续报关单会被拦阻。',
  },
  {
    id: 'builtin:order-confirmation-email',
    title: '订单确认邮件替代 PO 原件与邮件证据防删除保护',
    module: '订单审批 / 邮件证据保护',
    source: '内置手册 · 订单确认依据',
    views: ['orders', 'orders/detail', 'emails', 'approvals'],
    keywords: '订单确认邮件 确认邮件 替代 PO 原件 confirmationEmailIds 彻底删除 邮箱 审批脱敏 证据保护',
    content:
      '1. 关联确认邮件提交审批：新建订单草稿或变更草稿时，若客户通过邮件确认而暂无正式 PO PDF，可在「客户确认依据」直接勾选已收到的「客户确认邮件」作为提交审批依据，无需强行补传占位文件。\n' +
      '2. 证据保护不可彻底删除：凡已被任意订单合同、变更草稿、批准快照或历史审批轮次引用为确认依据的邮件，即使移入「已删除」也禁止彻底删除（email.purge 拦截），确保审计与合同追溯完整。\n' +
      '3. 审批详情隐私脱敏：对无权查看该私人邮箱的审批人，审批详情中确认邮件栏仅显示「已关联确认邮件（当前不可查看）」，不泄露原始邮件 ID 或正文。',
  },
  {
    id: 'builtin:company-bank-audit',
    title: '公司资料与单据抬头防丢保护、银行变更审计、席位配额保护与全中文操作审计',
    module: '公司管理 / 银行变更与席位审计',
    source: '内置手册 · 公司资料、席位与审计',
    views: ['company-settings', 'document-center'],
    keywords: '公司资料 单据抬头 公司抬头 只读预览 收款银行 银行信息 变更原因 bankChangeReason SWIFT 账号 未保存 离开确认 防丢提示 席位 配额 席位配额 席位已满 席位已用完 跨公司重激活 操作记录 操作审计 全中文审计 审计 Agent 审计 settings.update',
    content:
      '1. 统一维护、未保存离开防丢与变更原因必填：公司中英文抬头与收款银行信息统一在「公司管理 → 公司资料与单据抬头」维护，单据中心的「公司抬头」仅为只读预览。长表单存在未保存修改时，误点「返回报价」、切换页面或关闭/刷新标签页会自动弹出未保存离开确认框防丢内容（保存成功后放行，失败则保留草稿并恢复保护）。首次填写或修改收款银行名称、银行地址、收款账号或 SWIFT / BIC 时，系统强制要求填写「银行信息变更原因（bankChangeReason）」；仅修改电话、邮箱等非银行字段时无需填写。通过 Agent 提议修改公司银行资料时，确认弹窗会逐项对比原值与新值并须输入本人密码复核。\n' +
      '2. 账号席位配额保护与多租户隔离：在「公司管理 → 账号」新建账号、重新启用本公司停用账号或审批自助注册申请时，服务端在事务内锁定公司记录并按有效在用账号口径严格核对席位上限，防止并发超发（达上限时明确提示「公司席位已用完 / 已满，请先停用不再使用的账号，或联系平台调整席位」），并严禁跨公司重激活非本公司独属邮箱账号。\n' +
      '3. 全中文操作审计记录：「公司管理 → 操作记录」以全中文操作名与对象类型记录新建/重启用/启停账号、调整账号归属、指定首位总经理、审批注册、岗位与权限、部门小组、密码与两步验证、进出公司后台及公司设置变更等动作；持有系统设置查看权限的管理员亦可在 Agent 操作审计中核查银行变更前后值与原因。',
  },
  {
    id: 'builtin:shipping-sample-basis-and-inline-docs',
    title: '船样默认数量口径、原地修改与出运页原地签发 CI/PL 及一键建报关草稿',
    module: '货运管理 / 船样与原地签发',
    source: '内置手册 · 船样口径与单证签发',
    views: ['shipments', 'samples', 'document-center', 'customs'],
    keywords: '船样 数量口径 另做 额外样品 大货内随货出运 independent included 原地修改 原地签发 单证签发 CI PL 盖章 一键建报关草稿',
    content:
      '1. 船样数量口径与原地修改：成衣批次挂接船样时，默认选中「另做/额外样品，不扣大货（independent）」（额外制作或留样，不从本票商业出运数量中扣减，需写明独立来源与依据）；同时支持在出运详情页原地修改数量口径，按需切换为「大货内随货出运（included）」（从大货件数内抽取并随货出运），离港前须完成确认。\n' +
      '2. 出运页原地签发 CI/PL 与一键建报关草稿：具备权限的后勤与单证人员可在「货运管理」打开出运详情原地生成、预览并加盖电子公章签发 CI（商业发票）与 PL（装箱单）（单据中心退居全局台账与外部单据归档），无需来回切换单据中心；外贸出运还可在同一出运详情点击「一键建报关草稿」直达「外贸与报关」继续办理，签发 CI 后财务在应收待办确认即可入账。',
  },
  {
    id: 'builtin:inline-handwritten-approval',
    title: '审批中心快捷意见/快捷键/清除筛选、6 处原地手写审批条与 7 类全手写签字要求',
    module: '审批与放行 / 原地手写审批',
    source: '内置手册 · 审批中心与原地手写签字',
    views: ['approvals', 'orders/detail', 'procurement', 'payment-vouchers', 'inventory'],
    keywords: '审批中心 常用审批意见 快捷填入 快捷短语 自动清除提示 快捷键 快捷提交 ⌘↵ Ctrl+Enter 清除筛选 原地审批 手写审批条 审批条 手写签字 签名 撤销 撤销签字 撤回上一笔 重签 订单 采购合同变更 应付票据 付款申请 预付申请 库存盘点 库存批次盘点 7类',
    content:
      '1. 审批中心快捷填入、快捷提交与一键清除筛选：在「审批与放行」工具栏存在搜索词或审批类型筛选时，右侧出现「清除筛选」按钮一键复位。审批意见框下方提供 5 条常用审批意见快捷按钮（「同意」「核对无误，批准」「按条款放行」「请补充依据附件」「单价/数量需复核」），点击一键填入并可继续编辑；修改审批意见或补签手写签名后会自动清除旧校验提示；在意见框按 ⌘↵ / Ctrl+Enter（中文输入法选词回车不误触发）可快捷提交批准，仍严格校验意见必填、审批资格与手写签字门禁。\n' +
      '2. 6 处详情页顶部原地手写审批条与签字撤销：当待办轮到你审批时，也可直接在 6 类单据详情页顶部的「原地手写审批条」核对、手写签字并批准或退回：销售订单、采购合同变更、应付票据、付款申请、预付申请、库存批次盘点。原地审批条与统一审批中心共用同一套门禁规则；手写签字板支持点「撤销」逐笔撤回上一笔，需要彻底重写时点「重签」清空。\n' +
      '3. 7 类合同/资金全手写签字要求不变：销售订单、采购/加工合同及合同变更、应付票据、供应商付款申请、供应商预付申请、出口退税核准、库存批次盘点差异共 7 类单据批准时均须本人手写签字留存，不能跳过签字直接放行。',
  },
  {
    id: 'builtin:shipping-plans',
    title: '出运计划：待发余量池、跨多 PO 排期与一键转正式出运（SHP-*）',
    module: '货运管理 / 出运计划',
    source: '内置手册 · 出运计划与排期',
    views: ['shipments', 'crm', 'production-board', 'orders/detail'],
    keywords: '出运计划 发货计划 排船期 排期 合并发货 多张单合并 待发余量池 跨多PO 多PO 在产排期 没做完 提前排期 FOB 目的港 暂空 按客户筛选 按工厂筛选 一键转正式出运 SHP 取消释放 shippingPlans shipping_plan fulfillment.shippingPlans.save fulfillment.shippingPlans.cancel',
    content:
      '1. 待发余量池与提前排期：进入「货运管理 → 出运计划」（也可从客户 360 或生产分支详情点击「出运计划 / 查看出运计划」直达），系统按客户与工厂维度汇总所有未出清订单条目的待发余量池。大货尚在生产阶段即可提前编排发货计划，支持跨同一客户的多个 PO 合并编排，且 FOB 贸易术语下目的港可暂空，支持按客户、工厂与业务域快速筛选。\n' +
      '2. 一键转正式出运与取消自动释放：计划就绪后点击「转正式出运」即可一键生成正式出运单（SHP-*）并带入排期明细；若计划变更取消，占用的待发余量会自动释放回余量池，不锁死订单。\n' +
      '3. 自动化与外部 MCP 接口：创建或更新出运计划对应命令 `fulfillment.shippingPlans.save`，取消计划对应命令 `fulfillment.shippingPlans.cancel`；外部 MCP 与小竹可通过只读对象 `shipping_plan` 查询当前出运计划与排期明细。',
  },
  {
    id: 'builtin:multi-due-consignee-batch-drafts',
    title: '订单条目多交期、下单日、多收货方、外部发票号与安全草稿批量确认',
    module: '订单管理 / 多交期与批量草稿确认',
    source: '内置手册 · 多交期与批量草稿',
    views: ['orders', 'orders/detail', 'approvals', 'invoices', 'payment-vouchers', 'assistant'],
    keywords: '条目交期 多交期 独立交期 orderDate 下单日期 下单日 line.due line.note 条目备注 面料溢短装 快选 多收货方 consigneePerShipment 每票单独指定收货方 外部发票号 externalRef CI 外部参考号 批量确认草稿 批量确认 安全草稿 提议',
    content:
      '1. 下单日、条目独立交期与面料溢短装快选：销售订单支持记录客户「下单日期（orderDate）」，并支持为每条订单明细独立设置「条目交期（due）」与「条目备注（note）」（生产进度分支详情会同步提示客户条目交期与备注，风险引擎按最早未出清条目交期判定临近与逾期）；面料订单提供常用溢短装比例快选。\n' +
      '2. 每票单独指定收货方与外部发票号（原子写入与按版本自动预填）：订单合同条款支持勾选「允许每票单独指定收货方（consigneePerShipment）」，满足同一合同分票发往不同收货方的场景；商业发票（CI）在出运详情或单据中心生成/重开时，填写的自编/外部发票号（externalRef，如 PRLS2612005）会随生成命令原子写入草稿，切换出运或订单时按当前草稿优先、否则按版本号倒序优先取最新非作废版本自动预填（清空草稿参考号重开时同步清除），在「发票管理」与「财务管理」应收列表及待核销候选列表均可直接按外部发票号检索与展示。\n' +
      '3. 安全草稿提议一键批量确认：由小竹或外部 Agent 提交的待确认提议卡片直接展示可区分摘要（PO / 客户 / 供应商 / 金额）并将技术参数与枚举中文化；属于 7 类安全草稿（order.create、fulfillment.procurement.save、fulfillment.procurement.saveBatch、market.supplier.save、fulfillment.shippingPlans.save、market.quotation.save、development.saveDraft）的多条提议，可在「审批与放行 → 待我确认」勾选并一键批量确认执行；涉及合同签署、资金放行等高风险动作仍须逐条核对或手写签字。',
  },
  {
    id: 'builtin:fabric-costing-engine',
    title: '面料工艺核价、租户私密标准配置与小竹算价工具',
    module: '定价与利润 / 面料工艺核价',
    source: '内置手册 · 面料工艺核价',
    views: ['pricing', 'quotations', 'orders/detail', 'assistant'],
    keywords: '面料工艺核价 面料核价 工艺核价 算布价 算面料 算面料成本 怎么核面料 核价标准 原料参考单价 原料参考价 维护原料参考价 生成报价 操作路径 用毛率 纱支 颜色数 起订米数 阶梯工费 克重阶梯 边字 特种纤维 混纺加价 后整理 复合 偏差比价 来源报价 核价依据 核价追溯 成本追溯 退税定价快照 bambook_fabric_cost_calc',
    content:
      '1. 租户私密配置与权限隔离：常用原料参考单价表（含税 CNY/kg，支持「批量导入原料参考价」Excel/CSV 模板维护）与供应商面料核价标准表（按工厂/版本维护颜色×米数二维阶梯、特种纤维单独用毛率、纱支×主纤维占比基础工费矩阵、克重阶梯与超重复核、边字/系列、特种纤维混纺就高一档加价及固定/百分比/其它特殊后整理）全部独立保存在本公司私有空间中，跨租户完全隔离；仅具核价管理权限的岗位可维护标准，无核价查看权限的岗位不可读取。\n' +
      '2. 核算公式、报价联动与订单详情核价追溯：在「定价与利润 → 面料工艺核价」按公式「含税出厂价 = (米克重/1000) × Σ(纤维占比 × 原料含税单价 × 对应原料用毛率) + 核定总工费（含百分比后整理）」确定性算价，并可填入供应商实报价做偏差比价；结果可保存核价快照并一键带入「退税外币定价试算」再回填报价单。报价转单后，订单详情页提供可折叠的「来源报价与核价依据」追溯卡片（按报价查看权限与核价查看权限分级展示专业核算快照、退税定价快照与面料工艺核价拆解，支持一键回跳「查看来源报价」或「查看定价快照」；条目抽屉同步提供「来源报价」直达）；报价内部详情与订单追溯卡片均严格内部隔离，对外 PDF 报价单与 PI/SC 等客户单据绝不泄露任何内部核价明细。\n' +
      '3. 小竹与外部 MCP 确定性算价：支持调用只读工具 bambook_fabric_cost_calc，在服务端读取当前公司私有标准表与原料价实时完成计算并返回拆解与复核标记。',
  },
  {
    id: 'builtin:remember-me-and-xiaozhu-stream',
    title: '小竹悬浮窗停止生成/复制/清空/SSE 45s 空闲重连、保持登录 30 天与重名账号邮箱登录安全',
    module: '登录与会话 / 小竹执行引擎',
    source: '内置手册 · 会话保活与小竹交互',
    views: ['account', 'assistant', 'approvals'],
    keywords: '保持登录 30天 Cookie 503 防误清 滑动续期 掉登录 重新登录 重名账号 存在重名账号 重名显示名 优先用邮箱登录 工作邮箱登录 登录安全 找回密码 小竹 悬浮窗 停止生成 保留正文 不丢草稿 复制 一键复制 清空对话 连接中断 重试此问题 防断连 并行 只读 7类安全草稿 连续入队 25条 10条 SSE 15s 45s 保活心跳 空闲断流 自动重连 暂停高频轮询 断连',
    content:
      '1. 小竹悬浮窗停止生成、一键复制与清空对话：在右下角呼出的小竹悬浮窗中，回复生成期间发送按钮自动切换为「停止生成」（同时阻止生成中回车误发或清空正在编写的草稿），点击「停止生成」立即中止并保留已流式输出的全部正文且不丢失输入框草稿；每条回复底部提供一键「复制」按钮（反馈「已复制」）；存在用户提问且未在生成时，标题栏右上角提供「清空对话」图标按钮一键开启新会话。\n' +
      '2. SSE 15 秒保活心跳、45 秒空闲断流自动重连与健康时暂停高频轮询：小竹流式回复与任务进度每 15 秒发送保活心跳以防网关或代理空闲掐断；当前台任务 SSE 连接健康时，前端自动暂停高频轮询以降低负载（等待类任务降至 15 秒低频兜底并支持到点唤醒）；若超过 45 秒未收到事件或心跳，前端自动中止静默连接并重连，降级期间自动切回 3 秒兜底轮询；若遇网络波动中断回答，悬浮窗与完整版「小竹」均保留已流式输出的正文并标注「连接中断」，可点「重试此问题」按原引用来源重发。\n' +
      '3. 保持登录（30 天 Cookie）503 防误清与登录安全（重名优先用邮箱登录）：勾选「保持登录」签发 30 天有效会话，遇服务端重启、瞬态 503 或短暂网络波动不会误清 Cookie，恢复后自动滑动续期；如公司或平台存在重名显示名，建议优先使用完整工作邮箱登录避免串号（仅在验密通过且匹配多个同名活跃账号时提示「存在重名账号，请使用邮箱登录」，不提前暴露账号是否存在；找回密码入口亦采用统一响应时间窗防探测）。小竹后台任务支持单轮并行只读查询，并对 7 类安全草稿支持单次任务连续入队至多 25 条再于「待我确认」一键批量确认。',
  },
  {
    id: 'builtin:xiaozhu-automations',
    title: '小竹自动模式 4 大高频外贸预设模板与规则行「立即试跑」',
    module: '小竹 / 自动规则与试跑',
    source: '内置手册 · 小竹自动规则',
    views: ['assistant', 'home', 'emails', 'payment-vouchers'],
    keywords: '自动规则 自动模式 预设模板 一键预填 新邮件整理 到账核对 交期临近提醒 每日工作汇总 立即试跑 试跑 行内编辑 并发版本 二次确认 删除规则',
    content:
      '1. 4 大高频外贸预设模板：在小竹打开「自动」抽屉，首次尚无规则时可直接选用 4 张外贸预设卡片并点击「一键预填」快速启用：①「新邮件整理」（收到新邮件触发，总结要点并起草回复，不自动外发）；②「到账核对」（收到新到账触发，匹配应收并说明依据，不替代财务核销）；③「交期临近提醒」（订单交期临近 09:00 触发，排查临近与逾期订单风险）；④「每日工作汇总」（每天定时 09:00 触发，汇总当日待办、逾期与风险）。\n' +
      '2. 规则行「立即试跑」：每条已有规则顶部均提供「立即试跑」按钮，点击后立即把该规则的执行指令带入小竹对话中跑一次验证效果，无需苦等定时或外部事件触发；试跑同样严格受本人权限与人工确认门禁约束。\n' +
      '3. 行内编辑与防误删：支持直接行内编辑规则名称、触发条件、时间与执行说明（带并发版本校验），删除规则弹出二次确认弹窗且保留已产生的历史任务记录。',
  },
  {
    id: 'builtin:batch-procurement-and-payables-ux',
    title: '批量合并采购快捷建单、应付待办 6 视图多字段搜索与「全额」快捷填入',
    module: '采购管理 / 应付待办快捷操作',
    source: '内置手册 · 批量采购与应付快捷操作',
    views: ['procurement', 'payment-vouchers'],
    keywords: '批量采购 合并采购 批量采购编辑器 自动带出 供应商默认币种 付款条件 批量填单价 批量调单价 统一单价 未保存 离开确认 应付弹窗 登记应付票据 应付待办 6视图 六个视图 多字段搜索 搜索 发票号 合同号 全额 快捷填入 付款申请 多票分配 整数分位 尾差 1分 跨币种核销 采购链',
    content:
      '1. 批量合并采购编辑器增强：在「采购管理」合并多条订单明细新建采购或委外加工草稿时，选择供应商自动带出该供应商档案默认币种（国内供应商自动匹配 CNY）及最近一次采购付款条件（手工修改后不再覆盖）；明细工具栏支持按订单/款号/品名搜索、一键全选与输入统一单价后点「批量填单价」批量调整已选行单价。\n' +
      '2. 未保存离开确认与全量整数分位精算：在批量合并采购、新建订单以及应付待办「登记应付票据」「申请付款 / 登记实付 / 多票分配」等长表单弹窗中修改内容尚未保存时，误点取消、关闭、返回导航或刷新关闭页面均会弹出未保存离开确认框防丢草稿，正常保存提交后自动释放；同时采购链（采购合同金额、合同变更、实收可结额、结算汇总与应付票据）及跨币种核销全量采用整数分位精确计算，彻底消除浮点舍入 1 分尾差。\n' +
      '3. 应付待办 6 视图多字段搜索与「全额」快捷填入：「财务管理 → 应付待办」包含应付票据、付款申请、结算、付款计划、待登记来源、供应商付款 6 个视图，统一提供搜索框可按编号、供应商、发票号或合同号快速查找；申请付款与多票分配弹窗切换供应商时自动带出默认币种，每张候选应付票据行均提供「全额」快捷按钮一键填入当前最大可填余额。',
  },
  {
    id: 'builtin:daily-efficiency-and-guards',
    title: '日常效率与防误操作护栏：145+ 数字框粘贴清洗/防滚轮误改、全站未保存确认与 ⌘K 多词直达',
    module: '日常效率 / 防误操作护栏',
    source: '内置手册 · 日常效率与防丢保护',
    views: ['home', 'search', 'orders', 'procurement', 'manual'],
    keywords: '日常效率 防误操作 护栏 数字框 数字粘贴 粘贴清洗 货币符号 千分位 全角数字 滚轮 鼠标滚轮 防误改 快捷键 全局搜索 多词 空格 PO号 款号 SKU 订舱号 外部发票号 输入法 不误跳 直达 搜索框 清空 一键清空 日期选择器 今天 错误提示 悬停 暂停 手动关闭 未保存 离开确认 防丢草稿 防丢提醒 QC 报价核算 核价标准 客户档案 出口抬头 应付弹窗 表格排序 中文自然排序 自然排序 清除筛选 增量同步 省流量 刷新 会话保活',
    content:
      '1. 全站 145+ 处数字框粘贴自动清洗与防滚轮误改：所有单价、数量、金额、汇率、毛净重数字框均支持从 Excel、PDF 或银行水单直接粘贴带货币符号/代码（$、¥、€、USD、CNY 等）、千分位逗号（1,234.56）或全角数字的文本并自动清洗为合法数字；数字框聚焦时自动屏蔽鼠标滚轮事件，防止滚动页面误改单价或数量。\n' +
      '2. ⌘K（Ctrl+K）全局多词直达、清空与一键「今天」：在任意页面按 ⌘K / Ctrl+K 唤起全局搜索，支持空格分隔多词组合并按匹配度排序，可直接按客户 PO 号、款号、SKU、订舱号、外部发票号、客户/供应商名称与页面入口检索；支持 ↑/↓/Home/End 导航回车直达，中文输入法选词回车不误跳。全站搜索框右侧提供一键清空 × 按钮并保持聚焦；日期选择器底部提供一键「今天」按钮；错误提示支持鼠标悬停或键盘聚焦暂停自动消失计时以便阅读，并提供手动关闭 × 按钮。\n' +
      '3. 全站长表单未保存离开确认：全面覆盖新建订单、订单合同与条目弹窗、报价编辑与报价条目核算、面料核价标准与原料单价弹窗、批量合并采购、3 步出运向导与逐箱装箱编辑器、QC 检验台、客户档案与联系人弹窗、出口抬头与公司资料/收款银行、应付票据与付款/分配弹窗、以及写信/回复草稿。存在未保存修改时，误点站内导航、返回/取消、关闭弹窗或刷新标签页会自动弹出未保存离开确认防丢草稿，提交保存后自动放行。\n' +
      '4. 中文自然排序、「清除筛选」与增量同步：列表点击表头按中文拼音与数字自然排序（如 PO-2 排在 PO-10 前）；列表空态与审批中心支持一键「清除筛选」复位；后台采用增量比对刷新省流量，勾选「保持登录」遇短暂网络抖动不误清登录态。',
  },
  {
    id: 'builtin:pdf-multipage-print-layout',
    title: '8 套外贸多页 PDF 打印单据排版规范：表头自动重复、防跨页腰斩、超长英文断词与页脚页码',
    module: '单据中心 / 多页 PDF 打印排版',
    source: '内置手册 · 多页 PDF 打印排版',
    views: ['document-center', 'shipments', 'orders/detail', 'procurement', 'quotations', 'claims', 'invoices', 'development'],
    keywords: 'PDF 打印 多页 多页PDF 单据排版 排版规范 表头重复 自动重复 跨页 腰斩 防腰斩 签字 汇总 银行条款 超长英文 英文品名 断词换行 页脚 页码 第X页 X/Y PI 形式发票 商业发票 CI 装箱单 PL 采购合同 报价单 贷项通知单 客户对账单 开发任务单 辅料任务单 8套',
    content:
      '1. 覆盖 8 套服务端外贸与业务 PDF 打印单据：形式发票（PI）、商业发票（CI）、装箱单（PL）、采购合同（含委外加工合同）、报价单、贷项通知单、客户对账单、开发与辅料任务单，全部统一 A4 多页打印排版规范。\n' +
      '2. 多页表头自动重复与关键块防跨页腰斩：明细跨页时数据表头自动在每张续页顶部重复展示，合计行保持在表格末尾完整呈现；单条明细行、汇总金额区、双方抬头、银行收款/条款备注以及底部制单/签字/电子公章区均启用防跨页腰斩保护，避免被页脚硬切两半。\n' +
      '3. 超长英文品名自动断词换行与页脚自动页码：超长英文品名、规格描述、条款与地址自动断词换行不撑破表格，金额/数量/单价列等宽不折行；每页右下角自动印制带单号前缀的页码（如 CI-2612-001 · 1 / 3，即第 X / Y 页），方便跨页装订、清关交单与客户归档核页。',
  },
  {
    id: 'builtin:lc-receipt-mutual-exclusion',
    title: '信用证到账流水全链互斥规则：防重复关联交单、禁与出口退税和工厂补偿混用',
    module: '外贸与报关 / 信用证到账互斥',
    source: '内置手册 · 信用证与资金互斥',
    views: ['customs', 'payment-vouchers', 'claims'],
    keywords: '信用证 L/C 关联到账 交单 承付 到账流水 重复关联 互斥 全链互斥 币种不同 到账币种 出口退税 退税到账 工厂补偿 索赔补偿 追偿 不能重复关联 不能用于工厂补偿 不能用于出口退税',
    content:
      '1. 信用证承付到账全链防重复关联：信用证交单登记银行「承付」后，具备应收核销权限的财务在信用证详情点「关联到账」。同一笔银行到账流水仅允许关联一次信用证交单——若该流水已关联本信用证其他交单，或已关联另一张信用证的交单，系统都会拦截并拒绝重复关联。\n' +
      '2. 信用证、出口退税与工厂补偿三方全链互斥：已关联信用证交单的银行到账流水，不可再用于「出口退税到账勾稽」，也不可用于「售后索赔工厂补偿付款」；反之，已用于出口退税到账或工厂索赔补偿的流水，也不可再关联信用证承付，彻底杜绝同一笔资金跨模块重复入账。\n' +
      '3. 币种一致核验：关联信用证承付的到账流水币种必须与信用证币种一致，否则系统提示「到账币种与信用证不同」并阻止关联；操作前请先核对水单币种与实际用途。',
  },
  {
    id: 'builtin:inventory-split-transfer-warehouse-guard',
    title: '库存分仓调拨调回原仓与仓库停用/变更保管单位保护规则',
    module: '库存与仓储 / 分仓调拨与仓库保护',
    source: '内置手册 · 库存调拨与仓库保护',
    views: ['inventory'],
    keywords: '库存 仓库调拨 分仓 分仓库存 分仓余量 调出位置 调入仓库 调入库位 调回原仓 原仓 承运 经手 调拨依据 在途调拨 在途调拨单 仓库停用 停用仓库 不能停用 保管单位 变更保管单位 移位 仓库保护',
    content:
      '1. 分仓调拨与按来源库位调回原仓：库存批次部分数量跨仓调拨并办理「到仓」点收后，该批次处于分仓存放状态（按各仓库位分别记账）。后续再次点击「仓库调拨」时，可在弹窗中选择分仓中的具体「调出位置」，再填写「调入仓库」「调入库位」「承运 / 经手」与「调拨依据」，直接将该分仓库存调回原仓或调往其他启用仓库；仅当调入仓库与所选调出位置所在仓库相同时才拦截并提示改用「移位」。整批全部汇入同一仓库且无在途或锁定时，批次归属仓库随之更新。\n' +
      '2. 仓库停用与变更保管单位保护：维护仓库档案时，只要该仓库仍存在实际库存（含跨仓调拨后的分仓余量或隔离数量）、待返库批次，或仍有尚未到仓的「在途调拨单」（无论该仓库作为调出仓还是调入仓），系统均禁止停用该仓库，也禁止变更该仓库的保管单位。\n' +
      '3. 如何解除拦截：先在批次详情的「调拨在途」把涉及该仓库的在途调拨单全部办理「到仓」点收，并将该仓库的可用库存、分仓余量、隔离批次与待返库批次全部清零后，再停用仓库或变更保管单位。',
  },
];

let cachedEntries: GuideEntry[] | null = null;

function findWikiDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'wiki'),
    path.resolve(__dirname, '../../wiki'),
    path.resolve(process.cwd(), '..', 'wiki'),
    path.resolve(__dirname, '../../../wiki'),
    path.resolve(__dirname, '../../../../wiki'),
  ];
  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      const hasContentDir = ['pages', 'sop'].some(sub => {
        const subDir = path.join(dir, sub);
        return fs.existsSync(subDir) && fs.statSync(subDir).isDirectory();
      });
      if (hasContentDir) return dir;
    } catch { /* ignore */ }
  }
  return null;
}

const PERMISSION_CODE_LABELS: Readonly<Record<string, string>> = {
  'orders:write': '订单办理权限',
  'orders:read': '订单查看权限',
  'pricing:admin': '核价管理权限',
  'pricing:write': '核价维护权限',
  'pricing:read': '核价查看权限',
  'invoices:reconcile': '应收核销权限',
  'invoices:write': '票据办理权限',
  'invoices:read': '票据查看权限',
  'finance:write': '财务办理权限',
  'finance:read': '财务查看权限',
  'settings:system:read': '系统设置查看权限',
  'settings:system:write': '系统设置管理权限',
  'settings:write': '公司设置管理权限',
  'procurement:write': '采购办理权限',
  'procurement:read': '采购查看权限',
  'shipments:write': '货运办理权限',
  'shipments:read': '货运查看权限',
  'quotations:write': '报价办理权限',
  'quotations:read': '报价查看权限',
  'relations:admin': '团队管理权限',
  'relations:write': '客户维护权限',
  'relations:read': '客户查看权限',
  'bom:admin': '成本审核权限',
  'bom:write': '成本核算权限',
  'aftersales:approve': '售后审批权限',
  'aftersales:write': '售后办理权限',
  'aftersales:read': '售后查看权限',
  'inventory:write': '库存办理权限',
  'inventory:read': '库存查看权限',
  'qc:inspect': '质检检验权限',
};

const PERMISSION_CODE_RE = /`?([a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system))`?/gi;

/** 将面向员工展示的手册正文中的内部英文权限码统一转换为自然业务权限表达，杜绝技术码泄露。 */
export function sanitizeGuideContentForStaff(text: string): string {
  return text
    // 去掉紧跟中文权限描述后的括号内重复权限码，如「定价管理员 `pricing:admin`」或「（pricing:admin）」
    .replace(/[（(]\s*`?[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system)`?\s*[）)]/gi, '')
    .replace(/([\u4e00-\u9fff])\s+`([a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system))`/gi, '$1')
    .replace(/`?([a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|reconcile|inspect|system))`?\s*权限/gi, (_m, code: string) =>
      PERMISSION_CODE_LABELS[code.toLowerCase()] ?? '对应业务权限')
    .replace(PERMISSION_CODE_RE, (_m, code: string) =>
      PERMISSION_CODE_LABELS[code.toLowerCase()] ?? '对应业务权限');
}

function loadWikiEntries(): GuideEntry[] {
  const wikiDir = findWikiDir();
  if (!wikiDir) return [];
  const entries: GuideEntry[] = [];
  for (const sub of ['pages', 'sop']) {
    const dir = path.join(wikiDir, sub);
    if (!fs.existsSync(dir)) continue;
    let files: string[] = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort(); } catch { continue; }
    for (const file of files) {
      let raw = '';
      try { raw = fs.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
      const fm = fmMatch ? fmMatch[1] : '';
      const body = fmMatch ? raw.slice(fmMatch[0].length) : raw;
      const titleMatch = fm.match(/^title:\s*(.+)$/m);
      const docTitle = (titleMatch ? titleMatch[1].trim() : file.replace(/\.md$/, '')).replace(/^['"]|['"]$/g, '');
      const sections = body.split(/\r?\n(?=##\s+)/);
      sections.forEach((sec, idx) => {
        const trimmed = sec.trim();
        if (!trimmed || trimmed.length < 25) return;
        const headingMatch = trimmed.match(/^##\s+(.+)/);
        const sectionTitle = headingMatch ? `${docTitle} · ${headingMatch[1].trim()}` : docTitle;
        const cleanBody = sanitizeGuideContentForStaff(trimmed.replace(/^##\s+.+\r?\n?/, '').trim());
        if (!cleanBody) return;
        entries.push({
          id: `wiki:${sub}/${file}#${idx}`,
          title: sectionTitle,
          module: docTitle,
          source: `使用手册 · ${docTitle}`,
          views: [],
          keywords: `${docTitle} ${sectionTitle}`,
          content: cleanBody.slice(0, 750),
        });
      });
    }
  }
  return entries;
}

function allEntries(): GuideEntry[] {
  if (!cachedEntries) cachedEntries = [...BUILTIN_GUIDES, ...loadWikiEntries()];
  return cachedEntries;
}

/** 仅供测试与自检遍历内置手册条目使用。 */
export function listBuiltinGuides(): ReadonlyArray<ManualGuideHit> {
  return BUILTIN_GUIDES.map(({ id, title, module, source, content }) => ({ id, title, module, source, content }));
}

/** 仅供测试清理缓存使用。 */
export function resetManualKnowledgeCache() {
  cachedEntries = null;
}

function extractTerms(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!normalized) return [];
  const terms = new Set<string>();
  for (const part of normalized.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/i.test(part)) {
      if (part.length >= 2) terms.add(part);
    } else {
      if (part.length >= 2 && part.length <= 8) terms.add(part);
      for (let i = 0; i < part.length - 1; i++) terms.add(part.slice(i, i + 2));
    }
  }
  return [...terms];
}

const GUIDE_INTENT_RE = /(怎么|如何|在哪|哪里|去哪|按钮|灰色|禁用|为什么不能|无法点击|操作|步骤|流程|路径|教程|手册|指引|指导|引导|使用说明|设置|配置|怎么弄|看不到|找不到|缺什么|门禁|报错|卡住|下一步|新员工|新手|新来的|新人|刚入职|第一天|刚接手|入门|快速上手|上手|从哪一步|哪一步开始|从哪开始|从哪里开始|第一步|起步|询价|岗位|全链路|全流程|批量导入|导入订单|导入表格|Excel|CSV|模板下载|原料参考价|GB18030|GBK|多工作表|工作表|Sheet|合计行|小计行|Total|核对票种|退税|离港改单|报关改单|登记改单|补充附件|退税底单|退税台账|结汇|结账|码单|直采|委外|专票|发料|点收|追偿|索赔扣款|自动收件|接入邮箱|小组隐私|防撞单|订单变更|报价版本|内销|国内发票|DVI|拆配|确认邮件|银行信息|变更原因|单据抬头|出口抬头|船样|数量口径|原地签发|原地审批|手写审批条|手写签字|撤销签字|撤回上一笔|一键建报关|按到期日|自动卸任|出运计划|发货计划|排船期|合并发货|条目交期|下单日期|多收货方|批量确认草稿|外部发票号|面料核价|工艺核价|算布价|算面料|核价标准|用毛率|原料单价|偏差比价|核价追溯|来源报价|核价依据|报价核算|英文PO|重复PO|补齐PO|流光引导|AI引导|侧栏展开|自动规则|自动模式|立即试跑|试跑|预设模板|一键预填|保持登录|掉登录|30天|安全草稿|保活心跳|尾箱|分色分码|毛净重|净重|批量填单价|批量调单价|合并采购|应付待办|应付弹窗|全额|未保存|离开确认|防丢草稿|防丢提醒|数字框|数字粘贴|粘贴清洗|千分位|全角数字|鼠标滚轮|滚轮|自然排序|清除筛选|增量同步|公式注入|乱码|BOM|文件名清洗|整数分位|尾差|跨币种核销|多页PDF|多页|页码|表头重复|防腰斩|腰斩|断词换行|快捷键|全局搜索|订舱号|SKU|输入法|日期选择|一键今天|悬停暂停|错误提示|席位|配额|操作审计|常用审批|快捷意见|快捷提交|外发频率|同步频率|过于频繁|出运向导|装箱编辑器|下载乱码|附件下载|停止生成|清空对话|一键复制|连接中断|重试此问题|重复关联|全链互斥|不能用于工厂补偿|调回原仓|不能停用|不能变更保管单位|重名账号|存在重名账号|用邮箱登录|空闲断流|自动重连|how to|how do i|where is|where do i start|get started|getting started|first step|workflow|walkthrough|guide|tutorial|manual|button|disabled|onboarding|import)/i;

const RECORD_CODE_RE = /\b(?:SO|PO|QT|CI|PL|SHP|CG|AP|BR|CLM|PR|SMP|DVI|DD|PAY|DEV|CUS|SUP|RB|RFQ)-[A-Z0-9-]{2,}\b/i;

const BUSINESS_DATA_ACTION_RE = /(查一下|帮我查|帮我看|查我|查公司|列出|统计|汇总|盘点|总览|营收|目前所有|当前所有|在手|有哪些订单|有哪些客户|有哪些报价|多少张|多少个|几张|几个|帮我建|帮我创|帮我录|帮我改|帮我删|帮我提|帮我发|帮我生成|帮我审批|帮我起草|请起草|起草一张|起草\d|建一张|新建一张|新建一笔|录一张|修改这|删除这|取消这|发送邮件|看附件|读附件|分析附件|核对附件|邮件里|合同里|表格里|原邮件|原订单|这笔|这张|这个订单|这条订单|这个客户|这份报价|这家供应商|本周|本月|今天|逾期未|待我审批|待我确认|list all|show my|check my|create an? |draft an? |update the |delete the |summarize our|overview of)/i;

export function needsSoftwareGuide(message: string, currentView?: string): boolean {
  if (GUIDE_INTENT_RE.test(message)) return true;
  if (currentView && /(下一步|怎么办|做什么|怎么看|怎么查|怎么填|为什么|从哪|哪一步|第一步)/i.test(message)) return true;
  return false;
}

/** 判定是否为纯粹的软件操作指南/新手问路问题（无特定业务单据查改诉求），可用于免多轮工具调用预注入。 */
export function isPureSoftwareGuideQuestion(message: string, currentView?: string): boolean {
  const text = message.trim();
  if (!text || text.length > 600) return false;
  if (!needsSoftwareGuide(text, currentView)) return false;
  if (RECORD_CODE_RE.test(text)) return false;
  if (BUSINESS_DATA_ACTION_RE.test(text)) return false;
  return true;
}

/** 仅当问题明确属于纯软件问路且高置信命中内置/手册指南时返回预注入摘要。 */
export function preloadManualGuidesForQuestion(
  message: string,
  options: { currentView?: string; limit?: number } = {},
): ManualGuideHit[] {
  if (!isPureSoftwareGuideQuestion(message, options.currentView)) return [];
  return searchManualGuides(message, { currentView: options.currentView, limit: options.limit ?? 3 });
}

export function viewDisplayLabel(view?: string): string | undefined {
  if (!view) return undefined;
  return VIEW_LABELS[view] || undefined;
}

export function searchManualGuides(query: string, options: { currentView?: string; limit?: number } = {}): ManualGuideHit[] {
  const limit = Math.max(1, Math.min(5, options.limit ?? 2));
  const viewHint = options.currentView ? VIEW_LABELS[options.currentView] || '' : '';
  const queryTerms = extractTerms(`${query} ${viewHint}`);
  if (!queryTerms.length && !options.currentView) return [];

  const scored = allEntries()
    .map(entry => {
      const titleHay = `${entry.title} ${entry.module} ${entry.keywords}`.toLowerCase();
      const bodyHay = entry.content.toLowerCase();
      let score = 0;
      if (options.currentView && entry.views.includes(options.currentView)) score += 6;
      for (const term of queryTerms) {
        if (titleHay.includes(term)) score += term.length >= 3 ? 5 : 3;
        else if (bodyHay.includes(term)) score += 1;
      }
      // 内置精炼速查表在同分时略优先于长篇 wiki 章节，保证回答简洁直击按钮路径。
      if (score > 0 && entry.id.startsWith('builtin:')) score += 2;
      return { entry, score };
    })
    .filter(item => item.score >= 4)
    .sort((a, b) => b.score - a.score);

  const picked: ManualGuideHit[] = [];
  const seenTitles = new Set<string>();
  const seenModules = new Set<string>();
  for (const { entry } of scored) {
    if (picked.length >= limit) break;
    if (seenTitles.has(entry.title) || seenModules.has(entry.module)) continue;
    seenTitles.add(entry.title);
    seenModules.add(entry.module);
    picked.push({
      id: entry.id,
      title: entry.title,
      module: entry.module,
      source: entry.source,
      content: entry.content,
    });
  }
  return picked;
}
