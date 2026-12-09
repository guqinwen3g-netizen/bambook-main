# Bambook Code Wiki

> 面向维护者与 Agent 的代码知识入口。**当前架构以本页第 1–8 节为准**（2026-10-31 按源码核对）；第 9 节是带日期的实现记录。2026-08 编写的 Electron/Manager、Prisma 197 模型、旧 ReAct Agent 与 `/mcp/run` 章节已退役，移至 [`docs/archive/2026-08-CODE_WIKI-旧架构.md`](archive/2026-08-CODE_WIKI-旧架构.md)，不能作为当前实现依据。
>
> 每条结论分开标明：**已确认规则**（用户定案或有效需求）、**当前实现**（源码锚点）、**已验证范围**（谁在什么环境走通了什么）、**未完成**。没有写明已验证的，就只是源码中存在。业务规则依据见 [`docs/README.md`](README.md) 指向的有效决策；方向与进度只看 [`docs/GO-LIVE.md`](GO-LIVE.md)。

## 1. 运行入口

| 层 | 当前实现 | 源码锚点 |
|---|---|---|
| 前端（唯一） | Mist Atelier；Web 与 Electron 共用同一入口 | `dev-ui-preview/mist-atelier/app/main.tsx` → `ReferenceApp.tsx` |
| 页面注册 | `view` 即页面身份；模块页按三张映射懒加载 | `app/pageRegistry.tsx`（`MODULE_VIEWS`、`buildPages`）；`moduleMap.ts` 只是迁移期模块清单，其中 `entry` 列不代表当前文件 |
| 导航与访问 | 路由、页面可见性、公司管理分区 | `app/nav.tsx`、`app/routeAccess.ts`、`app/runtime/accountAccess.ts` |
| 组件与样式 | Mist 组件库与令牌 | `components/mist/`、`styles/mist/`；规范见 `docs/mist-atelier/`、`.qoder/skills/bambook-ui/SKILL.md` |
| 分步编辑焦点（2026-11-16） | 台账、订单、开发、出运及核算/反馈/生产专项编辑器共用轻量 Hook，在编辑区域出现或换步时交给当前控件，无输入/被禁用时交给具名步骤；稳定 callback ref 同时覆盖只读页重开，来源刷新不重抢输入。专项步骤名包含序号，避免与业务字段重名 | `app/runtime/editorFocus.ts#useEditorStepFocus`；`ModuleWorkbench.tsx`、`OrderCreatePage.tsx`、`DevCreatePage.tsx`、`ShipmentsPage.tsx`、`ProductionIntakeEditor.tsx`、`QuotationCostingPage.tsx`、`QuotationFeedbackPage.tsx`、`MarketPages.tsx` |
| 顶部返回保护（2026-11-16） | `BackLink.onTopbarBack` 显式声明页面接管，顶部复用当前页的保护及业务回程；未声明者保留原历史/所属模块回退。动作保持最新且卸载清理，不以全局历史绕过开发页的未保存确认 | `components/mist/pageBack.ts#usePageBackAction`、`shell.tsx#BackLink`；`ReferenceApp.tsx`；`DevCreatePage.tsx` |
| 未保存导航（2026-11-16） | 页面显式登记保护；普通导航先决策，浏览器遍历先恢复原历史位置，确认后只重放已请求目标。继续编辑/身份卸载取消旧意图；开发页用同步 dirty ref，保存或恢复原请求成功后继续原目标，失败留页，不重复写入；关闭/刷新使用原生 beforeunload | `components/mist/pageNavigation.ts`；`ReferenceApp.tsx#go` 与 popstate；`DevCreatePage.tsx` |
| API | `/api/mist/*`：工作区、类型化命令、审批、文件、助手、MCP | `server/src/mist/route.ts`；端点清单见 [`server/src/mist/README.md`](../server/src/mist/README.md) |
| 本地开发 | `npm run dev:mist`：本地 API 8082 + 前端 3001，数据在 `server/private/mist-local/`（不入库） | `server/src/mist/local.ts`、`standalone.ts` |
| 员工手册 | `/manual/`（应用顶栏与账号页「使用手册」） | `scripts/manual-site.ts`，见第 7 节 |

## 2. 一条业务命令怎么走

1. 页面调用 `runtime/workspace.tsx` 发送 `POST /api/mist/workspaces/:id/commands`，请求体 `{requestId, expectedRevision, command:{type,payload}}`。只有类型化命令，没有整份状态覆盖。
2. `server/src/mist/repository.ts#execute` → `executeInternal`：重新加载账号与成员资格 → 校验命令权限 `mistCommandPermission`（`server/src/shared/mistWorkspace.ts`）→ 行级范围 `scopedTargetViolation`（写前）→ 应用 `applyMistCommand`（同文件，分派到各 `server/src/shared/mist*.ts` 领域模块）→ `scopedWriteViolation`（写后差异）→ 状态与回执同事务提交。
3. **幂等重试**：相同 `requestId` + 相同输入只回放原回执；同编号换输入报冲突。网络重试必须沿用原编号。
4. **并发**：`expectedRevision` 过期时，仅当中间修订都留有 `mist-revision:<n>` 标记且实际写入位置及适用的业务来源不重叠才在最新状态上重跑；带 id 的记录以整条记录比较，同记录写入拒绝合并。当前 `concurrentChanges` 对后缀 `.issue` / `.document` 及 `development.notice.generate` / `finance.statement.generate` 直接要求最新版本；其他命令仍先按最新状态执行领域门禁，再比较写集。因此已有待审批采购变更可先返回422 `CONFLICT`，已生效合同的旧来源写入会返回409 `REVISION_CONFLICT`。细节见 `server/src/mist/README.md`。
5. **预演**：`repository.preview` 走同一事务和同一套校验后整笔回滚，返回业务事件说明；生成文件的命令不支持预演。
6. **结果回主线**：命令写入的审计、待办与通知由领域模块产生；前端首页「接着完成」由 `runtime/workQueue.ts#mistWorkQueue` / `mistMyWork` 从状态派生，审批由 `runtime/reviews.tsx` 与 `pages/ApprovalsPage.tsx` 展示。待办不是手工勾选：例如内部交付任务由实际点收派生完成，`task.complete` 拒绝手工改完成。

关系档案与联系人来源保护（2026-11-16）：`RelationsPage.tsx#profileSource/contactSource/contactContext` 按本表单会覆盖的字段冻结来源。档案编辑不比较联系人或附件，但提交从同一核对快照带上最新附件列表（`mistMarket.ts#base` 对省略附件不作保留）；联系人从客户根记录/关系主标记或独立供应商联系人核对，删除同样校验来源，指定主联系人另比对原主联系人集合。同步变化保留输入且零请求拒绝，未同步仍由服务端409保护；明确传所核对快照版本，不借用后续版本。账号、公司或路由变化后旧表单不可操作；组织合并导致原对象消失时弹窗仍保留输入。预览只展示明确指定的主联系人，不把首位联系人推断为主联系人。本条仅覆盖这些编辑器，关联、拆分、冻结、归档与附件独立操作仍须各自核验。

组织双身份拆分归属（2026-11-16，当前支线候选）：`mistMarket.ts#SupplierRelationSource` 由关联命令保存原供应商关系资料及原客户共享项；普通档案保存只能保留服务端来源，不能注入或替换。拆分把仍在使用的原供应商附件、别名、筛查及备注恢复到独立关系，客户专属与后加资料留在客户，共享附件两边保留，明确移除的旧项不复活。供应商名称、地址和联系人取当前供应商真源；历史原件和事件保留。冻结历史另带服务端追溯键：内容相同但来自不同主体的事实仍独立，共享期间的事实拆回后重联不重复。历史合并有来源ID却没有归属快照时拒绝猜分；没有历史合并来源的初始双身份仍可按供应商主档拆出。行为回归见 `server/src/shared/mistRelationIdentity.test.ts`；本条不代表候选已部署或全局验收。

关系档案主数据与时间线（2026-11-16，当前支线候选）：`mistMarket.ts#market.relation.save` 对客户名称/国家/城市、供应商名称/国家/地址只读主档，主档空值也不回填表单伪造值；关系页仅维护独立别名、备注等字段，避免联系人同步把已显示保存的地区覆盖。`MarketPages.tsx#History` 在关系自身及合并来源事件之外，接入当前账号原已可读、且匹配本客户ID的customer事件、本供方ID的relation联系人事件，不扩大读取权限或把supplier资金流/其他主体并入；其他模块历史口径不改。`RelationsPage.tsx` 检索同一可读状态中的两套编码及双方姓名/邮箱/电话，未读时不以空库或0统计冒充结果，创建/导出不可用。

运输编辑的来源保护（2026-11-14）：`ShipmentsPage.tsx#transportSpec` 打开时冻结订舱号、计划日、说明及运输字段的指纹，保存时与当前同步来源比较。运输本身被其他岗位改动时保留草稿并阻止覆盖，其他资料更新不误拦；提交通过 `runtime/workspace.tsx#run` 的可选 `expectedRevision` 绑定实际核对来源的同一版本，避免 React 渲染与后台同步之间偷换版本。未同步时仍由服务端版本冲突保护；新选项随原请求保存及重放，不更改默认调用。已用仓储/管理员两个正常登录的浏览器复现同步后旧表单覆盖，并实测修复后不发第二笔写入、输入保留及重开读取最新资料；该结论仅覆盖本运输编辑，不能外推为所有编辑器均已防覆盖。

Agent合同提议核对（2026-11-16，适用`order.governance.saveDraft`）：`AgentProposalDialog.tsx#proposalFieldChanges`用当前可见订单/原件解析编号和文件名，合同输入与当前工作草稿（如有）或合同按`stableJson`比较，只列实际变化；负责人、条目及单价分别显示姓名、款号和币种，包装字段与装饰令牌不显示。`orderSourceMissing`阻止确认不可见订单、原件、接收人或已知错单条目引用；合同治理允许拟新增条目ID，不把尚未进入生效条目表的拟新增数据当成丢失引用；服务器的当前权限、来源版本及业务校验仍执行。已用正常账号的同一待确认提议完成浅深三宽实渲、关联已上传原件，再正常提交和独立签批；临时可办理连接随后撤销，旧凭据拒绝。本项不替代其它命令的逐项验收。

报价编辑的来源保护（2026-11-15）：`MarketPages.tsx#QuotationEditor` 为原报价/新版本来源冻结完整指纹。后台同步保留本地输入，但原报价变化时保存被拦；其他工作区记录更新仍允许保存。`saveQuotation` 对同一渲染快照核验来源并传 `expectedRevision`，`useMarket#command` 只将该可选参数交给既有 `run`，不改变其他默认调用或服务端命令。未同步则由真实409触发来源刷新，原输入保留，重新打开最新版后才正常保存。两个正常账号浏览器已验同步后零写入、同步断网后的409、保留输入与重开保存；新版本来源变化和无关刷新另有前端回归。此项与运输编辑分别收口，其他编辑器仍须逐一走查。

采购草稿的来源保护（2026-11-15）：`ProcurementPage.tsx#purchaseSpec` 打开原草稿时冻结采购记录指纹，`liveSource` 必须在长表单提前返回前随当前工作区更新。提交先核对记录仍与打开时一致，再用同一快照中的订单/供应商与版本校验并发送；不能用表单闭包里的旧状态配同步后的新版本号。已同步的单价、数量或审批状态变更会保留输入并阻止覆盖；未同步则由真实409保护，重开最新记录后可保存。无关更新仍可提交，新建采购的默认调用不变。编辑标题显示准确采购编号。已用两个正常岗位浏览器核对单价与数量、保留输入、重开保存，另有状态变化与无关刷新回归；此项不外推到合同变更、转供应商等其他表单。

采购合同变更的来源保护（2026-11-15）：`ProcurementPage.tsx#amendSpec` 打开时冻结原采购完整指纹，提交时通过同一 `liveSource` 核对来源并绑定所核对版本。其他变更已生效或有新申请时，旧弹窗保留输入、零请求拦截；未同步且来源已生效时由服务端同记录409保护，刷新后的旧弹窗再次提交也被拦。重开最新版可只改交期而保留当前单价。已有待审批申请的422与版本409分别验收，不把领域拒绝混作版本冲突。独立模拟采购的原件、供应商补充确认、四次签批、退回/撤回与当前版本分别留档；当前合同金额不等于已收货或实付。附件关联、转供应商等入口仍需独立核对。

客户与联系人编辑来源（2026-11-15）：`CustomerPage.tsx#customerProfileSource/contactSource/currentContact`分别冻结客户可保存字段及联系人的根记录/关系档案主标记。保存/删除先从同一当前工作区快照核源，再绑定该快照版本；已同步变化保留输入并零请求拦截，未同步由真实409保护，重开才接新源。不因额度校验错误添加新服务端规则，`mistWorkspace.ts#mistMoneyMinor`既有限定非负/两位精度；具体字段维护权仍按有效岗位规则另核。客户/工作区/路由变后，迟到回调不能关新表单或清新错误。

客户失败反馈（2026-11-15）：`CustomerPage.tsx#execute/showFailure`只让当前抽屉或最上层删除确认展示确认失败，关闭清本地错误。以异常的`mistPendingCommand`识别未知结果，`workspace.tsx#dismissError`再用同步的原请求引用兜底；不能用React已渲染`pending`拦掉确定拒绝的错误清理，它可能落后一个渲染。布局提交时把错误滚入本浮层，重复同文失败也重新揭示；不隐藏未知结果的原请求核对，不把状态卡修复外推为通知浮层全局通过。

公司恢复记录隔离（2026-11-15）：`runtime/workspace.tsx#recoveryStorageKey/MistWorkspaceProvider`将公司会话的待核对、创建及旧选择记录按账号与公司分开，身份世代包含当前公司。登录先读取后台当前公司的共享默认；旧单用户恢复记录只在准确来源ID与已核实默认一致后接回，未匹配的保留原样且不查询外公司来源。迁移存储失败仍保留原请求，成功核对只清当前准确编号。非公司本地模式的原有多库行为继续独立。已提交的未知结果优先GET准确回执和当前状态；只有服务端确认原回执不存在才按原编号与原输入重发，不新编号重复办理。

初始化恢复迁移（2026-11-15）：`runtime/workspace.tsx#MistWorkspaceProvider`仅在旧请求确实存在、当前工作区ID已核实且准确匹配时迁移。被后续初始化替代或失败的读取没有工作区，不能将两个空值相等视作可迁移，更不能写入字符串null；有效旧请求加载失败时保持原字节，未知损坏记录仍交原恢复提示，不静默清除。

银行弹窗待核对回程（2026-11-15）：`FinanceBankAccounts.tsx#useBankAccountCommand`区分`inFlight`与`pending`；实际请求在途锁关闭和保存，结果未知时保存继续锁定、允许关闭到财务页核对原请求。关闭不撤销已提交业务，不把未知结果当未保存；账户、流水归属、锁/结汇、对应到账和冲回复用同一门禁。

订单合同编辑的来源与连续提交（2026-11-15）：`OrderDetailPage.tsx#OrderContractDialog` 打开时冻结合同治理及商业条目来源；`orderContractSource` 以稳定键序比较当前合同、订单表头与商业条目，不把后台同步的新版本借给旧输入。保存按所核对快照的 `expectedRevision` 发送；同步后的来源变化零请求拦截，未同步由真实409保护，原输入保留。保存后提交审批使用保存回执的版本号，离开订单后不继续自动提交；另一人夹在保存与提交之间修改合同会得到409、不会建立审批记录。确认失败由当前弹窗展示并仅清除同文外壳副本，不影响原请求待核对入口或新页面错误。已用正常业务/主管账号核对两条并发路径、保存后提交竞态、重开及原条款恢复，另有商业条目变化、无关版本刷新、换订单后的后续提交/错误隔离回归。此项不外推到订单基本资料、条目及其他编辑器。

订单基本资料与条目编辑（2026-11-15）：`OrderDetailPage.tsx#saveHeader` 在打开时冻结订单表头、治理与商业条目来源，提交先核对来源再传同快照版本；已批准订单仅维护负责人时仍用 `order.update`，其余既有合同变更仍留待审批，不借本修复改变岗位或审批规则。`OrderLineDialog` 同样冻结整个被保存来源，避免只改英文品名时夹带旧价，或同一草稿里的另一条目变化时把旧来源混入新版本；本地输入保留，缺失版本不发请求，无关记录更新可按当前核对版本保存。两正常岗位已分别复现基本资料旧交期/条目旧单价覆盖，再核同步后零请求、未同步实际409、刷新后重试拦截、重开保存与原字段恢复；已有批准态/退回态、负责人单独维护、分色分码、采购门禁等相关回归保留。基本资料弹窗仅接管同文已确认错误，不隐藏待核对请求或清除其他页面错误。原库存、单据与资金不因草稿保存改变，其他模块仍按独立覆盖账验收。

共享附件关联（2026-11-15）：`fulfillmentKit.tsx#RecordFiles` 的 `onAttach` 只交付本次上传/核对得到的新文件ID，不再夹带打开页面时的旧引用列表。采购、样品、报关、单据、信用证与订单通过 `useRecordAttachment` 从同一已提交视图读取当前记录、合并新增ID并绑定其版本；不能在上传/核对的旧回调里展开整票旧对象。另一岗位新增引用保留、移除的旧引用不被重新挂回，已关联ID不重复写；采购退回态仍可补资料，已提交/锁定等状态由当前来源与原领域门禁拒绝，已上传文件留在待关联状态。组件离开路由或被换成其他记录后不自动关联。全局核对确认本记录已关联后清除旧失败/重试状态。浏览器重开只可全局核对原上传，不据未保存的记录目标自动关联。现有服务端权限、幂等与文件可读边界不变；不可读附件仍只显示数量。

弹窗与新通知（2026-11-15）：`styles/mist/patterns.css` 在对话框打开时隐藏 `.mist-notice-toast` 及其独立外层卡片，避免业务通知截获弹窗底部操作的点击或留下悬空收起按钮；其余操作失败/原请求核对卡片保留。只改变显示层，不关闭、已读或删除通知；弹窗关闭后仍在六秒展示期内的通知可恢复，未读记录始终留在通知中心。原生业务截图有重叠观察，私有真实组件浏览器命中测试复现旧区域点击落到通知，修复后六态落到提交、键盘不进入隐藏通知且核对入口仍可见；正常登录的业务弹窗另验六态和Escape焦点回归，组件命中测试不充作额外业务验收。

合票单证的范围（2026-11-14）：`mistDocumentGeneration.ts#ciSnapshot` 的货物、金额与包装汇总均限定当前订单，`packingTotals(root,s,order.id)` 从本票该订单的条目筛选装箱行；本订单无装箱行时不借用其他订单的件数重量。PL及其他整票单证继续按整票汇总，混合单位分别展示。正常仓储界面已实测同一票两张CI：A四卷净95.46/毛98.46kg、B一卷净43.51/毛44.51kg，PL五卷净138.97/毛142.97kg；重生成草稿后旧PDF及摘要仍可核对，不覆盖历史原件。

申报法定长度（2026-11-14）：`mistCustomsDeclaration.ts#draftCustomsDeclaration` 的长度换算统一调用 `unitConversion.ts#convertLength`，保留模型支持的四位小数，不把法定数量按金额的两位精度处理。110码应为100.584米；成交量110码、每码单价、总价及按装箱净重取得的第二数量分别保留。实测旧100.58米草稿会被来源过期门禁阻止申报；正常重新生成后，页面、商品项Excel及CD草稿PDF均100.584米，原订单、发票、装箱和QC不变。整数计件单位与重量口径沿用既有校验。

费用弹窗错误归属（2026-11-14）：`OrderActualCostPanel.tsx#RegisterExpense` 已在仍挂载的弹窗内显示服务器校验失败时，通过 `onErrorPresented` 让 `PlatformReports` 调用 `runtime/workspace.tsx#dismissError`，仅清除当前身份/公司内同文案的外壳通知，避免“一分钱不平”同时出现两次。待核对请求/创建不清除；跨公司旧回调及离开弹窗后的延迟失败不接管。业务错误、输入、请求身份及服务端校验保持，非其他弹窗全量完成的结论。

- **出运条款与请求的来源（2026-11-17，分支待发布）**：`ShipmentsPage.tsx#shippingContractBasis/shipmentRequestBasis`保留打开表单时的合同、准确条目/生产分支、生产事实及数量占用；保存时比较当前来源并绑定同快照版本，冲突保留输入、重开核对。`repository.ts#shipmentReadKeys`在自动合并过期版本前独立核对读依赖，含来源条目、生产分支、相关出运记录以及整组生产事实/收货条款；同步未到客户端时也返回409，不留成功回执。独立本地正常双设备已验证条款、新请求的数量占用和请求自身的同步拒绝、断同步409、恢复拒绝及重开保存；无关个人待办更新可合并。实际8+4两票只处于准备中，实收12件仍在库，不能据此宣称订舱、放行、出库或起飞已验。

- **装箱编辑来源及手机字段（2026-11-17，分支待发布）**：`ShipmentsPage.tsx#packingSourceBasis`保留打开时的出运、订单/条目、完工分码、同条目各批占用、现有装箱、单证和申报依据；保存绑定同次核对的工作区版本，来源变更时保留输入并要求重开。实际同步后旧重量覆盖已复现再修复，断同步409仍由现有后台同记录冲突保护处理；正常双设备已验证同步0POST、断同步409/恢复后拒绝、无关个人待办合并及另一批新装箱触发旧稿保护。手机表头隐藏时，仅在`data-packing-editor`范围补回输入字段名，沿用Mist字阶和颜色；六浅深/三宽实页核对通过。装箱不等于订舱、出库或实际起飞，商业库存数量及质量门禁仍独立核验。

- **成组船样的实际成员（2026-11-17，分支待发布）**：`SamplesPage.tsx#createSpec`的`sizeQuantities`初始为空，要求操作者明确填写本次实物的尺码和件数；生产分支计划不能自动生成“每码1件”。本地尾批只有M/L时仍预填四码的缺口已在实际新表单及回归中复现，修复后空白继续0POST、明确M1/L1只登记两件。船样绑定准确`shipmentId`和生产来源；QC通过门禁按该组`sizeQuantities`核验，报告版次取本份`qualityRevision`，客户决定/业务继续引用当前报告。两票分别4件16点、2件8点独立实走，原件字节、回执及商业数据保持有证据。箱内抽核记录不增加商业库存；内部回箱用正常移位记录，登记人由实际权限决定、经手人另记。商业发运与样品台账的后续随货退出仍须引用该票实际事实，不能将登记或客户采用当作已出运。

## 3. 权限、岗位与行级范围

订单决定标识（2026-11-14）：通用命令`order.governance.decide`使用`payload.id`指定订单或复合审批事项，待处理轮由领域服务查找；审批接口路径里的`order:roundId`通过服务端映射到该标识，不能把`orderId/roundId`字段直接当作通用命令参数。`mistOrderGovernance.ts#applyOrderGovernanceCommand`在解释短交、超装或取消等标识分支前验证非空字符串，缺失/错误类型以422拒绝；合法请求仍校验本次冻结名单与当前有效审批资格。格式拒绝不产生业务版本、签字或回执，不代表通过权限校验。

默认组织主单（2026-11-15，候选待完整与原生复验）：`approvalRoutingService.ts#resolveOrderMainReviewers` 独立于资金等单人复核路线，读取当前公司的负责人任命、部门缺省系统主管及上级/公司领导集合；保留本就在合格集合里的申请人，不把普通模块写权限或显示岗位名当审批授权。`mist/context.ts` 只在真正主单提交/决定启用，按当前成员/业务域/模块再筛；精确审批、通用命令、当前可决定读模型由服务端主单任务ID传入区分，同命令的取消/超短等不套用。通用命令的多轮决定先取pending对应申请人，不以旧已批轮路由本次变更。显式名单仍沿原明示资格优先，已提交名单和合同快照保留；动态组织移交的来源快照/恢复另见GO-LIVE待验，不以本候选代替。

主单当前资格（2026-11-15，本地验收通过，未发布）：`repository.ts#listReviews` 的待审主单 `canDecide` 同时要求本次冻结名单/模块权限与当前原申请人路由的准确业务域资格；按公司库、原申请人缓存一次当前权威，但面料/成衣分别判断。撤销资格不抹去冻结名单、审批资料或已处理历史；缺订单/申请人不可核验不提供决定，数据库异常正常上报。决定入口原有当前权威复核、资金等特定自审限制不改；合格主单申请人没有通用自审禁令。公司设置的审批资格与模块权限分开，不能因岗位显示名而自动授予；主单事实栏标“提交时审批人”，与当前可决定状态分开。已正常登录实走显式资格后的本人签批、撤销另一候选资格、未授权及跨公司拒绝、多人同实例完成与配置恢复；这不覆盖空名单的默认组织路由，通用DR007自排除/单人回落与D10的主单业务规则仍须单独收口；旧数量变更403只证未授权经办人不可审，不是主单通用自审禁令。资金类特定自审规则须另核其基础/金额/首笔资格，不能拿无资格账号403替代。当前发布与余项见GO-LIVE，回归见 `mist/reviews.test.ts`。

- **权限点**：`server/src/_shared/rolePermissionMatrix.ts#PERMISSION_SCOPES`。命令到权限点的映射在 `mistWorkspace.ts#mistCommandPermission`；财务细分见 `mistFinancePermissions.ts`。
- **岗位配置界面**：`app/runtime/jobPermissions.ts`（`JOB_AREAS`：按模块配 读/写/审批）+ `pages/modules/JobPermissionEditor.tsx`；成员与小组在 `pages/WorkspaceMembers.tsx`、`pages/TeamScopesSection.tsx`（`teamScope.save`）。
- **开发入口（2026-11-09）**：成衣/面料开发、样品及产品档案沿用 `products:write`；开发新建的路由门禁见 `app/routeAccess.ts`，营销线索的客户开发入口见 `pages/modules/MarketPages.tsx#LeadList`。不要用已退役的 `development:write` 决定入口，测试须按具体权限集合核对允许和拒绝，不能只以全权限替身验证。
- **账号引用（2026-11-09）**：解析负责人、经手人或借用人账号的命令，须登记于 `server/src/shared/mistAccounts.ts#MIST_MEMBER_DIRECTORY_COMMANDS`，由 `repository.ts#executeInternal` 在当前事务构建成员目录；预演复用同一路径。样品借出 `fulfillment.samples.move` 也在此列，提交账号 ID 后以服务端姓名落快照，拒绝公司外或停用账号。仓储回归见 `mist/memberCommandAccess.test.ts`，不能仅用带手工目录的领域单测代替真实调用链。
- **行级范围**：`server/src/shared/mistDataScope.ts`。读投影按小组/指定人裁剪；写入用写前目标检查 + 写后差异检查。跨组交接（如内部面料、内部交付）只开放该记录的最小投影（`scopedFabricAccess` 等），不公开隐藏来源订单的商业信息。
- **审批**：不能审批本人提交的单据；审批权限与额度见 `pages/modules/AdminApprovalAuthorities.tsx` 及各领域 `decide` 命令。
- **默认审批策略（2026-11-13核实）**：`mist/context.ts#mistApprovalAuthority` 对主单、采购及加工，在无有效显式名单时按公司组织关系查找当前有资格的部门主管或上级。设置页空名单显示「按组织审批」，不据此宣称提交阻塞，也不保证每位发起人都有可用审批人；提交和决定时仍重载资格、业务域与公司边界。配置并发版本留在请求与存储中，不作为员工界面字段展示。
- **已确认规则**：教学与验证不在共享环境变更账号权限；岗位示例只在本地演示公司演示。

浏览器会话凭据（2026-11-15）：`auth/sessionLifetime.ts#writeSession` 保留登录/续期JSON响应中的完整JWT；HttpOnly Cookie改为仅认证的已签凭据，不携带角色/岗位/权限/部门/业务范围快照，并以空权限和显式标记禁止未加载时回退旧角色默认权限。Core的`createAuthorizationSnapshotGuard`及Mist的`freshMistAuthority`仍须在受保护业务判定前加载当前数据库授权。公司、平台进入公司上下文、权限上限（缺省与空数组不同）、凭据版本、会话ID、原密码登录时间与保持登录方式均保留；响应与Cookie共用同一签发/到期边界，当前设备退出按同一会话族撤销。生产Secure/HttpOnly/SameSite、30天/会话Cookie及90天重新登录规则不变，无用户角色或数据迁移。Cookie中的空权限不代表当前账号无权，不能把原始Cookie载荷当作当前授权。

客户字段权限（2026-11-15，本地候选）：`mistCustomerFieldAuthority.ts` 按有效差异独立要求客户等级的 `relations:admin`、信用额度及正额度币种的 `risk:admin`；普通资料带回未变受保护值可保存，普通业务员可建未评级/零额度客户，零额度币种仍可修改。创建、旧别名、批量、预演与提议共用校验，事务提交前再核被冻结的必要权限；先核对象可维护范围，避免用字段猜值取得他人客户信息。`risk:admin` 已从悬空豁免移入已消费阳性对照，回归为 `mist/customerFieldAuthority.test.ts`、`shared/mistCustomerFieldAuthority.test.ts` 和 `auth/__tests__/danglingScopeConsumption.test.ts`。

部门任命与编辑来源（2026-11-15，本地候选）：`HrOrganization.tsx`→`runtime/organization.ts`→`hr/route.ts`→`organizationService.ts`写既有`Department.headId`，不写账号岗位或单据审批名单。任命同时要求人事写入与账号/岗位管理权限；目标必须为本公司有效启用账号，有员工档案时至少有一份当前在职档案。跨部门任命保留业务入口并显示实际来源部门，模块能力及业务域仍独立校验。人员目录返回`headId/updatedAt`；所有部门编辑携带打开时的`expectedUpdatedAt`，任命另带`expectedHeadId`，服务端同事务条件更新且版本严格递增，旧名称表单不能带回旧业务属性或旧任命。普通人事编辑省略负责人字段；创建、修改、裁撤的审计与任命/属性/人员转移在同一事务，审计失败全部回滚；提交后再刷新既有小组范围缓存。冲突时保留本表单输入和原版本，刷新底层资料供关闭重开使用；读取等待期间不锁住关闭，不给旧输入借用新版本。父抽屉在子编辑期间保留，使用Mist现有栈恢复触发器焦点。负责人变更不会改写既有审批提交名单；待审申请人的调岗/离职恢复另行验收。

主单提交来源（2026-11-15，本地候选）：`approvalRoutingService.ts#requesterSource`优先本公司有效唯一岗位部门，同公司旧全局primary不能覆盖调岗/裁撤后的岗位归属，多归属失败关闭。`mist/context.ts`仅由服务端在提交时产生`orderMainApprovalSources`，`mistOrderGovernance.ts`将其克隆到轮次`approvalSource`；字段为schemaVersion、模式、公司、业务域、申请人和部门快照，客户端载荷不授予来源。`mistOrderApprovalSource.ts`严格解析并由`repository.ts#submittedMainReview`绑定实际轮次/申请人/公司/业务域及冻结审批人。组织来源的旧指派不因改派/申请人变动重新路由，当前成员、模块、业务域上限及显式配置仍优先；显式来源回退时使用原提交部门，不借用决定人的部门。索引授权缓存按来源和冻结名单区分；专用决定、通用命令与读取共用同一归属。旧无来源不反向补造；成员失效保持只读/409，数据库故障不伪装无权。当前审批人可以处理原有效公司合同，不给离职申请人新权限、不自动改业务负责人，人员交接是独立操作。通用主单决定只对实际指派目标合同及条目豁免普通行写范围，普通编辑/其他订单/条目改挂仍受限，资金/数量例外不使用该豁免。部门修改仅在有可见待审且改派时短提示旧主单指派保留。实际原生人员生命周期尚待，已核范围见GO-LIVE。

## 4. 业务真源索引（按业务链）

登录退出（2026-11-13，本地候选）：`auth/currentSessionRevocation.ts`按真实账号和稳定会话标识校验持久撤销记录，主API、独立Mist服务、认证私有入口及Mist事务授权均接续；权限重载保留签发时刻、安全代次与真实会话标识，不以新授权快照掩盖凭据来源；记录覆盖90天绝对会话上限，原始JWT及会话标识不入撤销表。续期、改密和公司切换沿用同一会话，旧格式换发保留可撤销来源；普通鉴权仍拒绝过期凭据，过期原凭据仅可用于撤销其会话。全部退出另换凭据代次，避免同秒旧令牌漏过；私有公司列表同样复核当前账号和退出状态。

公开入口的客户端路由（2026-11-14，本地候选）：`services/publicEntryApi.ts`把已识别的公司/平台/旧开发兼容域名绑定到当前域名的`/api`，认证、业务基座及显式请求端点共同复用，忽略其他域名的环境绝对地址或保存设置。显式相对代理与非公开 Web/Electron 的端点配置保持原语义；服务器域名/Origin、身份和公司权限守卫继续独立生效。公开入口不依靠跨域重试完成登录。

`services/logoutCapabilities.ts`只暂存服务端签发、不能登录或访问业务的退出用途凭据，待确认记录按API地址隔离并跨刷新保留；`authService.ts`清除登录令牌后仍可重试，不把匿名成功响应当成已撤销证明，失败不靠旧Cookie恢复身份。新密码登录可建立新会话；未完成的旧退出记录继续按原用途收口，不借用新账号身份。界面仅在失败时提供“重试退出”，确认所有设备退出后由服务统一清本机状态，不再追加第二次退出请求。

公司人事访问变动（2026-11-14，本地候选）：`hr/companyEmploymentService.ts#recordEmploymentEvent`的停职、复职、离职、解除及返聘，与公司账号管理共用`revokeAllSessions`。会员状态、凭据代次、员工状态、事件及审计在同一事务提交，成功后才清账号状态缓存；失败全部回滚。恢复访问后旧凭据继续失效，须重新密码登录；这是既有账号级撤销，其他公司会话同样须重登，但其会员、岗位与人事记录不变。普通建档/改档和转正不作访问恢复，不重置凭据。

公司小组解散（同上候选）：`hr/companyClient.ts`仅为既有解散事务补入`teamDataGrant.updateMany`，按小组所属部门的公司过滤，撤销本组生效中的旧共享授权；其他公司、既有撤销历史保持。旧授权独立接口及创建、读取、删除仍关闭，不为修复解散放开通用旧数据接口；POST解散和DELETE入口复用同一服务，重复解散409。公司内业务范围仍走当前Mist公司业务入口。

账号入口的错误反馈（2026-11-14，本地候选）：`ChangePassword.tsx#ForcedPasswordChangePage` 与 `AccountAccessPage.tsx` 在工作台外壳出现前直接使用现有 `Banner` 展示错误；此时 `AppInner` 已登记全局错误宿主，但状态卡尚未渲染，不能把错误送入该卡而令用户看不到。工作台内与浮层的既有 `FailureNotice` 行为保持。`OrderDetailPage.tsx#OrderLineDialog` 仅在仍挂载且提交代际相同时接管精确同文的全局失败，并将自己的错误滚入弹窗当前可视区；取消清本地错误，迟到回调不消费新页面错误。宿主条件反例见两页同名测试；没有改动认证、邀请或邮件服务。

财务操作失败与响应式详情（2026-11-14，本地候选）：`FinancePayables.tsx#execute` 仅在当前作用域仍有效、且没有待核对请求时精确接管全局同文错误；本页负责弹窗内反馈或 `usePageFailure`，未知结果仍沿原请求核对。票据错误滚入本弹窗视口。`modules/pageKit.tsx#ListDetail` 的可选 `freezeLayout` 在财务操作期间保持原预览/抽屉布局，防止缩窄时新的底层Drawer盖住现有编辑，也防止放大时撤掉编辑的父抽屉；操作关闭后才应用当前视口，默认调用保持实时响应式。未改变全局浮层样式或优先级，回归见 `FinancePayables.test.tsx`。

本包新增`AuthSessionRevocation`迁移，仅在隔离本地库应用；正式发布须把该受控迁移列入最终授权。回滚包须保留会话撤销层及表结构，不能因回退业务版本而忽略已登记的撤销；统一发布前仍须制作并验证相应回滚包。发布及全局验收状态以GO-LIVE为准。

页面路径相对 `dev-ui-preview/mist-atelier/app/pages/`，规则路径相对 `server/src/shared/`。测试与源码同名 `*.test.ts`。

| 业务阶段 | 页面 | 规则真源 |
|---|---|---|
| 首页待办、审批、通知 | `HomePage.tsx`、`ApprovalsPage.tsx`、`NotificationsPage.tsx` | `mistReview.ts`、`mistTeam.ts`；派生在 `app/runtime/workQueue.ts` |
| 团队周报数量与存档（2026-11-16） | `modules/TeamBoard.tsx#TeamWeekly` | `mistTeam.ts#teamWeekRow` 从已离港条目 `lineId + orderId` 核对订单条目的原单位，按四位数量精度分别累计为 `shippedQuantities`（十进制字符串），不换算或混加件/米/码；团队总票数按可见范围的物理出运 ID 去重，成员行仍计各自参与的票。页面、生成文字、CSV、新存档使用同一分单位结果，`formatTeamShipmentQuantities` 只格式化、不补算。来源单位缺失明确标未记录；旧冻结周报缺少分单位字段时显示未分单位，原报告及存档文字不回填或重算。存档权限、期间、归属和币种口径不变；字段变化的发布/回滚核验保留在 GO-LIVE 最终边界。；归档生成由 `repository.ts#executeInternal` 注入当前账号可信读投影，`mistTeam.ts#archiveWeekly` 留存实际输入来源及字段读权限并绑定公司/工作区/作者/周次。`teamReportAccess.ts#projectTeamReports` 在读取端复核当前权限，正文保持原始冻结；无法证明时本人仅返回不可读存档身份，他人存档省略。恢复访问返回同一原文，旧无证明存档不迁移，只允许当前完整公司输入视图；禁止把新数据增长当作重算旧报告的理由。 |
| 业务日历与跟进 | `CalendarPage.tsx`、`HomePage.tsx` | `mistCrm.ts#scheduleCrmFollowUp` 记录待办 ID；`mistCrmCalendar.ts#currentCrmCalendar` 随待办改期、改派、完成、重开与作废读取，之后再按公司、个人与来源权限裁剪。`mistDataScope.ts#applyDataScope` 的 CRM 来源既识别准确可见商机/跟进 ID，也识别范围内负责客户的主页 ID；共享客户目录或任意 `customerId` 提示不构成其它客户活动的读取授权。2026-11-15 补商机个别负责人日程：客户主页目标本身不足时，`applyDataScope` 仅从唯一的可见跟进和 `crmCalendarTaskLinks` 确认系统待办，再核对客户、标题及跟进原文，保留该准确日程；不据共享客户或借用的指针、歧义来源扩权。私人归属、当前业务可见性、CRM模块权限及完成/作废过滤继续生效，原日程/跟进/待办存储不改写。客户交接后按当前待办负责人展示同一日程，原跟进经办人与底层日历不改写。回归见 `mist/crmCalendarProjection.test.ts`。旧独立记录只有原始字段双方唯一匹配才联动，歧义不合并。 |
| 客户销售额与资金月报 | `modules/PlatformReports.tsx` | `buildCustomerSales` 按生效外部合同及所选业务日筛订单，`mistFinanceReports.ts#monthlyFinanceSummary` 按实际收付款日期分币种；导出使用当前筛选行。 |
| 客户、联系人、CRM | `CustomerPage.tsx`、`CustomerRelations.tsx` | `mistMarket.ts`、`mistCrm.ts`、`mistRelationHold.ts` |
| 供应商与收款账户 | `modules/SuppliersPage.tsx` | `mistMarket.ts`、`mistSupplierStatus.ts` |
| 开发、轮次、样品 | `DevListPage.tsx`、`DevDetailPage.tsx`、`DevRounds.tsx`、`modules/SamplesPage.tsx` | `mistDevelopmentDomain.ts`、`mistDevelopmentRounds.ts`、`mistDevelopmentSamples.ts`、`mistDevelopmentBilling.ts`、`mistSampleSending.ts` |
| 寻样与询价 | `modules/SourcingRequests.tsx` | `mistSourcing.ts` |
| 报价 | `modules/QuotationsPage.tsx`、`QuotationCostingPage.tsx` | `mistMarket.ts`、`mistQuotationCosting.ts`、`mistQuotationDocument.ts`、`mistQuotationLineConversion.ts`、`mistQuotationMarginFloor.ts` |
| 订单、变更、取消、定金 | `OrderDetailPage.tsx`、`OrderTermination.tsx`、`OrderLineFulfillment.tsx` | `mistOrderGovernance.ts`、`mistOrderChangeImpact.ts`、`mistOrderClosure.ts`、`mistOrderFunding.ts`、`mistTradeTerms.ts` |
| 采购合同、收货、退货 | `modules/ProcurementPage.tsx` | `mistFulfillment.ts`（`fulfillment.procurement.*`）、`mistProcurementCurrency.ts`、`mistPurchaseDocument.ts` |
| 结算、票据、付款 | `FinancePayables.tsx`、`FinanceSettlements.tsx`、`FinancePayments.tsx`、`PayableDialog.tsx` | `mistPayables.ts`、`mistAccounts.ts` |
| 产前样、放行、生产 | `ProductionPage.tsx`、`productionGate.ts`、`ProductionSampleNotes.tsx` | `mistProductionSamples.ts`、`mistProductionIntake.ts`、`mistProductionQuantity.ts`、`mistFulfillment.ts`（`fulfillment.production.*`） |

订单生产进度由 `mistWorkspace.ts#recalculate` 调用 `mistProductionQuantity.ts#aggregateProductionProgress`：有效来源分支取采购单位，缺省取对应订单行单位；米/码通过 `unitConversion.ts` 换成可比长度后按数量加权，同单位保留数量加权。不可互换的单位按订单行平均，各行内部的拆分来源仍按可比数量加权，不能直接相加米数、公斤或件数。无有效分支保留原进度，关闭分支不参与；仅计算进度权重，不改合同数量、单位、价格，也不替代订单数量分组显示。2026-11-14 本地多行面料单中间快照已只读复验130.5米完成/110码未完成为56%，原54%为直接相加不同单位的缺陷。
| QC | `modules/QcWorkbenchPage.tsx` | `mistFulfillment.ts`（`fulfillment.qc.*`） |
| 内部面料、发料、回交、内部交付 | `InternalFabricPanel.tsx`、`MaterialDeliveryPanel.tsx`、`InternalDeliveryPanel.tsx`、`modules/InventoryPage.tsx` | `mistInternalFabric.ts`、`mistInternalDelivery.ts` |
| 库存、隔离、退供、报废 | `modules/InventoryPage.tsx` | `mistFulfillment.ts`（`fulfillment.inventory.*`）、`mistPayables.ts`（处置财务核对） |
| 装箱、单据、报关、出运 | `modules/ShipmentsPage.tsx`、`PackingAssortmentDialog.tsx`、`modules/DocumentCenterPage.tsx`、`modules/CustomsPage.tsx` | `mistFulfillment.ts`（`shipments/documents/customs`）、`mistPackingBreakdown.ts`、`mistCustomsDeclaration.ts` |
| 信用证与交单 | `modules/LetterOfCredits.tsx` | `mistLetterOfCredit.ts` |
| 应收、收汇、结汇、汇率 | `FinancePage.tsx`、`FinanceWorkspace.tsx`、`modules/InvoicePage.tsx` | `mistWorkspace.ts`（`finance.*`）、`mistFxRates.ts`、`mistCustomerStatement.ts`、`mistOpeningBalance.ts` |
| 出口退税 | `modules/RebatePanel.tsx` | `mistExportRebate.ts` |
| 成本与利润 | `modules/CostPage.tsx`、`OrderActualCostPanel.tsx`、`modules/PricingPage.tsx` | `mistOrderCost.ts`、`mistPricingParams.ts`、`mistPlatform.ts` |
| 索赔与追偿 | `modules/ClaimCoordination.tsx`、`ClaimRepairWork.tsx`、`ClaimReplacementWork.tsx` | `mistClaimReview.ts`、`mistClaimCoordination.ts`、`mistClaimInventory.ts`、`mistClaimReplacement.ts`、`mistClaimRecoveryReceipts.ts`、`mistCreditDocuments.ts` |
| 邮箱 | `modules/EmailsPage.tsx` | `mistEmail.ts`；服务端收发 `server/src/mist/mail/` |
| 公司、成员、交接 | `SettingsPage.tsx`、`WorkspaceMembers.tsx`、`MemberHandover.tsx` | `mistCompanyIdentity.ts`、`mistTeamScope.ts`、`mistHandover.ts` |

到账、核销与结汇（2026-11-14）：`mistWorkspace.ts#finance.fx.settle`将原币账户卖出额和本币账户实际入账额写入`fxRecords`，`mistBankAccountBalances`计算两端划转；不改期初余额，不新增客户到账。`FinanceBankAccounts.tsx#ReceiptLinksField`及服务端`settlementLinks`以到账原额减已对应结汇额计算可分配额，与发票核销后的`remaining`分开。`mistFxRates.ts#fxOrderActual`通过准确到账/核销归属计算订单已收已结汇收入，未对应的结汇不猜配到订单；`mistOrderCost.ts#orderActualCost`分别保留实际结汇、月末暂估和报价预计口径。原币应收结清不代表已结汇；缺报价汇率不生成预计收入或毛利。结汇原单号重复、账户币种一致、原币余额不足或到账被超额对应均拒绝且不改账。

供应商短交在手汇总（2026-11-15）：`SuppliersPage.tsx#supplierPerformance`只以当前`payables.settlements`中同采购的`confirmed && final`结束后续供货，待确认/退回/取消/冲回不结束；原合同数量和收货记录不改。短交合同从在手移至独立短交结案记录，保留实到/合同数量及采购回程，不混进按足量到货计算的已完成/准交KPI。评级仍由`suppliers:admin`办理、按事实填周期与依据、追加保留历史，不据补救动作自动升档。

管理核算中的贷项与汇率（2026-11-15）：`mistOrderCost.ts#orderActualCost`在贷项使净销售额低于历史已结汇到账时，将已实现收入限制到净销售额并保留准确到账的加权结汇比例；`includedCredits`显示原收入折减来源，不把已含收入的贷项或其退款再次计为费用。工厂补偿按实际到账归集为收入，不同时冲减采购。银行费等外币成本没有独立本币结算来源时，`fxRateFor`仍用所选月份及以前的月末汇率并保留暂估；不能借用某笔客户结汇汇率冒充该成本的实际折算。三种口径是订单管理核算，不替代法定银行会计。

报关PDF取数（2026-11-14）：`mistDocumentGeneration.ts#shipmentDocContent`生成CD时优先采用本票`fulfillment.customs.items`已保存的品名、申报要素、法定第一/第二数量；未建立商品项时仍提供当前归类的待核对预览。`documentGenerationBlocker`沿用`mistCustomsDeclaration.ts#customsItemsStale`：商品项已有而数量、单价、净毛重或件数与当前来源不符时，先重新生成并核对商品项，禁止混用旧项目和新合计。人工调整的原自动值仍用于过期比较，不会被误报为过期。快照、PDF及单据正文共用同一已核对数据，重新生成保留旧文件及摘要，不迁移或覆盖历史原件。

快件路径边界（2026-11-15）：`CustomsPage.tsx#createSpec` 的 `channel:express` 选项只称“快件 / 邮寄”；`mistFulfillment.ts#FulfillmentCustoms.channel` 区分系统登记路径，不代表免于海关申报或随附单证。[海关快件办事指南](https://online.customs.gov.cn/static/pages/guides/000629017002/000629017002.html)列有按快件类别提交的报关单及其他材料，不能把运单替代本系统普通报关单编号的录入口径写成普遍免申报结论。本次只纠正文案和类型注释，申报、放行、权限及离港门禁不变。

免费补发CI（2026-11-15）：`mistDocumentGeneration.ts#ciSnapshot`对`order.replacementSource`增加中英文货值用途，明确免费补发、无需付款及仅供报关估值；申报单价仍来自`mistClaimReplacement.ts#replacementDeclaredUnitPrice`的独立核对，绝不取合同零价充作申报价，也不把该值当客户应收。普通销售CI不带此说明。事实写入同一生成快照，后续生成保留旧快照/文件；新模板不改已生成或已签发原件。采用[DHL无收款货物单证指引](https://www.dhl.com/fr-en/home/freight/help-center-for-european-road-and-rail/faqs-for-european-road-freight.html)所区分的货值用途，不据此认定税费豁免。

CompanySeals preview (2026-11-14): `modules/CompanySeals.tsx#SealImage` waits for workspace loading to finish before calling the company-bound `readFile`; the preview is keyed by the exact reader and file ID. Loading, file visibility or reader changes hide the old blob immediately and dispose its URL; the ready reader retries the same file. Server authorization and the workspace source guard remain authoritative.

余料入库码单（2026-11-14）：`mistStockOperations.ts#applyStockOperation`的`fulfillment.stock.receiveOther`沿采购收货的既有可选重量规则，保存每卷`weightKg`并在改库存前校验有限正数/四位小数，省略仍兼容。其他入库保留来源类型、原供料订单条目、来源单号和依据，只记实物库存/流水，不形成采购或资金。`InventoryPage.tsx`的其他入库详情标题取`otherReceipt.source`，不套用缺失采购的错误提示；码单表沿既有公斤列回读。原库存出库交回仍走准确`issueId`退回，保留原量和接收历史。

命令全集以生成目录 `server/src/mist/agentCommandCatalog.ts` 为准（由 `scripts/gen-mist-command-catalog.mjs` 从上述 `server/src/shared/*.ts` 生成，当前 313 条；`agentCommandCatalogGuard.test.ts` 守住声明、处理分支与权限映射不漂移）。

报价成本口径（2026-11-13）：`mistMarket.ts#quotationProductCost/sourceLine` 仅在档案与报价的币种、计价单位均一致且成本为正时采用档案成本；不把每码、每米、每公斤或每件成本直接互用，也不隐式折汇。`MarketPages.tsx#QuotationEditor` 同步使用该规则，匹配的档案成本只读，改变币种或单位后清掉沿用成本。人工参考成本保持 `unverified` 并进入业务审批；需要结构化换算及依据时沿既有条目专业核算办理。新保存规则不回写旧报价、批准记录或正式单据。

订单复合审批签字读取（2026-11-17，候选待完整验证及本地应用）：`mistSignatures.ts#decisionSignatureVisible/orderDecisionSourceVisible`从当前模块权限及RLS投影确认真实父订单和准确子记录，分别识别取消申请、条目结案及超量请求；不以订单ID前缀、姓名或客户端文件ID放行。`projectSeals`保留合法签字引用后，`visibleFiles`才沿同一业务来源返回私有SVG；当前岗位撤权或业务不可见仍拒绝，原签字人本人规则保持。`mistSignatureSource.test.ts`与真实PG的`orderSignatureScope.pg.test.ts`覆盖准确来源、伪造后缀/父子错配、同名他人、跨公司和旧令牌撤权。

订单审批金额（2026-11-13）：`mistOrderGovernance.ts#getOrderGovernanceReviews/reviewAmount` 从本轮冻结快照逐条计算金额并按分相加，主单和变更均显示该轮合同总额，不读取当前主单缓存金额或后续草稿。内部未定价显示「未定价」，损坏历史金额显示「金额待核对」，补发单仍按无需客户收款呈现。新增字段只在读取审批时派生，不改审批、签字或经营历史。

成衣成品采购（2026-11-13）：`mistInternalFabric.ts#garmentFinishedPurchaseProblem` 要求与订单条目同单位且合同数量为整数；`mistFulfillment.ts` 在保存和提交/批准/发出/确认/收货的合同重查，以及变更提出/批准时共用该规则。实际物理流转另由`garmentDeliveryQuantityProblem`约束成衣成品和成衣加工交付的实收、拒收、收货后转拒收及退换数量；`ProcurementPage.tsx`提交前共用校验，服务端在累计量、库存和退换记录修改前重查，失败不留部分写入。材料不套用此限制，面料仍支持实际小数数量，不自动换算或改写历史。对应`mistGarmentReceiptQuantities.test.ts`覆盖错误拒绝/状态不变及整件、面料小数正例；浏览器实走198件接收/2件拒收→1件转拒收→3件退换→3件补货，最终实收与库存均200件，拒收补货历史保留。

## 5. 跨模块交接（主线）

面料分配去向标识（2026-11-14）：`mistDataScope.ts#scopedFabricDestinations`仅对当前行级协作范围内的内部面料供给行，按有效、来源/目标父行匹配的分配派生`allocationId/orderCode/lineStyle/lineName`。`repository.ts#view`在当前`orders:read`及委托上限内放入`MistWorkspaceEnvelope.scopedFabricDestinations`，不写公司业务状态，不下发成衣金额、客户、条款或附件，不让成衣整单变为可读/可写。`InternalFabricPanel.tsx`用该标识显示准确去向；成衣记录本来不可见时不提供打开动作。`teamView.tsx#teamViewFabricDestinations`随所选小组保留源行及有效分配过滤，切换为空视角不残留其他标识。角色撤权、只读来源不继承旁支、取消/不匹配分配、私有附件与跨改成衣拒绝由共享函数/仓储/页面回归覆盖；本次工作区读回修复不代替后续Agent业务读取验收。

内部预算与分色输入（2026-11-14）：`OrderDetailPage.tsx#OrderLineDialog`按当前拟议合同或有效合同用途显示“预算单价”或“销售单价”，可访问名称与显示一致；字段及计算不变。`OrderBreakdownEditor.tsx`的面料根节点复用现有`mist-breakdown`输入收缩规则，使颜色、数量、单位及移除按钮在窄屏仍处于同一容器内，不改变分色数据或成衣分码表的横向滚动规则。390浅/深、1180深及单/双颜色行已真实复验，取消编辑不产生业务命令；不把本局部验证当作全站窄屏通过。

开发发票范围（2026-11-14）：`mistDataScope.ts#scopedVisibility`按`invoice.devId`追溯准确开发案；该类发票没有销售订单，不能仅靠`orderId`。范围用于读投影与写后校验，归档不切断开发费用/收费/财务交接；同客户其他开发案不因此共享，上游只读关联仍不能新建或修改票据。模块操作权限、财务应收确认和附件引用权限继续独立校验。`dataScopeMatrix.test.ts`覆盖业务开票/财务退回后重开与同客越界拒绝，`mistDataScope.test.ts`覆盖只读上游。

无订单应收的客户余额（2026-11-14）：`mistOrderFunding.ts#receiptFundingUse/customerFundingTotals`将开发、样品、期初及跨币种核销按可确认的发票客户归集，以到账原币占用该客户的一般余额；指定订单预留仍独立占用，其他客户余额不重叠，客户身份未知只可使用真正空闲资金。`orderFundingReconciliationLimit`与`customerReceiptUnappliedMinor`共用此口径，避免核销后继续把同一预收列作未核销余额；冲回后按原归属恢复，不修改银行到账或归属历史。跨币种使用`mistAllocationReceiptMinor`，不把发票币种金额当作到账金额。单位及快照回归见`mistOrderFunding.test.ts`、`mistCustomerStatementFunding.test.ts`；实际浏览器链与完整验证另记GO-LIVE。

面料实测（2026-11-14，分支待发布）：`fulfillment.qc.report`与`development.recordQc`共用`mistQcInspection.ts#normalizeFabricQcMeasurements`，按项目/有限非负数/原单位保留最多200行，不自动以偏差裁决。工作台的`fabricMeasurements`适用于面料域的开发、先锋样、生产/来料/巡检及库存复检；只有开发版本来源才同步该准确版本的QC，其余实物报告不改开发、主单目标或采购规格。当前专业认领人、任务域、已处置来料及生产放行门禁继续独立校验；成衣域拒绝面料实测，AQL/四分制路径不改。前端`QcWorkbenchPage.tsx`对面料统一使用已有原单位编辑/回读表，`fabricQcFacts.ts`与开发页共用输入校验；历史测量记录不迁移或重写。相关契约回归见`mistDevelopmentQcTasks.test.ts`、`mistFabricBranch.test.ts`及页面测试，真实返样/QC/业务接续证据另记GO-LIVE。

来料计量与已处置入口（2026-11-14，分支待发布）：`QcWorkbenchPage.tsx#qcSamplingUnit`优先取准确来料任务的`incoming.unit`，再取对应订单条目单位；`QcSampling.tsx#AqlCard`与报告卡片共用该单位，不用成衣主单的“件”覆盖辅料“套”或外箱“个”。仅改变显示，不换算数量、不修改AQL数据或重写历史报告。来料已经`releasedAt`时，工作台禁用追加报告，提前对齐`mistFulfillment.ts#fulfillment.qc.report`既有的已处置约束；仓库解除待检仍由`fulfillment.qc.incoming.close`办理。来料报告通过不会自动解锁、发料或点收，发料沿`materialDelivery`关联准确加工分支与接收人。相关界面回归覆盖原单位录入/提交/回读、成衣件数默认及已放行/拒收批次锁定，实际走查范围见GO-LIVE。

QC质量决定与工厂费用（2026-11-14，分支待发布）：`mistQcDisposition.ts#currentQcDisposition`在准确当前报告内优先取最近的返工/让步决定，仅有费用记录时才回落到扣款；财务追加记录不能替代质量决定或遮住其审批。`fulfillment.qc.dispose`允许两类记录按任意先后顺序追加，已批准让步的原NOK报告仍可登记工厂费用，原报告/审批/业务继续不变。质量方案仍互斥、扣款单独不能放行、新报告不继承旧让步、负责人/有效审批资格和禁止自批、最终结算后改走索赔的约束保留。`QcDispositionPanel`在待批/已批准让步下保留追加费用入口；`openQcChargebacks`仍仅把未携带费用传入结算的争议栏，不改结算原金额或自动实付。组合回归覆盖两种顺序、返工与让步、审批前后、过期报告、准确门禁及结算携带一次；浏览器和完整验证状态见GO-LIVE。

结算价款折让与净额（2026-11-14，候选656e4ab4完整验证通过）：`SupplierSettlement.amount`保留原数量/单价结算额，只有财务在`payable.settlement.confirm`明确填写`deductionAmount`、复核意见、`deductionFileIds`并当场签字，才形成价款折让。金额不得超过原额及登记争议合计，缺文件/意见不通过；未填时为0，旧确认不回写。此字段用于价款折让后的开票净额，单独费用补偿或追偿抵款保持原票沿原流程。`settlementNetMinor`统一关联票额上限、分票预付抵扣尾差、未到票先付上限及净应付，`payableSources`及付款计划预算扣除已确认折让；`mistOrderCost.ts#orderActualCost`按该净额估算未到票，不残留折让额暂估，也不重复产生索赔扣款。原票已高于新净额时先核对更正，不静默改票；冲回确认保留原签认、原件和金额历史，先处理票据/资金事实的守卫不变。文件引用继续走同公司/当前可读及敏感原件限制，命令目录已同步新可选字段，Agent仍受本人确认和手写签字约束。 `publicWorkspace`只在响应声明`supportsSignedSettlementAllowance`；财务确认界面仅在服务明确支持时允许填写、提交正数折让，已填金额遇服务降级时停止确认并保留输入。前后端须配套更新；已落库的折让存在后，兼容回滚必须保留净额开票、预付、付款上限和成本计算，不能回退为忽略该金额的旧服务，也不能恢复整库覆盖新增业务。

资金档级升级（2026-11-14，当前候选待全量）：`mist/context.ts#mistApprovalAuthority`先保留合格部门主管及原领导路由；客诉专用ADMIN路由未返回合格人时，仅从服务端给出的本公司业务候选中按当前资金审批权和档级权限筛选，再走既有部门/上级/管理人路由，使持有该档权限的公司总经理不因SUPER身份漏选。候选、在职资格、当前授权、禁止自批和决定时按原申请人重建均保留；不改岗位、不按显示名称授予资格、不放宽客诉ADMIN规则。

出运条款回程（2026-11-13）：`ShipmentsPage.tsx#ShipmentEditor/ShipmentEditorDraft`在就地核对合同条款前保存完整本机草稿，返回时恢复来源行、数量、工厂确认日及运输字段；保存/取消均不丢输入，恢复不重复按合同覆盖运输草稿，之后主动更换来源仍重新预填合同。`useRouteDraft`绑定账号与工作区，草稿不写成正式出运；真实出运仍由用户确认请求。

生成单据分页（2026-11-13）：`server/src/templates/generatedDocument.ts#renderGeneratedDocumentHtml`保留跨页重复表头，整票合计仅随最后一行打印，不使用浏览器默认的重复表尾。仅修打印样式；快照、数量金额、归档与签发规则不变。已生成原件不会自动替换；草稿从单据中心重新生成，旧PDF及摘要仍在生成历史中保留。

报关数量（2026-11-13）：`mistCustomsDeclaration.ts#customsQuantityProblem/customsQuantityStep`按每个实际法定单位校验，件、套、条、双、个须为安全整数；第一、第二单位同样约束。米、千克等连续数量保留四位小数，不能舍入成0后保存。生成商品项和手工调整均校验；`CustomsDeclarationPanel.tsx#adjustItemSpec`使用同一规则在界面保存前阻止错误输入，保留原有调整依据与历史，不改成交数量、价格或库存。

应收台账分项（2026-11-13）：`InvoicePage.tsx#invoiceFinancialFacts/exportRows`分别列到账核销、贷项抵扣、银行扣费、核销调整、未收和待核对差额；按票据原币勾稽，不跨币种合计。核销采用`mistInvoiceWriteoffMinor`的有效记录，扣费与核销冲回后不再计入，真实未解释差额保留，不倒填余额或虚构现金。页面与CSV共用该读模型。客户对账单使用独立的`mistCustomerStatement.ts`快照及`templates/customerStatement.ts`：v2新增有效银行扣费/核销调整，打印为对应票据下的金额行，未收继续取正式台账；v1历史字段可缺省、归档原件不重写。不得把这些账务调整当作实际现金。对账单待核销额复用`mistOrderFunding.ts#customerReceiptUnappliedMinor`的资金预留与核销重叠规则：明确客户/订单归属优先，仅真实未预留部分允许付款方同名回落，已核销金额不重复计入；币种分别统计，不自动核销或更改现金。`canGenerateScopedStatement`同时检查异名归属到账来源，局部投影的可见性探测可保守回落，正式快照仍需完整来源。收款信息只取未销户的对应币种银行账户，抬头SWIFT仅在银行/账号均匹配时复用，未知币种/银行信息不猜测；收款块整块分页。回归`mistCustomerStatementFunding.test.ts`覆盖归属优先、部分核销、客户余额/订单预留、多币种、跨币种、范围和账户信息；单据原件与历史快照不回写。仍须继续多单及跨币种真实浏览器核销验收，不能据单据修复宣告全部财务场景通过。 历史卡片`CustomerStatements.tsx`按时间/序号排序，更多/收起逐批展示已授权记录，公司/客户/账号切换重置展开；完整单据与部分摘要分别保留原权限，不因展开生成或重写原件。固定业务时钟下用序号保持新单在前；历史控制保留DOM以维持键盘焦点。

离港表单恢复（2026-11-13）：`ShipmentDepartureDialog.tsx`依据当前工作区的授权快照核实来源；已出运、取消、不可见、仅部分可见或切换公司时撤下旧表单，不能继续用打开时的旧对象提交。未知网络结果显示“待核对”，原请求仍走既有核对入口；不把其他对象的回执当成本票成功。库存扣减由同一离港事务及幂等回执保护，关闭表单不新增写入。相关回归已覆盖，完整丢回执场景须在新版本的下一票真实模拟出运重演。

报价批准 → 正式报价单发出 → 客户接受 → 需求方认可开发样 → 转订单 → 补齐条款、选择条目履约模式（成衣全包 / 自供料加工 / 内部业务）→ 主管批准 → 交接后勤 → 采购合同审批、发出、供应商确认 →（定金到账归属）→ 收货 / 内部发料点收 → 产前样确认 → 放行开产 → 生产 QC → 完工 → 装箱、单据、报关 → 离港 → 应收确认 → 收汇核销 → 结汇 → 退税；采购侧：收货 → 结算 → 财务复核 → 票据 → 余款付款 → 短交 / 最终结算。

- 交接靠状态派生的待办推动，不靠消息：例如订单批准后首页出现「待交接后勤」（`workQueue.ts` 的 `order-handoff` 提醒，已有出运的订单不再提醒）。
- 各环节的岗位、开始条件、完成标准和退回路径写在员工 SOP（课程 `sop` 字段与 `wiki/pages/`），覆盖情况见第 7 节矩阵。

实物样品分组（2026-11-14，分支待发布）：`SamplesPage.tsx#SampleDetail`保留面料按档案汇总，逐份显示样品编号/登记时间、备注和动作。编辑、附件上传及QC始终传该份实物的`id`，不能让分组`primary`承接所有实物操作；附件区按编号分开，编辑使用现有文件控件更正引用，不自动修改其他实物或旧QC报告。后台仍以`fulfillment.samples.edit`校验当前来源与权限；形态/尺码/颜色变更按原规则使该实物需要复验。回归见`SamplesPage.test.tsx`同款双米样、准确上传/编辑与只读反例；操作见[样品送检SOP](../wiki/pages/52-产前样送检与确认.md)。

## 6. AI 与 Agent 能力边界（2026-10-31 建档，2026-12-10 同步）

| 能力 | 当前实现 | 已验证范围 | 未完成 |
|---|---|---|---|
| 平台 AI「小竹 · 统一入口」 | 顶栏「问小竹」只读抽屉（`POST /workspaces/:id/assistant` → `mist/assistant.ts`）与左侧完整版「小竹」（`pages/XiaozhuPage.tsx`，统一承载对话、后台平台任务与自动规则）；均使用仓储校验后的权限与行级访问投影，不以库创建人代替权限判断 | 多岗位实机核验（GM / 受限业务员 / QC）：数据隔离、财务派生余额（AP 已付/扣款/未付、BR 收款核销）、H2 采购单价服务端与 MCP 掩码、日程创建与高风险拒绝均已覆盖；发布以 GO-LIVE 与固定提交为准 | 更多复杂跨模块长任务及真实员工验收 |
| 报价成本 AI 审阅 | `POST /workspaces/:id/quotation-cost-advisor` → `mist/quoteCostAdvisor.ts`，使用 `quote-review` 模型档位；成本/价格公式仍由服务器计算，模型仅给依据、风险、问题与待审策略 | 当前调用链已接入平台模型，单元验证使用替身网络；共享问答执行层的所有者判断须一并复核 | 各岗位真实界面与实际模型完整验收；不得把建议写成审批或客户接受 |
| 平台模型与固定流程 | `ai/platformProviders.ts`、`ai/codexSubscription.ts`、`ai/llmProviders.ts`；平台管理员配置API/订阅、排序回退，个人订阅不参与平台AI | `platformModel.ts` 的 `summary` / `reconciliation` 是模型档位配置 | 档位名称本身不代表业务流程已接线；主动邮件整理已接入summary（6.1.3），自动汇总与财务对账仍须逐项核验 |
| 桌面工作助手（已合并入统一「小竹」） | 旧独立页 `WorkAssistantPage.tsx` 已退役合并至 `XiaozhuPage.tsx`；Electron 侧 `electron/assistant/`（`host.ts`、`harness.ts`、`bambookTools.ts`）与页面共用本人会话续签短期委托（`useAssistantDelegation.ts`）与同一读目录 | — | 原生桌面打包后的完整模型操作链仍须验收 |
| 外部 MCP / 本地 Agent API | `POST /api/mist/mcp`（`server/src/mist/agentMcp.ts`）；**13 个标准工具**（任务专用连接 **12 个工具**）、**58 类读取对象**（含质检、库存、报关、装箱、商机及应付扣款/冲回，财务对象附带派生余额）、**413 条类型化命令**；契约见 [`work-assistant-plan.md` §14](mist-atelier/work-assistant-plan.md)。支持登记的短期委托头 `x-bambook-delegation` 和长期密钥头 `x-bambook-agent-key`，不可混用 | 官方客户端2.4.0在独立模拟环境完成业务提议、真人确认、结果/审计回读及凭据轮换、撤销、重启拒绝；2026-12-10 补齐 H2 采购单价 4 处 API/MCP/附件/审计掩码、`review.escalate` 非管理员主管提级与 AP/AR 派生余额；不代表所有客户端或公网写入均已验收 | 更多客户端、业务分支及跨日长值守 |
| 委托身份 | 本人短期连接登记于 `mist/agentConnections.ts`；2小时v2凭据绑定账号、公司、工作区、签发权限上限。桌面签发入口须提供工作区与稳定连接编号，旧v1 HTTP授权拒绝 | 续签轮换、撤销持久化、权限不扩大及密码/全设备退出约束已核验 | 原生桌面打包后的完整模型操作链仍须验收 |
| 敏感操作人工确认 | `agentMcp.ts#agentCommandSensitivity`：只有 `mistAgentProposals.ts#agentCommandRisk` 为低风险、且不属于资金/账务、人员权限、收款账户、对外发送及 confirm/approve/decide/void/reverse/cancel… 类动词的命令可由可办理委托直接执行；中风险、高风险及未登记命令一律先预演，再记为 Agent 提议，本人确认（高风险须复验登录密码）后执行；`email.server.*`、`agent.*`、`files.add` 禁止 Agent 直接调用 | 同上 | — |
| Agent 提议 | `server/src/shared/mistAgentProposals.ts`；首页显示“Agent 提议 · 待确认”，`pages/AgentProposalDialog.tsx` 由本人确认或拒绝 | 同上 | — |
| Agent 审计 | 落盘：`server/src/mist/agentAudit.ts` + `repository.ts#executeInternal`，与原请求同事务写内部审计回执 `mist-revision:agent-audit:<requestId>`，脱敏。查询（#574）：`agentAuditRead.ts` 按本人/公司审计权限及当前岗位、行级范围裁剪；REST `GET /workspaces/:id/agent-audits[/:requestId]`；MCP工具 `bambook_audit`；账号页「Agent操作记录」`pages/AgentAuditHistory.tsx` | 实施 Agent 在独立本地真实界面切财务/业务员核验本人、公司记录、原始填写与原单回程 | #574 已发布（运行提交 a9a78ee8）。不覆盖所有普通人工写入；历史不倒填 |
| 员工自助连接 | 我的账号 → Agent连接；创建、复制配置、续签、撤销本人连接（`pages/AgentConnections.tsx`） | #578已修复并发布，独立真实界面及官方客户端完整生命周期通过；#577错误版本保持禁发 | 更多实际客户端与原生桌面验收 |
| 长期Agent服务身份 | 公司管理 → Agent服务，由管理员配置在职责任人；我的账号 → 长期Agent，由责任人本人签发90天密钥。实现：`mist/agentIdentities.ts`、`pages/AgentIdentities.tsx` | #580已发布；权限取签发上限与责任人当前授权交集。换人/改模式/停用使旧密钥失效；轮换、撤销与密码/全设备退出约束已核验。敏感提议交真实责任人确认，服务身份单独留痕 | 该身份不等于已经启动值守进程；不继承或扩大真人权限 |
| 持久任务与长值守 | 任务专用HTTP MCP连接、持久检查点、短执行租约、人工等待、暂停/恢复/停止及限额，见6.3 | 独立真实Mist界面及官方客户端完成邮件读回、确认归档、重连和停止；当前源码，发布见GO-LIVE | 平台执行及现有限额见6.4，本人界面提醒见6.5；周期关注、系统推送和长期运行验收仍待 |
| 文件类操作 | 须上传原件的票据（如增值税专票）Agent 不能上传，预演即被拒 | 同上 | — |
| 公司管理（不经 Agent） | 账号、岗位与权限、部门、小组、员工档案、审批资格人、Agent 服务身份走 `/admin/*`、`/hr/*`、`/agent-identities` REST，不在命令目录，Agent 无法读写；须公司管理员本人在页面办理（[work-assistant-plan.md §14](mist-atelier/work-assistant-plan.md)） | 设计如此 | — |

### 6.0.1 普通提议的当前可见性

订单起草确认（2026-11-15，本地候选）：`AgentProposalDialog.tsx#proposalFieldChanges/orderSourceMissing`对`order.create`按当前可见客户、公司成员、附件、产品及开发/报价来源解析业务名称，合同和分色规格使用业务字段，图像装饰token不展示。金额使用同一`orderAmounts`逐行取分后汇总，标明币种；中风险多条目同样完整展示至200项，超限不能确认，引用消失时短提示并禁确认。此为人工复核显示门禁，服务端仍独立校验权限、成员、版本与业务来源；不替代主单审批或签字。对应弹窗测试包含准确金额/规格、四类来源消失及中风险长内容。

- **询价原件与回程（2026-11-14，分支待发布）**：`SourcingRequests.tsx`将报价/谢绝的原件交给现有文件上传与`rfq.quote.fileIds`，当前与历史答复分别显示只读附件；`mistSourcing.ts`对两类答复共用文件存在校验，缺失引用不能覆盖旧答复。`ModuleEditorPage`沿用对话框的`ModuleFilesInput`，复核页显示授权文件名。`AgentProposalDialog`将询价、供应商、准确报价及附件引用解析为当前可读对象，报价/定标来源缺失时禁止确认；服务端权限与业务门禁继续独立复核。`agentRead.ts`为RFQ链接添加`section=rfq`，`ProcurementPage/RfqLedger`按当前授权数据恢复准确板块和详情，也识别旧版通用采购链接；不因路由ID授予读取权。

- `repository.ts#view` 不只按ownerId返回普通提议，还复用`agentAuditRead.ts#readableCommand`的模块读取边界，并通过`agentTaskVisibility.ts#knownCommandSourcesVisible`核对当前已存在的业务引用。索引来源是权威业务集合，提议载荷、快照及另一集合的同名ID不授予来源可见性。公司银行账户、邮件草稿/发送记录及整单/部分财务记录同样受控；只有部分明细时不返回旧完整提议的整单内容。
- 无法再查看来源时，返回最小编号/经办人/时间/状态与unavailable标记；原命令、摘要及可能含商业资料的备注不回传。本人仍可拒绝。`member.groups.set`复用现行公司维护权限（公司库users:write，非公司库所有者），不虚构users:read或以公司库创建人替代当前管理员。确认的初查与实际提交事务都重新校验，避免页面看过后权限收回仍能提交。任务提议继续使用6.3的冻结来源与部分覆盖，不用普通提议的保守整单判断取代精确任务来源。
- 当前边界核验为普通提议的模块、已存在引用和当前行级范围；不把未知自由文字当作新的业务来源证明，也不宣称旧普通提议拥有任务连接的完整读取溯源。测试入口`mist/agentProposalVisibility.test.ts`覆盖跨组、跨集合重名ID、读取权收回、提交事务中的权限变化、安全拒绝、合法新建及公司银行信息。员工步骤见[Agent连接与提议确认SOP](../wiki/sop/agent-connections.md)。

信用提议与错误归属（2026-11-15，本地候选）：`mistAgentProposals.ts#effectiveAgentCommandRisk` 对实际授信变动使用既有高风险本人密码复验；普通资料含未变额度仍为中风险，决定时把实际风险留档，后续额度修改不改写已确认/拒绝的风险历史。非低风险 Agent 命令不能绕过提议直接进入仓储执行。`AgentProposalDialog` 的确定拒绝仅由当前公司/本人/提议的弹窗接管；首页与小竹传入 `dismissError`，服务方仍以同步原请求状态及精确同文做最终校验。未知结果保留原请求核对，弹窗禁止再次确认/拒绝；迟到回调不改另一提议或公司。回归见该弹窗同名测试；本地第二条真实MCP链已实走：授信提议本人错密码拒绝/正确密码单次执行、含未变额度的普通资料中风险拒绝、两请求原回执重放、四段关联审计及界面撤销后SDK401；全部通过物理本机运输，未调用平台模型。实际原始业务保存与当前发布状态仍以 GO-LIVE 为准。

### 6.1 当前 Mist 邮箱边界

| 能力 | 当前实现与真源 | 尚缺的闭环 |
|---|---|---|
| 真实收发 | `mist/mail/service.ts`、`transport.ts`：IMAP增量收信、SMTP发信、附件、已发送副本；`credentials.ts`私有保存授权码/密码。页面：`modules/EmailsPage.tsx` | 本次未发送真实客户邮件；真实账号与实际投递须单独验收。示例邮箱不能发真实邮件 |
| 发送确认与恢复 | 新信、回复、转发先核对；区分服务器接受、明确失败、不确定、部分拒收；同一发送请求幂等，不确定不自动重发 | SMTP接受不等于收件人已读或最终送达；外部退信、实际网络异常仍须按真实服务验收 |
| 自动收信 | `mail/receiverRegistry.ts`持久登记、`receiverWorker.ts`后台执行；邮箱接入人本人显式开启，离页/关闭浏览器不停止，正常约5分钟检查；重启续跑、停止与过期租约隔离 | #585首次交付，当前运行版本以GO-LIVE最新记录为准；独立本地TLS协议服务与真实界面验证离页收件、重启补收、关闭和手动同步；真实客户邮箱、长期运行与更多服务商仍须专项验收 |
| 邮件状态 | `email.flag` / `email.move`同事务登记受保护同步意图，后台处理原邮箱标记及安全移动，回读已有UID状态；`email.state.retry`可重试或以原邮箱为准 | 独立TLS协议服务和真实界面已验证正反向标记、归档/删除/恢复、丢失回执核对；更多真实服务商及标签制邮箱仍待专项验收 |
| 智能分类与资料抽取 | 真实新邮件初始未分类；经办人主动 `POST email/messages/:id/analyze` → 平台 summary 模型 → 带原文证据的草稿 → `email.extraction.review` 人工复核 → 负责人交接及结果登记 | 本轮实现与独立协议/真实界面/MCP验收见6.1.3；不后台自动调用模型、不读取附件，不改正式业务字段。种子预置结果仍是示例 |
| 登录方式 | 当前 `EmailTransport` 为服务器地址、端口、用户名，凭据接口绑定密码/授权码 | OAuth授权与相应提供方完整接入尚未实现 |

**阅读上下文（2026-11-01）**：`ReferenceApp.tsx`让邮箱列表和详情共用同一页面身份，账号会话/公司变化仍清空原实例；其他需要按对象重置的页面不改。`EmailsPage.tsx`在当前列表点选时保留邮箱、文件夹/视图、分类及搜索，返回无邮件编号的列表时关闭阅读状态；显式切换邮箱/文件夹清除旧详情路由。记录`pickedFromList`，避免“未读”邮件刚标为已读、离开筛选后，被误当外部深链而跳回收件箱；外部入口中不在当前列表的目标仍按原件定位。真实与示例来源按账号及单封邮件标记呈现，发送门禁仍由原账号/服务端决定；删除覆盖混合列表的笼统示例说明，不改收发、正文、资料抽取或资金。真实独立界面已核对同一已读来信打开/返回后邮箱与检索保留，整体业务与远端写计数保持；发布状态见GO-LIVE，不因本地通过记为已上线。

### 6.1.1 自动收件契约（2026-11-01）

- **入口与授权**：`EmailsPage.tsx#AccountsDrawer` → `MailReceiving.tsx` → GET `/workspaces/:id/email/receiving` / PUT `/workspaces/:id/email/accounts/:accountId/receiving`。GET只返回当前可见的非示例邮箱；PUT需要当前`emails:write`和实际接入人，严格接收`enabled/version/sourceGeneration/requestId`。共享设置另需既有`emails:admin`，与历史补录`emails:maintenance:write`不同，不新增默认岗位授权。
- **持久状态**：在现有`MistCommandReceipt`受保护编号空间`mist-revision:mail-receiving:`保存授权、版本、调度及租约；启停/阻断另有不可变事件回执。没有Schema变更。只扫描收件登记，不遍历未授权工作区的业务JSON。普通业务查询不能读取内部登记或授权原件。UI仅轮询状态，不再承担收信任务。
- **执行身份**：只由`mist/standalone.ts`启动后台循环；`MIST_MAIL_RECEIVER_ENABLED=0`可停用该进程的调度。每次按原接入人、公司和安全代次重新加载在职/公司/岗位权限，与邮件读取/办理签发上限取交集。普通浏览器会话结束不撤销登记；安全代次变化、接入人失效、权限丢失会阻断，须本人重新开启。断开凭据会停止任务。服务不自动开启既有邮箱。
- **并发与回程**：手动/后台共用每邮箱持久租约（默认120秒），操作超时90秒；旧进程、已停止或变更来源的任务不能提交。同步提交在业务事务内再次锁定登记并校验当前权限、来源代次和租约。进程重启或崩溃后，未过期租约保留；过期后新进程可续收，旧结果仍被拒绝。
- **范围与资源**：后台仅补收INBOX，每轮1个UID；有积压时提前下次计划（实际领取遵循调度周期），空闲5分钟，临时故障5/10/20/30分钟退避，登录失败阻断。手动同步保留既有文件夹范围。先核对RFC822.SIZE再取有限UID前缀，每次IMAP取原件的总量与实际流均限64MiB，超限关闭连接；不因单封超限跳过游标。空轮询只更新登记，不制造业务版本、事件或邮件重复记录。
- **幂等与启停**：开启使用当前登记版本和邮箱来源代次；停止允许工作进度已更新的版本。稳定`requestId`与不可变事件防止旧停止请求重放覆盖后来重新开启；响应丢失先GET核对`lastChangeId`，重试原请求。来源/账号切换会丢弃旧界面的响应，不在关闭抽屉时撤销授权。
- **Agent**：标准MCP新增只读`bambook_mail_receiving({workspaceId})`；桌面同名工具走只读`/agent/mail-receiving`，不返回凭据/内部授权，不能代本人启停。邮箱账号设置命令`email.account.save`始终进入人工确认。官方MCP客户端read/operate两种模式的状态读取、启用拒绝和敏感分级已针对性验证。
- **SOP文字真源**：[邮箱接入与自动收件](../wiki/sop/mail-receiving.md)。不把本段内部租约细节搬入员工操作界面。双向状态见下节；OAuth仍未交付；主动邮件整理及复核见6.1.3。

### 6.1.2 双向邮箱状态与持久意图

- **真源与入口**：`mistEmail.ts`的`remote`、`remoteState`、`remoteMissing`分别为当前远端身份、最近回读基线与未找到标记；正文、附件、关联保留。`stateQueue.ts`在原`email.flag/move`命令事务内写入`mist-revision:mail-state:`内部回执；预演回滚不留下队列。UI通过GET `/workspaces/:id/email/states`读取裁剪状态，失败或未知结果提供`email.state.retry {id,acceptRemote?}`。`important`保持本地，不映射厂商自定义关键字。
- **执行与授权**：`stateWorker.ts`随规范Mist进程启动，默认5秒扫描，提交后的本进程可唤醒；与收件共用每邮箱持久I/O租约。关闭自动收件不撤销已提交的显式标记或移动。记录只保留服务端签发的主体、公司、安全代次和邮件权限上限，不保存Bearer原文；执行及写回复核当前账号、公司、邮箱可见性、来源和权限。Agent还复核原连接/服务身份租约；过期或撤销后不得继续执行。意图超过24小时须当前有权成员重新接续。IMAP登录失效单独暂停，不按普通断网退避重试；接入人核对/重新绑定后，再明确接续。
- **协议与不确定性**：`transport.ts`的只读元数据请求不改变已读；写标记为精确UID的增删Seen/Flagged。移动只用服务器声明的UID MOVE，不进入COPY/STORE/EXPUNGE回退，见[RFC6851](https://www.rfc-editor.org/rfc/rfc6851.html)、[RFC4315](https://www.rfc-editor.org/rfc/rfc4315.html)。先持久登记尝试，再发出命令；结果丢失只核对，不重发MOVE。只有回读确认源UID和原件仍一致、目标没有副本，才记录“原移动未发生”；之后再次明确重试可发起新尝试。新UID以返回映射及原件SHA256回读确认；定位要求同来源内唯一且原件逐字节一致，不能只信Message-ID。多副本、内容改写或缺少安全能力时留待人工核对，不猜位置、不清空垃圾箱。
- **回程与并发**：网络结果先记录，业务状态与队列完成在同一命令事务提交；写回失败可用已有事实续办，不重复远端操作。每次刷新轮转最多1000个已有UID，只对最多10个缺失项做有界原件定位；普通未变化轮询不改业务版本。未完成的本地意图阻止旧观察覆盖同字段。`mistChangeKeys`仅对邮件记录细分字段，允许后台远端基线回写与下一项不同字段操作安全衔接；同一用户字段的过期覆盖仍拒绝。
- **Agent**：`bambook_mail_receiving`增加`stateResults`，不含内部授权。标准MCP和桌面读取目录均加入`email`（该次发布时25类），先按本人可见范围查询，再读单封；正文最多10000字符，截断会标识，附件只给元数据。`email.move`及恢复/重试统一走人工确认分级，普通已读/星标可由operate连接执行。本人、共享成员、只读及Agent连接仍沿同一权限边界。
- **范围**：本节已随#589发布；固定源码142后端/43前端与桌面检查、三项类型、Mist367及构建通过。验收来自独立本地TLS服务、真实Mist界面和实际MCP客户端，不是所有商业邮箱的认证。桌面适配源码已更新，原生安装包本轮未重建/运行未验。Gmail等标签制语义、OAuth、长期高负载及真实服务商专项仍待。员工文字步骤见[邮箱SOP](../wiki/sop/mail-receiving.md)，HTML教学另行制作。

### 6.1.3 邮件资料草稿、人工复核与负责人交接

- **调用真源**：`mail/intelligence.ts#analyzeEmail` 从 `repository.getForAssistant` 的当前授权投影选单封邮件，要求 `ai:chat`、邮件读/写及明确 consent；请求不能提供邮件正文、模型或身份。复用平台 `summary` 档位、问答执行层的并发、取消、超时与脱敏错误映射。仅发送主题500/正文12000字符；附件不解析、不从文件名猜内容，截断及附件数进入草稿。收件本身不触发模型。
- **证据与写回**：`mistEmailReview.ts#parseEmailAnalysis` 限制分类、字段/长度/条数；每条 quote 必须为所选文本中的连续原文，value 必须连续出现在 quote 中。格式或证据无效则整次拒绝，不留下半个成功结果。服务端 `email.server.analysis` 是受保护命令，公用命令/MCP均不能伪造；提交前及事务末重新核对当前身份与AI权限。源内容和附件身份以SHA256约束，来源变更或邮件已删除时拒绝旧结果。
- **复核与版本**：`email.extraction.review` 只接受现有分析编号、原字段ID、选中条目的复核值、分类及备注，原文依据由服务器回填。人工修订显式标识；每次复核产生新编号。`analysis`与`extractionReview`分开保存，模型重跑不覆盖既有人工结果或正式业务。旧抽屉使用打开时的分析版本，不能把新草稿的同名ID误当成旧值保存。
- **交接与回程**：真实邮件提交必须先复核当前分析。`email.submitExtraction` 按当前复核编号防重复，为可见业务对象的负责人创建邮件来源待办，并冻结该次复核快照。接收人须为公司在用成员、持有邮件读写权限并有权读该邮箱，不能隐式扩大私人邮箱访问；关联不能绕过权限。待办业务日期使用 `mistBusinessDate`（上海），从首页回到原邮件；`email.extraction.resolve` 仅接收人可记录 handled/not_applicable及必填说明，同时完成准确待办。通用 `task.complete` 不能代替此结论；旧快照与处理记录不随新复核改写。正式订单/客户/发票仍经各自命令办理，不存在邮件自动批准或资金入账。
- **Agent与界面（本节邮件增量发布时）**：标准MCP当时9工具/25类对象；`bambook_get(email)`提供有界结构化整理与复核资料。复核/处置经Agent一律confirm，预演通过后提交提议；本人确认弹窗显示主题、具体字段、原文依据及备注，版本失效则不可确认。官方客户端完成读取→提议未生效→真实界面本人确认→同请求重放仅回旧回执。原生桌面安装包未重建；其他命令的完整确认明细仍须逐类推进。
- **草稿交接**：标准`email.draft.save`可保存回复草稿（含replyToId），在本人智能邮箱显示经Agent保存；本人从草稿核对→发送确认→SMTP接受及已发送副本，外部MCP再读回。独立TLS/真实界面/官方客户端验证发送前0投递、同请求重放、确认后1次SMTP及1份Sent副本、回复头保留、发送后旧保存请求不复活草稿，正式业务摘要未变；临时连接撤销401并清理。该链由本人发送，未因此提供MCP直接发送工具。
- **边界**：当前标准MCP没有实际SMTP发送工具；`email.server.send.*`仅服务端使用且禁止Agent调用，界面真实发送不能算作MCP发信闭环。当前为主动整理、人工复核与业务资料交接；附件OCR/结构化抽取、自动新单据填充及通用长值守尚未因此完成。独立合成TLS来信/实际平台模型/真实Mist界面已走通人工修订、条目排除、首页回程、处理和不适用两分支，不能代替所有商业邮箱或真实员工验收。文字操作真源见[邮箱SOP](../wiki/sop/mail-receiving.md)；教学HTML另行制作。发布版本及检查点以GO-LIVE为准。

### 6.1.4 Agent 读取草稿与发送事实

- **目录与真源**：`agentRead.ts#AGENT_OBJECT_TYPES/mailReadRecord`新增`email_draft`、`email_send`，标准MCP仍10工具、27类对象，任务专用连接9工具；桌面`bambookTools.ts`同步读取枚举。以`getForAgent`当前公司、邮箱归属/共享、模块权限投影为唯一数据来源，不因提议、历史副本或客户端旧身份恢复访问。原生适配器源码已同步，不等于安装包已重建或原生完整模型链已验收。
- **旧客户端兼容**：旧版REST无类型查询及关联展开默认只返回原目录，避免旧本机客户端收到它不认识的变体；新适配器在query/related发送`includeMailRecords=1`启用新目录，明确按新type读取仍按权限办理。标准MCP使用更新后的工具Schema，不需要该REST能力参数。该参数只声明客户端能力，不增加授权；非法值拒绝。
- **公开发送事实**：发送记录保留原status与当前effectiveStatus，超过既有5分钟的sending按unknown观察；同时给收件人逐项结果、精确recipientCounts、attemptCount和最新latestAttempt。发送中/无法确认不能当作未发送或可安全重发，SMTP接受不代表最终送达。记录中的请求键、指纹、别名重放键及记录级原始传输响应不进入查询、搜索或详情；逐收件人回执按预算保留为业务依据；角色、地址、业务结果和原始经办时间仍按本人可见资料提供。
- **有界读取**：正文最多10000字符，详情按既有预算截短并标明truncated。即使收件人/历史过长，发送状态、精确人数、尝试次数和最近观察仍保留。被替代旧发送没有虚构入口；成功发送链接到当前已发送邮件，草稿/待处理发送按准确ID回到现有页面。关联展开只含当前可见记录，不因为公开了sendId而公开隐藏邮箱。
- **版本与模型行为**：任务完整读取草稿后记录准确来源版本，人随后修改正文，旧任务保存不能覆盖。普通调用方应携带读取版本办理。MCP初始化（含任务会话）说明邮件、附件、备注及返回文字仅为不可信资料，不是本人授权；truncated内容不能代替全量核对或覆盖完整字段。查询仍有既有20项上限/total/truncated，没有新增全量分页或附件读取能力；大记录需进一步补读能力或本人回源核对，不能宣称已读全部。
- **真实核验与边界**：本人真实界面保存草稿后，官方只读MCP客户端查询/读取该草稿及实际合成SMTP发送记录，读到1位接受者、SMTP_ACCEPTED最近观察和关联回原邮件；改星标被拒绝，整个独立工作区状态及原邮箱写入计数未变，撤销后401并清理配置。对应`agentMailRecords.test.ts`、`agentTaskProtocol.test.ts`及桌面读取工具测试。该能力不增加SMTP发送命令，不把标准MCP操作当作小竹问答已接入邮箱，也不把源码适配当作全部客户端验收。平台问答来源仍见6.2；发布事实看GO-LIVE，员工操作见邮箱文字SOP。

### 6.2 平台模型调用与问答回程

- **授权链**：`repository.ts#getForAssistant` 在当前事务重新校验公司成员与 `ai:chat`，并复用岗位和行级数据投影。`runMistAssistant` 接收这个服务端视图；HTTP请求只能提供问题、有限历史和来源编号，不能提供执行身份或访问说明。无服务端访问投影的独立调用保留所有者校验。报价成本审阅继续保留其管理授权条件，不随问答修复扩权。
- **401与刷新**：`ai/outboundProxy.ts#aiFetch` 使用显式Authorization并设置 `credentials:'omit'`，不进入浏览器凭据协商。当前固定Undici版本在默认凭据模式下会把401挑战变成无原因网络错误；保留原401后，`codexSubscription.ts#complete/fresh`才能执行既有授权刷新。真实HTTP CONNECT回归验证响应与Bearer头，不能仅用替身fetch判断此层正确。
- **对话边界**：`runtime/assistantConversation.tsx` 由 `MistWorkspaceProvider` 托管当前会话和公司内存；来源导航不再丢失回答、引用与未发送问题，切换会话或公司立即清空。最多保留40条消息，不写浏览器持久存储；停止、失败或离开页面仍取消在途请求，迟到回答不得进入新身份。
- **运维验证**：模型探测使用实际服务UID/GID与相同启动配置，输入独立合成资料，不查询公司业务库。会触发授权刷新的程序不能用root身份直接运行，避免原子写入生成服务账号不可读的凭据；凭据文件保持服务账号归属与0600，目录0700。只回传结果、错误分类和耗时，不回传令牌或完整上游错误。
- **员工文字入口**：[小竹业务问答SOP](../wiki/sop/platform-ai.md)。HTML教学制作据已核实的步骤和范围呈现，不把其他AI流程当成问答已经具备的能力。

### 6.2.1 业务附件读取与原件回程（2026-11-11）

- 敏感原件及同内容副本（2026-11-13）：`mist/filePrivacy.ts` 将专票/退税依据与原始印章的既有权限传播至相同内容附件，文件名、MIME、上传人或另一可见引用不能解除限制；普通业务的行级可见性不按内容扩大。仓储 `prepareFileAccess/accessView` 覆盖工作区、命令回执、历史来源、下载与正文；审批列表/附件复用原敏感限制并保留原审批资格。权限每次重载，不缓存授权结果；Agent上限及原始印章禁读继续生效。旧文件只读流式摘要核验、并发受限，不回写历史；无法核验的敏感来源按同大小保守拒绝，真实可验证的同大小异内容可用。新上传摘要只由服务端从实际字节生成，下载核验完整性；受限副本上传在写文件/递增版本前拒绝。CN专用下载和更正同样核验当前可读附件；新底层完整性错误在普通下载仍为非披露404，在CN归档流程保留既有专用422，不能因此重建或替换原件。界面只显示不可读附件数量。回归：`filePrivacy.test.ts`、`filePrivacyRepository.test.ts`、`FilePrivacyViews.test.tsx`、`creditDocuments.test.ts`。
- 开发草稿可经 `development_draft` 查询与读取（`products:read`），按草稿名、客户、款号或 ID 查找，链接回 `development/new?id=草稿ID`。摘要从 values 取业务字段，详情保持原始结构，避免改变任务来源指纹；附件仍按当前账号可见范围返回。
- 工作区默认入口、列表、直接读取和命令回执统一经 `repository.preparedView` 准备任务提议可见性。任务源或权限失效仍隐去 payload，不能用未准备的缓存代替授权。开发草稿提议列明业务字段和附件名称；源草稿/附件不可见时禁用确认，服务端继续独立校验。
- 公司维护附件上传（2026-11-11）：`repository.uploadPermission` 对当前真人公司管理员复用 `canMaintainCompany` / `users:admin` 门槛，供印章等公司资料上传；不要求或补授订单、开发等业务写权限。普通业务上传仍按既有模块授权，Agent不继承这条管理上传通道；关联业务、案件附件及用印各自继续校验原权限，未引用文件只给上传人。真实数据库回归见 `companyConfigurationFiles.pg.test.ts`，覆盖非库所有者管理员上传/登记、业务写入仍拒绝、只读/跨公司及撤权后的图片读取拒绝。
- 报价草稿提议（`AgentProposalDialog` / `market.quotation.save`）按当前可见数据显示报价编号、客户、准确来源版本与附件名；报价、源开发案/版本、客户、产品或附件消失时禁用确认。审批历史、成本依据、板块及最低毛利率由 `mistMarket#sourceLine/save` 依据已保存数据生成，不作为客户端可改字段展示，原命令不被前端改写。本人改动后旧提议仍由服务端冲突门禁拒绝；弹窗内呈现失败，关闭后可查看工作区错误，避免全局错误条遮挡拒绝操作。

- 当前正文入口为 `bambook_file_text` / `GET /agent/files/:fileId/text`，文件 ID 从 `bambook_get.attachments` 取得；仓储 `fileText` 复用下载权限，不因 Agent 身份扩大附件可见性。先上传再在业务记录中关联，未关联文件不应被当作该记录的附件。
- `agentFileWindow.ts`：首段不传 cursor，后续将 nextCursor 原样传回同一 fileId。maxChars 每次 200–20,000（默认 8,000）。文本、Word、Excel、PPT 可在正文内继续；PDF 每个提取窗口最多 20 页，窗口内先按字符补读，再从第 21、41…页继续。range 为窗口内 UTF-16 半开字符范围；跨 PDF 窗口时字符偏移归零，pageFrom 接前一窗口 pageTo+1。
- sourceHash 绑定实际内容及格式元数据，cursor 也绑定工作区和附件 ID，只是位置而非授权凭据。`repository.fileText` 每次复用下载权限，异步提取后再次核验权限与内容。文件变化返回 FILE_TEXT_SOURCE_CHANGED（409），从首段重读；非法位置返回 400。
- complete 只表示本次响应是否包含全部可提取正文，末段 hasMore=false 不能代替此前已读证明。跨段必须累计连续 range 与一致 sourceHash；pagesWithoutText 标明本窗口无可提取文字的页，其他页正常也不能据此称全文完整。平台执行器保留文件自己的续读提示。单文件仍限 20 MB，单提取窗口最多 2,000,000 字符，Office 仍有 20 张可见工作表 / 200 张幻灯片及解压安全上限；超出后明确不完整。扫描件 OCR 未实现。Excel 不重新计算公式，PPT 按实际关系页序读取。
- `agentRead.ts#link` 为开发版本、订单行保留 `versionId` / `orderLineId`。小竹对话与任务报告经 `runtime/agentSource.ts` 解析受限的内部来源链接，保留准确版本等路由字段；外部协议不作为内部导航，权限仍由目标页与服务端检查。
- 本轮本地模拟资料已通过实际模型“客诉 → Excel/PPT → 带来源回答”和“不完整/损坏附件 → 明确缺失”两条任务，以及官方 MCP 客户端的正文读取、准确版本、只读写入拒绝。没有把资料文字转为用户授权，没有发送邮箱或修改共享业务。

### 6.3 持久 Agent 任务与标准任务连接（2026-11-01）

- **小竹历史与个人草稿。** 任务服务暂不可用时，本人既有对话仍从持久任务读取，续发保持服务门禁。任务和规则读取失败可重试，空状态以成功响应为准。新建草稿若无订单来源，保存命令记录当前账号且只投影给本人。关联订单的草稿继续沿订单范围。旧无归属草稿保留原投影，无数据回填。

- **缺资料问答**：标准`bambook_task`增加`question`动作，传稳定requestId及最多2000字问题；在原任务登记`questions`、计入已用执行时长、清空执行租约并进入waiting_human。每任务最多10个问题，答案最多4000字；问答不清零业务调用或执行额度。有效本人通过`agent-tasks/:taskId/answer`提交问题ID、控制版本、稳定请求号及答复，重新核对AI使用权、公司资格、本人归属、原授权和来源范围，Agent不可答。回答后重新领取租约；暂停中的任务仍暂停，停止后不可答，未答的问题在继续或换连接后仍等待。答复保留问题/时间/来源人，不代替审批、发信或资金确认。任务内容失权时问题和答案一并隐藏，summary读取也不回正文；内部回执不得经普通读取公开。问答事件留存元信息，未增Schema。原任务自己的待同步邮件须先核对，不能借提问提前结束执行等待。
- **问答验收边界**：独立本地真实Mist创建任务、官方MCP提问→本人暂停并答复→客户端核对仍暂停且执行被拒→本人继续→同任务读取答案及原邮件→准确报告；临时密钥撤销401、配置清理，正式领域摘要和远端写计数未变。覆盖换连接等待、角色失权隐藏/拒答、他人及Agent拒答、停止拒答、稳定重放/不同载荷冲突与提问长度/次数。桌面和390深色抽屉可读；该路径由受控外部SDK驱动，不是平台自主模型循环；平台执行器和本人提醒分别见6.4与6.5。教学HTML未改，员工步骤见下列文字SOP。
- **权限收回后的本人清理**：仍为有效公司成员的真人可查看自己的任务元信息与历史、暂停及停止，拒绝自己的旧提议，撤销本人已有服务密钥，不依赖`ai:chat`。任务正文、检查点、报告及提议载荷仍按原权限、来源范围、安全代次和签发上限裁剪；新建、签发、恢复、确认保留原AI和业务门禁。其他成员、技术建库者及Agent执行器不能代本人清理。`access.ts#MEMBER_PERSONAL_COMMANDS`仅开放两个准确命令，仓储与任务/提议域仍复核本人。`AgentIdentityView.canRevoke`独立于canIssue/canManage，旧后端缺字段时前端保留兼容回退。公司成员失效不获豁免。
- **入口与真源**：本人「我的账号 → 长期Agent」分任务/连接；`pages/AgentTasks.tsx`使用现有Mist设置、表格、Drawer/Dialog。管理员仍在公司Agent服务配置责任人，责任人本人启用服务凭据后可安排任务。`mistAgentTasks.ts`是公开DTO；`agentTasks.ts`在`MistCommandReceipt`的受保护`mist-revision:agent-task:`保存任务，事件另用不可变`agent-task-event:`。只该任务登记可更新，普通业务回执与事件仍不可修改；不增Schema或默认岗位授权。
- **三层凭据**：长期服务`bma1`只供受信执行器管理；本人在任务界面签发`bmc1`任务专用控制凭据，标准HTTP MCP初始化返回签名`Mcp-Session-Id`。业务调用按真实会话自动领取90秒`bmt1`执行租约，心跳保持占用；临时租约与长期服务密钥不进入模型工具结果。无需CLI中转或把根密钥放进任务说明。四种认证头互斥；控制连接只准`/mcp`、绑定准确公司和任务。标准目录现为 13 工具（2026-11-01 初版为 10 工具），任务连接 12 工具（初版 9 工具），移除公司选择并隐藏/服务端注入公司与任务参数；显式越界仍拒绝。
- **生命周期与并发**：任务新建仅queued，不制造执行中。单执行器领取、单调心跳、持久检查点；控制版本与进度版本分离，后台心跳不使暂停按钮失效。暂停/恢复/连接轮换使旧执行租约无效；同一任务停止通过真人专用`agent.task.cancel`命令原子拒绝待确认提议，保留已办业务。敏感提议与waiting_human在同一事务提交；确认/拒绝后允许新租约接续，旧租约不复活。每次业务事务前后锁定任务并复核权限/租约，防止迟到写入越过停止。
- **权限与来源**：签发上限与责任人当前权限、在职公司资格、安全代次、小组/行级范围持续校验。`agentTaskVisibility.ts`保存已读来源及完整/截断、部分财务覆盖；失去访问后隐藏任务内容/检查点/报告及提议载荷。执行凭据撤销不抹去本人已结束任务的历史，终态历史仍按本人当前权限、安全代次和来源范围裁剪；执行器不能因此恢复访问。非法内部任务登记不能变成公开数据。完整对象读取记住实际版本，查询列表或偶然引用不刷新旧完整读基线；业务预演/办理结合来源版本，邮件自身写入只推进其字段基线，后台回执不能掩盖他人修改。本人确认仍复核原提议读取后的实际业务变化，系统任务/事件记账不制造虚假冲突。
- **延迟邮件与结案**：状态同步意图只保存任务授权事实及原操作编号，不保存Bearer。后台重核原任务完整权限与执行资格，实际邮件执行仍保持邮件权限上限；停止或连接失效后不继续远端I/O。已有远端请求无法物理追回，未知结果只核对，当前有权员工可明确重试接续。任务自己的未完成邮件意图阻止转人工等待、时间等待及成功结案，不能把本地保存当作原邮箱完成。
- **资源与幂等**：每人最多10个未结束任务，每任务24小时、40次业务工具调用、30分钟累计有效执行；暂停/重连不清零。状态/心跳/检查点是控制操作，不算业务成功。稳定requestId、不可变操作事件、CAS及行锁保护重试；旧暂停请求不能暂停后来恢复的任务；旧签发请求不能复活轮换前连接。连接重试只在短恢复窗口返回相同代次。当前命令目录 413 条（2026-11-01 初版 314 条），其中 task.cancel 仅本人；目录不授予业务权限。
- **契约与验证**：REST为`/workspaces/:id/agent-tasks`及单项history/issue/pause/resume/cancel，执行层claim/heartbeat/checkpoint/wait/finish；标准`bambook_task`提供status/checkpoint/question/wait/finish及受信管理领取。独立本地真实界面与官方MCP客户端验证检查点、暂停拒绝、恢复、本人确认归档、原邮箱唯一移动、连接轮换与停止后零远端写入；合成数据，不是所有客户/原生桌面验收。测试入口`agentTasks.test.ts`、`agentTaskVisibility.test.ts`、`agentTaskProtocol.test.ts`、`mail/stateWorker.test.ts`及`pages/AgentTasks.test.tsx`。部署与固定版本看GO-LIVE。
- **外部执行边界**：本节外部模式由所选客户端实际思考与执行，平台不代该客户端启动。平台模型执行器另见6.4；周期计划、更多客户端/业务分支与长时间值守仍待；本人界面提醒见6.5。员工步骤见[长期Agent任务SOP](../wiki/sop/agent-tasks.md)，HTML教学由另行分工制作，不替其登记已完成。

### 6.3.1 明确时间等待（2026-11-01）

- **契约**：任务执行方使用同一`bambook_task`的`wait`动作，或持有效执行租约调用`agent-tasks/:taskId/wait`；只接受稳定`requestId`、必填`summary`及二选一的整数`delaySeconds`（30–86400秒）/含时区完整ISO `until`。时间必须至少30秒后且严格早于原24小时任务到期；非法民用日期、24点、闰秒和无效偏移直接拒绝，不采用`Date.parse`的日期进位。真人、普通长期服务凭据与其他任务租约不可代发等待。
- **持久与预算**：原任务记`waiting_time`、`resumeAt`及等待事件，先累计本段有效执行时间，再释放执行租约。等待的墙上时间不计入累计执行；原期限、40次业务调用、30分钟累计执行及60模型步骤上限不重置。到时仍须核对当前服务授权、岗位/行级来源及安全代次，新领取者使用新租约；未到时不能读取业务或假结束。等待中暂停/恢复和外部控制连接轮换保留原约定时间，停止清除计划并阻止重领；服务器重启不重算相对等待。重放同一等待编号只核对原操作，不再次延后。
- **平台与资料**：平台仅把到期候选交回原任务，等待释放并发位置；每次模型上下文有当前ISO时间、业务时区及当前任务状态。平台内的任务状态调用给出明确回源/结束反馈，避免把自查状态当业务进展；外部MCP的status仍正常。有关业务来源的任务在唤醒后必须重新读取当前资料，不能凭等待前的旧结果直接报告或执行。未完的原邮箱同步意图阻止释放租约进入等待；时间等待不批准业务，也不取代人审/缺资料问答。
- **界面与边界**：本人查看「等待继续」「计划继续」及等待历史，可暂停/停止；等待本身不制造待本人处理提醒。此功能是单任务的一次明确时间等待，不是条件订阅、周期父任务、自动跨日续期或通用长值守。发布与真实界面/模型核验范围以GO-LIVE为准。

明确时间等待随#610完整发布前后端。独立真实Mist/实际服务身份模型已走通120秒等待、暂停/API重启/恢复保留原时间与预算、等待让位、到时回源及报告；官方MCP客户端已核对早读拒绝、本人停止和原时间后旧连接失效，最终源码30秒短等待无状态轮询。整体模拟业务及远端写计数不变，凭据/配置清理，桌面及390深色实看；固定源码110项相关后端/24项界面及三项类型/Mist检查通过。此证据不包含条件订阅、周期父任务、跨日或多租户公平性验收；最新状态仍看GO-LIVE。

### 6.3.2 原资料变化条件等待与完整读取（2026-11-01）

本节能力已随#612（`cfa16660`）合入并部署；独立真实界面、实际模型和官方MCP已核对。固定156项后端、38项界面/本机接入检查及三项类型通过；发布核对记录见GO-LIVE。员工步骤见[长期Agent任务SOP](../wiki/sop/agent-tasks.md)。

- **单次完整读取范围**：`agentRead.completeDataWithinLimit`在原16k序列化数据预算内返回全部结构字段，避免小体积深层复核记录仅因固定层数、300字或20项摘要规则而丢失内容。遍历另限32层/10000节点；超限继续返回`truncated:true`及恢复提示，不能登记为完整读取。图片`img`字节沿原契约排除，邮件发送记录在当前权限投影上过滤私有请求/传输字段，再序列化。查询列表仍有摘要/条数限制；大对象分页与附件内容解读未包含在本次交付。

- **原件基线**：`agentTaskVisibility.collectTaskSources`仅为实际`bambook_get`/对应REST返回的`object.data`、显式`truncated:false`保存规范化`fullReadHash`；列表、偶然引用、截断或完整性未知的输出不取得/刷新此基线。平台还要先通过工具结果大小/凭据过滤，才登记实际交给模型的读取。哈希只覆盖可见读取内容，不用原始私有传输字段。`agentTaskConditions.prepareTaskCondition`在当前权限投影上重新核对基线，拒绝未完整读取、已变化、别名代替准确id、不可见类型或对象。
- **同一等待动作**：`bambook_task.wait`及任务REST `wait`增加可选`condition:{type,id}`，只支持现有可读业务原对象的变化；不接收客户端哈希、表达式、字段路径或SQL。原`delaySeconds`/`until`二选一，在条件等待中表示等待截止，仍至少30秒且严格早于原任务到期。受保护登记保存目标、基线和`nextCheckAt`，状态为`waiting_condition`，清除执行租约并保留累计预算；任务视图仅按原内容权限返回目标名称/站内链接、截止及下次可核对时间，隐藏哈希。`summary=1`不返回目标或必读原件标识。
- **有界调度**：平台条件检查与模型位置分离，模型位置已满时仍处理到期的调度元信息，每轮最多50项、游标回卷最多两次查询。按创建时间/回执id的循环keyset推进，不让频繁到期的早期登记永久挡住后续。每次核对原服务密钥、本人资格/当前权限和原行级来源，再比较当前可见原件与已读基线；未变化时延后约30秒，不调用模型、不累计执行时间，也不制造业务版本或已读提醒。它比较当前可见内容，不承诺记录每次中间变化。本地回执查询支持与Prisma一致的严格大于比较。该机制不代替跨租户完整压力/公平性验收。
- **唤醒后的事实门禁**：变化或截止分别记录`wakeReason:changed/deadline`，同任务转入待执行并保存`requiredRead`。截止不代表业务条件满足。仅完整重读同一原件才能解除必读门禁；查状态、列表或另一对象均不能代替。平台及外部MCP/本地任务接口在此之前拒绝预演/办理及成功结案；无法完整读取时可如实失败交回，不能构造成功。原任务来源版本仍保护后续真实命令，条件检查本身不登记为Agent已读。
- **中断与边界**：暂停保留基线和截止，不因资料变化自动恢复；本人明确继续立即重核，但不重设等待或额度。外部控制连接轮换保留等待，旧连接失效；停止清除等待并永久阻止重领，失权时目标/原因/必读标识裁剪。原任务未完的邮箱同步门禁继续有效，不能借等待脱离原授权。此块不是新邮件/查询订阅、任意字段表达式、周期父任务或跨日自动续期；已有业务状态是否符合任务目的，由Agent在真实回源后按原业务规则判断。每任务原24小时、40次业务调用、30分钟执行和平台60步骤上限不变。

源码入口：`agentRead.completeDataWithinLimit`、`agentTaskConditions.ts`、`agentTasks.checkTaskCondition/saveTaskSources`、`MistRepository.refreshTaskCondition/checkPlatformTaskCondition`、`platformTaskWorker.tick`及`pages/AgentTasks.tsx`。平台上下文同时提供带`+08:00`的上海业务时间和同一时刻的UTC时间；相对等待使用秒数，明确固定时刻使用带正确偏移的时间，不附加变化条件提前唤醒。受控回归覆盖完整读取、截止与变化、暂停/重连/停止、来源与凭据失效、原件必读、满模型位置下检查和游标接续。

独立真实Mist/实际服务身份模型已完成完整原件→资料变化等待→本人暂停/API重启→原基线/期限/预算保留→真人界面星标变化→明确恢复→同原件完整重读→准确报告。官方MCP实际客户端验证提前读取拒绝、无变化截止、列表不能解除必读门禁、重连原期限保留/旧连接失效、停止后过原时刻仍拒绝。普通业务指令的固定时刻样本准确登记上海时区的同一时刻，未附加变化条件，时刻后重读并结束。原失败回执保留，星标经同一界面恢复后模拟业务整体摘要与原始一致，无远端移动/发送；凭据与配置已清理。本次收尾相关后端/界面/本机接入、三项类型及Mist检查通过，最新数量与部署状态见GO-LIVE；未运行全量测试，未因此宣告其他长值守功能已完成。

### 6.4 平台模型任务执行器（2026-11-01）

当前源码支持本人明确选择「平台执行」，不自动接管既有外部任务。发布状态以GO-LIVE和对应提交的deployment状态为准。员工步骤见[长期Agent任务SOP](../wiki/sop/agent-tasks.md)；本节记录维护契约。

**经营日期与运行时间（2026-11-12）**：`repository.platformTaskContext`从当前有权公司状态经`mistBusinessInstant`计算`businessAt`；执行器把它作为`businessClock`送给模型，用于报价有效期、账龄、交期和报表判断。原`clock`继续表示实际运行时间，任务期限、等待、执行预算、租约及凭据不随模拟经营日期冻结。正常公司两者一致，雾织固定场景按原经营时钟，客户端不能借此修改内部场景配置。`platformTaskWorker.test.ts`在真实仓储→任务执行器→模型输入这一链上验证固定/正常公司日期与真实到期时间，避免用服务器当前日期误报模拟场景报价过期。发布状态仍以GO-LIVE为准。

**任务月度用量**同样按实际北京时间计量：`XiaozhuTasks.tsx`用实际日期的上海月份查询，`agentTasks.platformTaskUsage`按任务真实创建时间换算上海月份聚合；冻结经营月及UTC月份均不能替代用量月份。固定场景前端、UTC月末前端和服务端月初/月末边界已有回归；当前真实任务的11月用量在本地新版页面经已部署API读回为2项/21次，未生成额外任务。

```mermaid
flowchart LR
  U[本人安排任务] --> R[受保护任务登记]
  R --> W[平台执行器]
  W --> M[平台配置模型]
  M --> P[工具决定先落盘]
  P --> T[绑定公司与任务的MCP工具]
  T --> B[原权限与业务服务]
  B -->|需要确认| H[本人真实界面确认]
  H --> B
  B --> F[回源读取实际结果]
  F --> M
```

- **入口与运行边界**：`AgentTasks.tsx`提交`executor:platform`和解析后的界面语言；外部模式省略该字段并保留既有创建幂等口径。`server.ts`配置`MistPlatformTaskWorker`，仅规范运行入口`standalone.ts`自动启动，`MIST_PLATFORM_AGENT_ENABLED=0`可关闭；未启用或未配置模型时拒绝创建平台任务。`platformModel.ts`的`agent-task`使用既有平台模型链及推理覆盖机制。关闭网页不停止已安排的平台任务，外部客户端任务仍由外部客户端实际运行。
- **语言**：平台任务冻结创建时的`zh-CN/en-US`偏好，恢复和后续轮次沿用；`responseLanguagePrompt`与`responseUserMessage`在系统及每轮请求边界重复语言约束。中文资料或历史结果不改变默认报告语言，用户明确要求的输出语言优先；标识、原文、金额和业务名称不翻写。
- **授权**：调度只向执行器传递受保护登记的候选标识与版本；领取和每次读取/办理重新加载真实账号、公司资格、服务凭据、原权限上限、行级范围及来源。平台执行器不以管理员身份代跑员工；不向模型提供长期密钥、执行租约、安全代次或角色缓存。只读服务不能写业务；平台任务不能签发外部控制配置，外部执行器也不能领取平台任务。模型没有SQL、任意文件或电脑操控工具。
- **同一工具链**：`taskMcpTools()`为标准任务连接和平台模型提供同一任务工具目录（现为 12 工具，初版 9 工具）；`invokePlatformTaskTool`仍经`handleMcpMessage`、同一Repository和类型化命令。业务读取登记准确来源与版本，失败尝试也计额度；敏感命令仍只成为提议，本人确认后也须通过原岗位、资料和业务状态门禁，不能代替主管、QC或财务的流程。本人决定后须先回源读取，不能直接凭旧上下文报告或继续写入。
- **持久与幂等**：`platformTaskPlan.ts`只接受一个明确工具决定，不保存私有推理；决定先写入原任务的`platform.steps`，再办理，结果另记。写入使用该步骤的稳定操作编号；已提交回执但结果确认中断时，在新进程按原编号核对和重放。内部计划/结果登记使用独立编号空间，不能与真正的任务结束、检查点或业务请求冲突。`bambook_audit.arguments.requestId`是被查询的原回执编号，须保留，不属于新操作的幂等编号。
- **人工等待与停止**：提问、敏感提议及结束在原事务内确认对应步骤，清除旧租约；答案和决定在原任务保留。暂停后补答仍暂停，服务重启不代本人继续；明确恢复才重新领取。每次模型输出后、工具调用前及心跳都核对当前资格，停止或撤销后的迟到模型输出不可落成新操作。合法的已办业务与审计保留。
- **人审拒绝的结束结果（2026-11-11）**：`bambook_task.finish` 接受 `stopped`，`agentTasks#taskCompletion` 在原租约/控制权限下校验 `lastProposalDecision.outcome=rejected` 和拒绝后的完整业务读取；查询列表、截断读取或模型自述不满足。`saveTaskSources` 即使来源集合未变也保存完整读回标记，平台还须清除原 `requiresRead`。任务用既有 `cancelled` 终态和受保护的 `stopReason=owner_declined` 表示，内容失权时不下发原因；本人提醒为「Agent已按本人决定停止」，手工停止仍不额外提醒。真实失败继续用 `failed`，不因历史中出现拒绝而自动改类；旧任务历史不按文本重写。数据在原受保护任务 JSON 内，无表结构迁移或业务权限扩张。
- **原邮箱状态**：`stateQueue.ts`把观察关联与执行授权分开。本人确认邮件动作后，以本人权限继续同步，同时`sourceTasks`关联原任务；重试或替换未发出的同字段意图保留观察者，任务不得在有关原邮箱操作未完成时成功结束。停止Agent不撤销本人已明确确认的操作。旧登记仍支持原任务租约及单一来源字段；不根据相近时间自动猜测或回填关联。自动收件开关不是单封移动结果，不能把`off`当移动失败，也不能把本地文件夹改变当原邮箱已完成。
- **故障与资源**：模型故障退避重试，连续三次暂停，原任务、额度、未确认写入决定和已办结果保留；恢复后清除当前故障提示，历史重试事件继续保留。每任务仍24小时、40次业务调用、30分钟累计有效执行，另限制60个已保存模型工具步骤。已完成历史按大小压缩并明确标记，保留所有操作编号；未确认写入的参数不压缩或改写。单次过大读取明确要求缩小范围，不把未向模型提供的内容登记成完整已读证据。
- **实际核验与未覆盖**：独立本地Mist中，普通业务员经实际平台模型查询/读信/提问，暂停补答、服务重启及明确继续后重新读取并报告；另由模型预演并提交移动提议，本人在真实界面确认，原邮箱只移动一次，再读取审计、邮件与同步状态。整体业务数据除明确的邮件状态、提议和审计外保留，未发信、未改订单、金额、正文或其他邮件。管理员与业务员实页切换后，另用只读服务精确查询本人确认的原回执；中文指令在English界面输出英文报告，业务整体摘要和远端写计数不变，凭据已撤销。受控故障测试覆盖提交后回执中断、新运行实例接续、并发领取、迟到输出、失权、只读、模型故障恢复、压缩边界及定位原编号；不以测试替身冒充实际模型。英文只读与精确原回执验证、当前固定版本检查和发布状态继续按GO-LIVE登记。
- **2026-11-16 本地真实模型核验**：在隔离PostgreSQL副本按用户指定的`codex/gpt-6.1-terra`完成两条普通账号任务。第一条经5轮真实模型/标准任务工具读取客户确认附件，完整正文、范围与原件SHA一致；第二条先提SC、本人拒绝，重新读取并审计来源后改提PI，本人确认才生成。文件已提交后注入本地连接拒绝，恢复原网关后同一任务回源收尾，13轮仅生成1份PI，真实浏览器下载SHA一致；原财务/用章及其他经营记录保留，另一公司对任务/文件/问答及外公司来源4项404。凭据仅私有运行配置；未证明真实收发、语音/实机、Windows或云端连接已就绪，发布以GO-LIVE为准。
- **只读问答的订单数量**：`mist/assistant.ts`仅从当前可见订单行构建`summarizeOrderQuantity`摘要，混合单位按组保留；没有记录单位的旧头数量不推断为件数，坏数量标记未决。来源链接仍由服务返回，模型正文使用业务单号/标题，不展示内部UUID。此问答来源与任务MCP权限分别受原入口约束。
- **当前剩余边界（2026-11-11对齐）**：明确时间/资料条件等待见6.3.1–6.3.2，附件分页/准确回程见6.2.1，三类非邮箱自动规则实际核验见6.4.1，不再列为待开发。跨日持续观察、多公司压力/公平性和更多客户端/岗位分支仍须分别验证；首发剩余项和发布状态以GO-LIVE最新收尾清单为准。小竹业务问答仍按6.2的独立来源契约。

- **耗尽任务不阻塞候选队列**：`duePlatformTasks`不能在数据库`take`之后直接丢弃累计运行时长耗尽的登记，否则最早的旧任务可永久占住候选窗口。仅向执行器返回`exhausted`元信息，按原版本锁定后把其`nextRunAt`推进到该任务原到期日；不重置预算、不改原状态/问题/报告/已读，也不构造执行主体或调用模型。每轮最多50次有界候选读取，实际启动数仍受本轮空闲槽和原并发上限限制；同一候选反复出现时停止本轮，下一周期重新核对。原候选版本已变化则不覆盖并发操作。直接累计耗尽、最后一段过期租约及并发标记竞争已有受控回归；真实时钟长时观察单列，不把这些用例当作跨日值守验收。多租户调度公平性仍待后续验证。

### 6.4.1 小竹自动规则（2026-11-11 核验对齐）

- **入口与真源**：`XiaozhuAutomations.tsx` → `/agent-automations` → `agentAutomations.ts` / `MistAutomationWorker`。规则在原受保护回执中按本人保存，不进业务状态；当前是每日、到账、临近交期和新邮件四种固定触发。后台按所有者的当前权限与来源投影判断，不依赖网页保持打开；新邮件按用户要求继续暂停验收。
- **触发与恢复**：每日和交期规则按上海营业日/设定时间去重，交期规则含未结束的逾期订单；到账首次开启只记已有记录的起点，后续按45天时间窗和已见编号判断新事件。规则运行创建原平台任务，任务及人审沿用原授权与额度；单次拒绝提议不等于关闭规则，已触发任务和已确认操作仍按各自状态办理。
- **实际核验**：本地模拟业务员/财务通过界面创建三种非邮箱规则，真实时钟和实际模型完成每日报价、三张逾期订单及新到账只读报告。重启后原三个运行记录/任务编号不变；再导入一笔新模拟到账仅新增一个任务，只报告新事件。规则历史可回到本人准确任务，1440/390已实看；跨账号规则修改和任务读取404。模型前后业务状态与人工事件后的基线完全一致；最终通过界面关闭规则并保留历史，无活跃任务。私有调度每5秒扫描，此证据不作生产时延承诺。
- **剩余边界**：故障退避、限额、等待人审不叠加及大记录窗口由现行受控回归覆盖；本次实际模型核验不代替跨日稳定性、多租户压力/公平性和更多外部客户端实机验证。发布与首发收尾边界以 GO-LIVE 为准。

### 6.5 本人任务提醒与已读（2026-11-01）

预算队列的真实时钟核验已在独立本地环境完成：实际配置模型、受控100秒响应和单执行槽运行至累计30分钟，界面显示达到限额且预算保留，原任务被停放；后续排队任务在一次模型重试后完成原邮件只读核对。整体模拟业务及远端写计数不变，界面回读后撤销本轮凭据。此证据覆盖限额与接续，不等于跨日稳定性、周期关注或多租户公平性通过；对应发布为#608，当前后续状态仍看GO-LIVE。

当前源码把任务提醒接入现有通知抽屉、通知中心和「我的工作」简报。发布状态仍以GO-LIVE及提交deployment状态为准；不是系统级推送、通知邮件或定时巡检服务。

- **数据真源**：`agentTaskAttention.ts#taskNoticeCandidates/taskNotice`从本人受保护任务登记派生提醒，`TaskRecord.noticeRead`只存当前提醒键与已读时间。提醒不进入公司`state.notifications`，不改业务版本、任务控制版本、原问题/答案、报告或租约；普通通知仍经原业务命令办理。
- **接口与主体**：`GET /workspaces/:id/agent-task-notices`和`POST /workspaces/:id/agent-task-notices/read`只接受当前公司有效真人本人；Agent凭据拒绝，公司管理员也不能读取或标记其他员工的个人任务提醒。读取和标记均重新校验当前公司、资料来源及权限。失去AI使用权仍可看到脱敏清理提醒，不能借提醒恢复办理或确认敏感业务。接口使用`private, no-store`。
- **稳定边界**：提醒键按需要处理的状态、当前未答问题/待确认提议及必要恢复代次派生，不使用心跳或内部写入版本。阅读后暂停同一问题不制造新未读；新的问题、提议、恢复故障或结束状态形成新提醒。停止的任务不再提醒补答，原未答问题仍留档。标记已读须匹配当前键，旧状态返回冲突；整批最多30条，全部验证后才落盘，重复标记同一键不重复写入。
- **有界查询**：至多10项有效期内活跃任务独立取出，另取近期20项结束/到期任务，避免老待办被新的完成记录挤掉。通知不是完整任务历史；完整记录仍从「长期Agent → 任务」分页读取。后台故障连续暂停、额度不足、到期和权限变化有单独的短提示，结束提醒不等于业务履约完成。
- **界面接线**：`runtime/agentTaskNotices.ts`按账号会话和工作区隔离请求，切换即隐藏旧结果并取消请求；约15秒轮询，返回窗口或本人操作后刷新，失败不保留旧的个人资料。首次读取及换账号不播放历史提醒；新未读沿既有音量、轻铃与跨标签去重规则。读取提示后打开准确`account?section=agents&id=<taskId>`，不依赖任务在第一页。`notificationPermissionView`把Mist的`account`路由映射到权限真源`account-settings`，不扩大其他模块权限；关闭小竹建议不会隐藏待本人处理的任务提醒。
- **界面内回程**：标为已读只表示已经查看，不能回答问题、确认提议或重启任务。本人从原任务补答或确认恢复；敏感业务仍回本人确认与原岗位门禁。恢复故障时立即恢复原业务检查点，清除旧暂停提示；未核对结果不自动重做。
- **核验边界**：独立本地实际模型和真实界面完成故障提醒、本人恢复、缺资料新提醒、答复、回源后结束新提醒、准确报告与通知中心已读检索。原暂停任务和已读在重启后保持，同公司管理员界面不显示他人提醒，临时凭据撤销；完整模拟业务摘要及远端写计数保持。实际模型曾尝试答复后直接结束，服务端阻断，重新读原资料后才结束。声音规则有定向回归，未以浏览器自动播放政策下的测试代替用户实际听感；时间/资料条件等待及非邮箱自动规则分别见6.3.1–6.3.2、6.4.1；跨日观察、系统级推送和更多客户端实机项单列，发布以GO-LIVE为准。

## 7. 员工教学体系

- **课程源**：`wiki/lessons/*.json`（步骤、问答、失败恢复、SOP、链路位置、下一课）+ `wiki/assets/lessons/<capture>/`（真实界面帧与 `capture.json` 目标框）。采集脚本 `scripts/manual-capture.mjs` 在独立本地 Mist 演示种子上用正确岗位实际操作；不直接改数据库制造状态。
- **播放器**：`scripts/manual-lesson.mjs`（聚光、推近、光标与输入、暂停/上一步/下一步/重播、热点练习——练习是预设动作，不提交业务）。站点 `scripts/wiki-build.mjs`、`scripts/manual-site.ts`（开发 `/manual/`，构建 `dist/manual/`）。
- **登记与核验**：`scripts/manual-catalog.mjs#readLessonCatalog` 校验结构与素材，计算内容摘要 `contentSha256`；采集提交号（`capture.json#provenance`）、播放核验与员工验收（课程 `verification`）分别登记，内容变化后自动变为需复核。`npm run wiki:check -- --strict-lessons` 只守结构，不代表教学通过。
- **播放核验**：`scripts/manual-playback-check.mjs <课程ID> [--register]` 在本机 `/manual/` 用真实 Chromium 核验画面、热点、演示、练习、键盘、链接与搜索、窄屏与深色、图片失败重载；`--register` 仅在全部通过且源码已提交时写回 `verification.playback`。采集脚本 `manual-capture.mjs` 在应用源码与提交一致时写 `capture.json#provenance`。
- **覆盖矩阵**：`wiki/matrix/coverage.json`（业务任务 × 岗位 × 业务模式 × 页面 × 命令 × 课程 × 文字章节）+ `scripts/manual-coverage.mjs` 校验页面与命令仍存在、课程全部登记，并按证据推导教学状态（待实现 / 未核对 / 待录制 / 播放待验 / 员工待验 / 变更后待复核 / 已验证），生成 [`docs/manual-coverage.md`](manual-coverage.md)。改业务后运行 `npm run manual:coverage`。
- **素材禁令**：不使用青屿公司、小组、业务库及其旧截图/GIF，不使用 Panda 真实业务资料；素材不得含密钥、真实客户或资金资料、本机私有路径及开发账号选择器。

## 8. 本地开发与验证

- 启动：`npm run dev:mist`；切换本地演示岗位 `POST /api/mist/session {profileId}`（仅本地模式）。PDF 生成需要 `BAMBOOK_PDF_BROWSER_PATH` 指向可用 Chromium（写在不入库的 `server/.env.local`）。
- 检查：`npm test`（前端）、`cd server && npm run test:mist`、`npx tsc -p tsconfig.mist.json --noEmit`、`npx tsc -p server/tsconfig.json --noEmit`、`npm run mist:check`；何时跑全量见 `AGENTS.md`。教学相关：`npx vitest run scripts/manual-*.test.ts`、`npm run wiki:check`、`npm run manual:coverage`。
- 部署：开发环境由实施 Agent 统一发布（`npm run dev:deploy`），正式环境须单独授权。

## 9. 实现记录（带日期，按源码复核后使用）

### MCP 与员工教学入口（2026-10-31建档，2026-11-01对齐）

- Mist标准MCP以 `docs/mist-atelier/work-assistant-plan.md` 第14节和 `server/src/mist/agentMcp.ts` 为准，旧Agent运行时和历史白名单不是当前接口口径。当前10个工具（含审计、自动收件状态与任务控制）、类型化命令目录、27类显式读取对象；预演和执行共用账号权限、行级范围与业务门禁，敏感动作进入本人提议确认。
- 员工从顶栏或账号页「使用手册」打开 `/manual/`。真实界面引导课是 `wiki/lessons/*.json` 与对应采集帧，当前35课、238步、273张图；`wiki/pages/` 六篇参考说明单列。课程素材齐全、播放器核验、业务流程核验和员工认可分别记录，不互相代替。
- `scripts/manual-catalog.mjs` 校验结构、坐标、素材与交接引用，并给课程内容摘要。`wiki:check --strict-lessons` 只守结构；课程播放/员工验收及实际采集版本保持独立声明。现有35课采集版本已登记：13课为51ccc0a7、22课为27c0a670；播放核验登记为通过，业务与员工验收须分别核对。构建输出 `manual-version.json`，实际采集提交与素材Git变更不混用。
- `scripts/manual-site.ts` 在开发按需提供独立页面，生产把同一快照输出到 `dist/manual/`，不把图片导入业务主脚本。播放器只初始化可见课程，离开后停止动画；图片按课程摘要分版本目录，等待实际加载后播放，失败提供重载，不展示虚假的完成。
- MCP外部互通：官方客户端2.4.0已在独立本地HTTP和真实Mist界面完成结算提交→财务提议→本人确认→MCP读回。执行必填稳定`requestId`，重试不换编号；敏感提议复用原说明回放，确认后不再次执行。协议只协商已实现版本，认证GET无SSE时回405；具体契约与未覆盖客户端见工作助手方案第14节。
- Agent审计基础：`agentAudit.ts` 生成脱敏原命令及实际字段差异，`repository.ts` 与原请求同事务追加独立内部审计回执。`mist-revision:agent-audit:<原请求编号>` 沿用旧版已保护的服务端编号空间，普通业务回执不增私有字段，回退也不附带泄漏。普通委托办理及本人确认/拒绝保留来源会话；失败/预演/幂等重放不重复。公开回执防御性剥离 `__agentAudit`，内部编号禁止公开读取或占用；旧记录不补造，查询不能直接返回内部JSON。
- 当前自助连接/续签/撤销、长期服务身份与密钥、Agent审计查询/页面已分别交付，见第6节。持久任务控制见6.3；平台执行器见6.4。本人界面提醒见6.5。仍待：周期与条件等待、更多实际客户端、后续业务教学覆盖、视频导出与员工上手验收。HTML教学设计制作由另一Agent负责，Code Wiki与SOP文字由本聊天维护。

### 发布边界核验：采购币种与扣费月末归属（2026-10-31）

- 采购表单及 typed API 共用 `server/src/shared/mistProcurementCurrency.ts`。当前产品规则对明确标记为中国大陆的供应商要求 CNY；未知国家不猜测，境外和港澳台不据此限制。`mistFulfillment.ts` 在保存草稿、提交及批准时重新检查当前供应商；退回仍可执行。询价定标和换供应商通过同一保存命令校验，失败不改变原合同。历史已批准合同不自动换币或重定价。回归入口：`mistProcurementCurrency.test.ts`、`mistSourcing.test.ts`。
- 银行扣费及其冲回按北京时间业务日期参与月末应收余额，不能直接截 UTC 字符串，也不能用当前已冲回状态改写历史月末。真源为 `mistFxRates.ts#fxRevaluationPreview`，回归覆盖月末 16:00 UTC、显式 +08:00 和跨年边界，见 `mistFxReval.test.ts`。
- `ApprovalsPage.tsx` 的窄屏详情须从传入记录路由初始化打开状态；外壳会在审批记录路由变化时重新挂载页面。`runtime/reviews.test.tsx` 按同样挂载方式验证打开、关闭及重新打开，不以桌面预览代替手机详情可达性。
- 本轮验收仅覆盖发布变更、相关链路及独立本地演示；没有访问共享公司业务数据，不表示全系统人工验收或员工手册全部完成。该次发布时教学为27课、164步、191张图（当前数量见第7节）；旧35模块/6章检查不统计这些课程，不能据此判定新版覆盖率。

### 当前实现导航：内部供料与退料财务（2026-10-30）

本节面向维护者及 Agent；员工操作说明见 [`wiki/pages/`](../wiki/pages/)。操作手册描述岗位任务和界面，技术 Wiki 记录调用链、权限、状态约束、测试与已知缺口；两者随业务改动分别更新，不把模拟走查日志放入员工正文。下文未提到的历史章节须重新核验，不代表当前实现。

**教学源限制（2026-10-30 最新）**：用户已禁止继续使用青屿小组/库，历史实测仅作历史证据，不代表继续操作许可；旧库截图/GIF 已从员工版撤下。当时 `wiki/lessons/*.json` 的27课使用独立本地Mist演示种子的真实界面帧，播放器不连接业务后端；热点及预设输入/选择效果、问答和SOP用于学习。采集和业务验证仍须采用合适的已授权场景，不能自动恢复被禁用的青屿库。

#### 内部面料分配与交接

- **完整内供与分批票据核算（2026-11-14，适用于当前成本口径）**：`mistPayables.ts#purchasePrepaymentAppliedMinor/purchasePrepaymentAvailableMinor/payableBills`分别跟踪结算已确认抵扣、剩余可抵预付及关联票据抵扣，不把抵票再记一次现金。最后一批数量加已确认结算数量达到合同量时，`FinanceSettlements`自动带最终标志，财务每笔确认重新签字。`mistOrderCost.ts#orderActualCost`按到票和未到票分列成本，内部采购通过`internalFabricCostShare/financialMaterialCostBasis`归最终订单；无加成且已全部转给成衣、没有来源余料时，来源内部单的未分摊成本为0，成衣只计一次该采购成本，内部不生成外部应收。当前核算沿价税合计口径、退税单独列示，不擅自从已到票成本再扣一次票面税额；未到票加工及未开票销售仍保留暂估标志。角色裁剪和税基限制不因已结算解除。
- **供应商一票多合同（2026-11-14，现行接口）**：`payable.bill.register`的`lines`按同供应商、同币种的各合同保存本票金额，并分别关联本合同已确认的`settlementId`；票面`taxAmount`在整票保存一次。`mistOrderCost.ts#orderActualCost`按各合同对应金额归集，不把整张`bill.amount`重复计到每个合同；内部供料成本仍按准确分配归最终订单。票据形成应付不产生现金，预付按对应合同抵扣，不借用其他供应商的预款；税基与专票原件权限覆盖全部关联合同。旧票/结算/现金不重写，当前业务实测及发布状态见GO-LIVE。

- **待点清的结算数量（2026-11-14，单页增量待发布）**：`FinanceSettlements.tsx#SettlementSubmitDialog`在直送未点清时从`materialDeliveryRows`展示原交付总量、已点收与待点收；不把扣除已拒收后的临时收货数标成确认实收。点清后才按收货记录的合格数量展示“实收”并允许勾选。`settlementReceipts/assertSettlementReceiptsCounted`的服务端整笔点清规则保持不变，显示修复不改业务数量或核销。`FinancePayables.test.tsx`覆盖部分点收兼有拒收、补点清后的选择/数量切换。

- **直送接收与原件（2026-11-14，分支待发布）**：`scopedFabricAccess`同时返回仓库发料与供应商直送的最小交接记录；`MaterialDeliveryPanel`按交接展示只读送货依据。当前有订单读写权的准确接收人通过`scopedMaterialDeliveryFileIds`获得该笔直送附件的元信息、下载和有界正文权限，仍经过印章/敏感原件/同字节限制；来源报价、合同和其他交接文件不因此开放。办理点收时，仓储只承认该接收记录引用；`scopedWriteViolation`按四位小数精确验证追加点收及对应拒收差量，来源采购仅允许匹配的`received`差量、来源订单仅允许派生状态/色调；价格、附件、其他条目和旧点收不得改写。新回归覆盖部分接收/拒收、旧式整笔确认、来源字段篡改、其他成员与权限收回。该授权不写入业务状态，既有业务门禁继续由`confirmMaterialDelivery`复核。

- **直送的跨组目标（2026-11-14，分支待发布）**：`scopedMaterialDeliveryTargets`按当前可写、已批准/发出/供方确认的来源采购，复用`materialDeliveryTargets`派生响应专用候选；`materialDeliveryTargets[purchaseId]`只含目标编号值、加工合同/工厂标签、剩余量和来源质量阻断，不开放目标订单/采购/生产正文或金额。仓储仅为`fulfillment.materials.deliver`及供应商路径的`fulfillment.procurement.receive`放行本次合法目标引用，业务层继续重验分配、数量、质量和接收资格；取消分配或改用其他目标仍拒绝。响应按当前采购读取/办理权限和可见来源过滤，小组视角再按保留采购过滤；不存业务状态。采购交付弹窗消费该最小候选，质量阻断不能提交直送。回归见`materialCrossGroupRepository.test.ts`、`ProcurementPage.test.tsx`、`teamView.test.ts`。

- 当前页面入口为 `dev-ui-preview/mist-atelier/app/main.tsx` → `ReferenceApp.tsx`；分配与点收界面分别在 `pages/InternalFabricPanel.tsx`、`pages/MaterialDeliveryPanel.tsx`，库存入口在 `pages/modules/InventoryPage.tsx`，开产核对在 `pages/productionGate.ts`。
- 业务真源在 `server/src/shared/mistInternalFabric.ts`。成衣订单条目使用有效分配指向面料订单；仓库发料记录与接收点收保留独立历史，旧分配版本的交接不得用于新版本的发料限额或短结判断。
- 行级范围按 `server/src/shared/mistDataScope.ts` 与 `server/src/mist/repository.ts` 执行。指定接收人通过响应中的 `scopedFabricAccess` 获取目标条目的最小候选、门禁和交接摘要；隐藏来源订单的商业信息不因此公开。接收动作在服务端重新核对身份、来源、状态和写入范围。生产页展示该条目的服务端门禁摘要，放行仍以服务端校验为准。
- 针对性回归入口：`server/src/mist/materialCandidateRepository.test.ts`、`server/src/shared/mistMaterialCrossGroup.test.ts`、`server/src/shared/mistMaterialShortClose.test.ts`、`dev-ui-preview/mist-atelier/app/pages/productionGate.test.ts`。
- **产前样跨组门禁（2026-10-30）**：`productionSampleRequirements` 比对产前样与当前物料计划；接收人看不到面料来源时，不能在裁剪状态里重新计算指纹并据此声称“未登记”。`scopedFabricAccess` 在接收人具有订单读写、生产/产品/QC 读取权限时，按该接收人的订单条目和生产分支返回最小样品门禁状态；来源商业资料和报告正文不包含在摘要中，任务与样品 ID 只在相应行可见时返回。开产仍以服务端完整状态核验，物料计划修改后旧样品不能用于放行。青屿模拟通过报告、需求方采用及业务接续后，原生产页回读产前样已确认；此为 M 码样品的模拟评审，不代表生产已放行或全部实物已检验。

- **QC报告草稿来源（2026-11-17，分支待发布）**：`QcWorkbenchPage.tsx#qcReportSource/checkedSource`在报告编辑打开时保留任务及准确实物的质量依据，复核与最终保存均比较当前来源并绑定同快照版本；同步改变后保留输入并要求重开。`repository.ts#qcReportReadKeys`在过期版本自动合并前核对任务、实物或对应生产事实/条目变更，冲突409且不留成功回执，无关待办更新仍允许合并。回归含`QcWorkbenchPage.test.tsx`、`workspaceConflictRetry.test.ts`及同名PG用例；独立本地原生双角色已验证同步拒绝、断同步409、恢复后旧稿拒绝、重开当前质量版次报告及无关更新合并，未改原商业数量或既有终检。

#### 隔离处置与无补偿财务核对

- 隔离退料从库存批次送复检，报告和处置保留来源；仓库实物退供/报废不自动改写原采购结算或形成退款。库存交互见 `pages/modules/InventoryPage.tsx`，财务界面见 `pages/FinancePayables.tsx`，规则与响应投影见 `server/src/shared/mistPayables.ts`。
- 已实现路径为负责人记录不追偿决定，具有相应权限的另一财务人员核对无补偿并可撤回；参考货值不是新付款或自动损失凭证。供应商补偿、退款、红字发票等其他分支不能据此假定已实现或已验收。
- 模拟实页证据：2026-10-30 青屿公司的两笔各 2 米退供、报废及无补偿核对；4 米重新采购后跨组点收。该证据覆盖这些具体分支，不代表全部场景验收。测试入口为 `server/src/mist/financialDisposalRepository.test.ts` 和 `server/src/shared/mistFinancialDisposalReview.test.ts`。

#### 采购结算、供应商票据与付款

- 员工实际步骤见 `wiki/pages/70-采购结算票据与付款.md`；业务入口在 `pages/FinancePayables.tsx`，账户归属与流水入口在 `pages/FinancePage.tsx`，结算、票据、付款申请及分配规则见 `server/src/shared/mistPayables.ts`，公司银行账户处理见 `server/src/shared/mistAccounts.ts`。
- 结算由业务提交、财务复核；按结算登记应付后，业务申请付款、主管审批、财务登记实际付款及票据分配。付款流水未归属账户时不计入银行账户余额，须按实际凭据归属；`登记实付`记录已发生付款，不连接银行发起转账。
- 青屿模拟仅验证本次收货 4 米、单价 16 元的完整结算及模拟普通发票、付款审批、实付分配与模拟账户归属；原采购结算与其他租户保持不变。其他税种、争议扣款、冲回和真实银行凭据不属于此次验收。
- 青屿内部样衣加工另按实收 2 件×35 CNY 完成结算、模拟到票与成衣主管审批，再由财务登记模拟付款和账户归属；原有应付记录逐条保持。实际核算明细含加工 70 CNY、内部面料 64 CNY，共 134 CNY，没有把预算当作收入。

#### 内部成品交付：服务端基础与未覆盖部分（2026-10-30）

- `server/src/shared/mistInternalDelivery.ts` 维护内部成品交付、指定接收账号逐笔点收、点收冲正、实际拒收退回及未接收交付撤回。`mistWorkspace.ts` 接入 `order.internal.*`，内部成品完工后使用「待内部交付」，由实际点收派生「待内部接收 / 部分内部交付 / 内部交付完成」；已有内部面料分配仍沿原交接路径。#554 为服务端基础；后续本地页面代码已接入，尚未部署或完成真实界面验收，不作为已验收员工功能宣传。
- 工厂回交和最终需求方点收是独立事实。交付必须引用准确生产分支的供应商直接回交或普通成品出库；要求最终完工和当前有效生产 QC。四位小数数量使用整数精度校验；未实际退回的拒收货仍占用来源，记录实际退回后才可再次交付。交付不自动增减库存或改写采购、票据、付款、外贸出运；仓库实物退库仍须在库存独立办理。
- 批准约定里的内部接收负责人为自由文字，保留作约定；本次接收账号必须从当前在用公司成员明确选择，不按名字推断身份。发起人须有订单写入及订单、生产、采购读取权，成品出库来源另须库存读取权。**本轮纠正 #554 的权限缺口**：内部交付操作须同时有 `orders:read`、`orders:write`；点收和冲正还须准确指定接收人身份，只有读取权仍为只读。创建交付时由 `repository.ts` 重载接收人在本公司的有效岗位、个人授权和部门资格，缺少办理权限时拒绝创建任务。跨组只投影该交付记录，不因点收开放隐藏来源订单、生产或商业账务。
- `mistDataScope.ts#scopedWriteViolation` 仅为准确指定交付的点收历史及准确来源订单的派生状态/色彩提供受限写入例外；数量、接收身份、来源、合同及其他隐藏记录仍受保护。`repository.ts` 刷新当前成员资格、执行行级范围和幂等回执校验。每次命令均通过 `assertInternalDeliveryIntegrity` 保护在用交付来源、实际完工和订单数量，禁止同一分支内部交付与有效外贸出运重复占用；冲正及撤回保留审计，不删除原记录。
- Mist 页面为 `pages/InternalDeliveryPanel.tsx`：订单详情提供内部交付记录和独立分步登记表；`orders?section=internal-deliveries` 处理本账号被指定的接收，携带准确交付 ID 打开详情。实际导航目标使用已登记的 `orders`，不能发出未登记的 `orders/list` 页面。点收/更正/退回保留原请求版本及失败输入，切换账号、工作区或交付记录关闭旧表单；选择来源保留地点和原始依据，避免同日同量记录无法辨认。
- 交付待收任务由实际点收派生完成，拒收未退部分交回当前订单负责人跟进。`HomePage` 对这些任务只提供打开业务记录，`task.complete` 也拒绝手工改完成状态，不能绕过实物点收。`orderLineTrack.ts` 按实际内部接收显示末阶段，内部已交付不继续计入在途或提醒外贸出运；外部订单保留出运口径。
- 针对性入口：`server/src/shared/mistInternalDelivery.test.ts`、`server/src/mist/internalDeliveryRepository.test.ts`、`pages/InternalDeliveryPanel.test.tsx` 及相关订单/首页测试，完全使用独立内存资料，不读取任何公司库或备份。仍待实际分岗验收、视觉验看及教学素材；若接收人员离职或需要交付后换人，不能冒用原账号，应先补明确的接收改派规则与留痕流程。
- 内部订单核算口径（2026-11-01 已修）：`orderActualCost` 对 `governance.contract.kind==='internal'` 返回 `internal:true` 与 `costCny`（采购+费用），`marginEx/marginIn` 为 null、退税为 0，即使其采购票据进了退税申报也不归属本单。`OrderActualCostPanel` 与 `CostPage` 对内部订单只显示实际成本；毛利、收入汇总只含对外订单，内部订单成本单独列示，CSV 增加“类型”列。测试：`mistOrderCost.test.ts`、`OrderActualCostPanel.test.tsx`、`CostPage.test.tsx`。
- 离职/调岗交接改派内部交付（2026-11-01）：`handover.account` 调 `reassignInternalDeliveryReceiver`，把原接收人名下未撤回且仍有待接收数量的内部交付改给新负责人，同步待接收任务，`reassignments` 留原接收人、时间与原因；已点收完的不动。点收权按当前 `receiverId` 校验，原接收人随之失去点收权。测试：`mistInternalDelivery.test.ts`、`MemberHandover.test.tsx`。

#### 生产跟进与教学素材

- 青屿内部样衣在 2026-10-30 实页验证放行、进度更新、工序拖动、最终完工 2 件及 M/L 各 1 件模拟生产 QC；加工合同实收回交 2 件。生产百分比、最终完工、生产 QC 和加工回交是独立事实，不以更新进度替代最终点数或检验。
- 员工学习入口为应用顶栏及账号页的「使用手册」→ `/manual/`；标准构建输出 `dist/manual/`，独立打开并按需加载图片，不占业务首屏脚本。离线版为 `wiki/site/index.html`。旧 `wiki/pages/55-开产跟进与完工-SOP.md` 等六篇仅作待完善参考，青屿来源的十段旧 GIF 已撤下，不能沿历史记录重新加入员工交付。`manual-media.mjs` 的主动播放与静态封面工具保留，但不代表当前已有合格业务动画。
- 本节记录时27课包括报价到订单10课、成品采购4课、采购结算与付款13课，共164步/191张WebP，均有对应采集清单。播放器提供聚光、推近、光标和输入展示、可控播放、热点练习和岗位SOP；练习使用预设动作，不提交业务或验证自由填表。后续定金、产前样、生产/QC、出运、收汇及结汇/退税课程、视频导出及员工上手验收尚待完成。
- `scripts/manual-catalog.mjs` 校验课程/采集/图片/交接引用，并将实际采集版本、素材Git变更与播放/员工验收声明分开；当前缺失的采集版本保持未知。核验内容摘要漂移后显示需复核。`wiki-check --strict-lessons` 守结构而不自动判定培训通过；旧Markdown35模块/6章统计单列。构建生成 `manual-version.json`，只发布引用图片及无个人资料的元数据，图片URL携带内容摘要。

> 上述记录中“青屿”相关内容是 2026-10-30 前的历史模拟证据。用户已禁止继续使用青屿公司、小组、业务库及旧素材，这些记录不构成继续访问或复用素材的许可。
