# 组件 API（自动生成，勿手改）

> 由 `node scripts/gen-mist-docs.mjs` 用 TypeScript AST 从源码生成。通用组件从 `components/mist` 引入；生产适配层从 `components/mist/connected` 引入。Props 类型在所属文件同表列出。

## 外壳 / 页面框架 · `components/mist/shell.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `FLOATING_DROPDOWN_SELECTOR` | — | — |
| `isOverlayNodeVisible` | — | `(node: HTMLElement): boolean` |
| `isFloatingRoleOverlay` | — | `(node: HTMLElement, excludeSelector?: string): boolean` |
| `hasVisibleTooltip` | — | `(): boolean` |
| `hasVisibleFloatingDropdown` | — | `(excludeSelector?: string): boolean` |
| `useMistPortalTarget` | — | `()` |
| `MistRoot` | Mist 作用域根节点。所有 Mist 组件必须在它里面（token 只在此作用域生效）。 theme 不传 = 跟随宿主（html.dark / [data-theme=dark]）。 | `({ theme, children, className, style }: { theme?: ThemeMode; children: React.ReactNode; className?: string; style?: React.CSSProperties })` |
| `useHotkey` | 全局快捷键：useHotkey('k', open, { meta: true }) → ⌘K / Ctrl+K | `(key: string, handler: (e: KeyboardEvent) => void, opts: { meta?: boolean; shift?: boolean } = {})` |
| `NavItem` | — | `type NavItem = { id: string; label: string; icon: LucideIcon; count?: number };` |
| `NavSection` | — | `type NavSection = { id: string; label: string; items: NavItem[]; defaultClosed?: boolean };` |
| `SidebarPresentationProps` | — | `type SidebarPresentationProps = { sections: NavSection[]; activeId: string; onNavigate: (id: string) => void; onPrefetch?: (id: string) => void; collapsed: boolean; onToggleCollapsed: () => void; workspace?: { symbol: string; lead?: React.ReactNode; name: string; caption?: string; onClick?: () => void; expanded?: boolean; disclosure?: React.ReactNode }; account: { name: string; identityKey?: string; caption?: string; avatarUrl?: string; onClick?: () => void }; onSearch?: () => void; assistant?: { title: string; text: React.ReactNode; activityLabel?: string; onClick: () => void }; };` |
| `MistSidebarPresentation` | 侧栏（纯展示，无数据依赖）。生产环境用 MistSidebar（已接好模块注册表与权限）。 | `({ sections, activeId, onNavigate, onPrefetch, collapsed, onToggleCollapsed, workspace, account, onSearch, assistant }: SidebarPresentationProps)` |
| `Crumb` | — | `type Crumb = { label: React.ReactNode; preserveLabel?: boolean; onClick?: () => void; mono?: boolean; hideOnMobile?: boolean };` |
| `MistTopbar` | — | `({ crumbs, scrolled, sync, theme, onToggleTheme, onSearch, notifications, onAsk, extra, onBack, backLabel = '返回' }: { crumbs: Crumb[]; scrolled?: boolean; sync?: { state?: 'ok' \| 'syncing' \| 'offline'; text: string; onClick?: () => void; expanded?: boolean }; theme?: ThemeMode; onToggleTheme?: () => void; onSearch?: () => void; notifications?: { unread: boolean; onClick: () => void }; onAsk?: () => void; extra?: React.ReactNode; onBack?: () => void; backLabel?: string; })` |
| `MistAppShell` | 整站外壳：侧栏 + 圆角画布（顶栏 + 滚动区）。 children 放 <MistPage>。scrollKey 变化时滚动回顶部（切换页面时传 view id）。 notices：外壳级状态（读取失败、待核对请求、公司管理模式等）。浮在顶栏下方、盖住内容顶端，不进入页面流， 出现或消失时页面标题与模块不移动。页面内与具体对象相关的提示仍由页面自己放。 | `({ sidebar, topbar, collapsed, children, scrollKey, notices, onCloseNotices }: { sidebar: React.ReactNode; topbar: (scrolled: boolean) => React.ReactNode; collapsed?: boolean; children: React.ReactNode; scrollKey?: string; notices?: React.ReactNode; onCloseNotices?: () => void })` |
| `MistPage` | 页面容器：最大宽 1240，入场动画。width='narrow' 用于表单/设置，'wide' 用于看板。 | `({ children, width }: { children: React.ReactNode; width?: 'narrow' \| 'wide' })` |
| `PageHeader` | 页头：eyebrow（所属分组）+ 标题 + 一句话说明 + 右侧操作（最多 1 个 primary）。 | `({ eyebrow, preserveEyebrow, title, preserveTitle, description, preserveDescription, actions, variant }: { eyebrow?: React.ReactNode; preserveEyebrow?: boolean; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; actions?: React.ReactNode; variant?: 'greeting' })` |
| `BackLink` | — | `({ children, onClick, onTopbarBack, guideKey }: { children: React.ReactNode; onClick: () => void; onTopbarBack?:()=>void; guideKey?: string })` |
| `Toolbar` | — | `({ children, right }: { children?: React.ReactNode; right?: React.ReactNode })` |
| `MistSplash` | 启动画面（应用首次加载）。 | `({ visible }: { visible: boolean })` |

## 接入真实 App 的适配层 · `components/mist/connected.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `MistSidebar` | — | `({ currentView, onViewChange, isCollapsed, setIsCollapsed, allowedViews, onOpenSearch, onOpenAssistant, onOpenAccount, workspace }: SidebarProps & { onOpenSearch?: () => void; onOpenAssistant?: () => void; onOpenAccount?: () => void; workspace?: { symbol: string; name: string; caption?: string }; })` |
| `getMistCrumbs` | 面包屑：[分组, 模块名, ...extra]。extra 用于详情页编号。 | `(view: View, extra: Crumb[] = [], onModuleClick?: () => void): Crumb[]` |
| `useMistEnabled` | 新外壳开关。默认开启；localStorage['bambook.mist'] = '0' 或 URL `?mist=0` 回到旧外壳（便于对比/回滚）。 全部模块迁移完成后删除开关与旧外壳分支。 | `(): boolean` |
| `MistAppFrameProps` | — | `type MistAppFrameProps = { currentView: View; onViewChange: (view: View) => void; isCollapsed: boolean; setIsCollapsed: (v: boolean) => void; isDarkMode: boolean; onToggleTheme: () => void; allowedViews?: SidebarProps['allowedViews']; onOpenSearch?: () => void; onOpenAssistant?: () => void; onOpenAccount?: () => void; topbarExtra?: React.ReactNode; notifications?: { unread: boolean; onClick: () => void }; extraCrumbs?: Crumb[]; onModuleCrumbClick?: () => void; sync?: { state?: 'ok' \| 'syncing' \| 'offline'; text: string }; workspace?: { symbol: string; name: string; caption?: string }; children: React.ReactNode; };` |
| `MistAppFrame` | 真实 App 的整站外壳：MistRoot + Toast + 侧栏 + 顶栏 + 滚动画布。 在 App.tsx 里用它包住「当前页面内容」，替换旧的 <Sidebar> + <main>。详见 docs/mist-atelier/05-migration-playbook.md。 主题跟随宿主：App 继续维护 html.dark，这里只把 isDarkMode 传给顶栏用于切换按钮图标。 // mist-allow: 适配旧 App 的主题状态 | `(p: MistAppFrameProps)` |

## 原子组件 · `components/mist/primitives.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `plainText` | 取 ReactNode 中的纯文本（用于截断时的 title 完整文本）。 | `(node: React.ReactNode): string` |
| `revealTruncatedTitle` | 文字被省略号截断时，悬停补上 title 显示完整文本（data-full-text 提供原文）。 | `(e: React.PointerEvent<HTMLElement>)` |
| `IconProps` | — | `type IconProps = { icon: LucideIcon; size?: Exclude<Size, 'md'> \| 'md'; className?: string; label?: string };` |
| `Icon` | 统一图标：lucide 线性图标，描边 1.5。size: xs 13 / sm 15 / md 18(默认) / lg 22 | `({ icon: I, size = 'md', className, label }: IconProps)` |
| `ButtonVariant` | — | `type ButtonVariant = 'primary' \| 'secondary' \| 'quiet' \| 'danger' \| 'ai' \| 'white' \| 'glass';` |
| `ButtonProps` | — | `type ButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { variant?: ButtonVariant; size?: 'sm' \| 'md' \| 'lg'; icon?: LucideIcon; iconRight?: LucideIcon; block?: boolean; loading?: boolean; children?: React.ReactNode; };` |
| `Button` | — | `forwardRef<HTMLButtonElement, ButtonProps>` |
| `IconButtonProps` | — | `type IconButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { icon: LucideIcon; label: string; preserveLabel?: boolean; size?: 'sm' \| 'md'; dot?: boolean; count?: number };` |
| `IconButton` | 纯图标按钮。label 必填（无障碍 + tooltip）。dot = 右上角红点（未读通知）；count > 0 时改为数字角标（待处理条数）。 | `({ icon, label, preserveLabel = false, size = 'md', dot, count, className, type = 'button', ...rest }: IconButtonProps)` |
| `TextLink` | — | `({ icon, iconRight, preserveLabel = false, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; iconRight?: LucideIcon; preserveLabel?: boolean })` |
| `Pill` | 状态标签（只读）。带圆点；plain 去掉圆点。tone 语义见 docs/03-components.md#状态色 | `({ tone = 'neutral', plain, preserveLabel = false, children }: { tone?: Tone; plain?: boolean; preserveLabel?: boolean; children: React.ReactNode })` |
| `Chip` | 筛选芯片（可点击，打开下拉）。label 灰，value 加粗。 | `({ label, value, icon, iconRight, pressed, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: React.ReactNode; value?: React.ReactNode; icon?: LucideIcon; iconRight?: LucideIcon; pressed?: boolean })` |
| `Tile` | 图标底块（统计卡、关联列表、空状态用） | `({ icon, tone, size, children }: { icon?: LucideIcon; tone?: Tone; size?: 'sm' \| 'md'; children?: React.ReactNode })` |
| `AIBadge` | AI 紫藤色徽标 | `({ icon = AssistantEyes, size }: { icon?: LucideIcon; size?: 'md' \| 'lg' })` |
| `Kbd` | — | `({ children }: { children: React.ReactNode })` |
| `Option` | — | `type Option<V extends string> = { value: V; label?: React.ReactNode; icon?: LucideIcon; ariaLabel?: string; ariaControls?: string; count?: number; guideKey?: string; guideLabel?: string };` |
| `Segmented` | 分段器：2–4 个互斥视图（今天/本周、列表/看板）。 | `({ options, value, onChange, ariaLabel, disabled }: { options: Option<V>[]; value: V; onChange: (v: V) => void; ariaLabel?: string; disabled?: boolean })` |
| `useTabNavigation` | 横向标签键盘：tablist 的直接子按钮复用，左右键/Home/End 只移动焦点，原生按钮确认切换。 | `(values: readonly V[], value: V)` |
| `Tabs` | 页面级标签：左右键/Home/End 移动焦点，Enter/Space 或点击切换；Tab 进出只停一项。 | `({ options, value, onChange, ariaLabel }: { options: Option<V>[]; value: V; onChange: (v: V) => void; ariaLabel?: string })` |
| `useAvatarSource` | 预设头像（dicebear:v1:…）按需加载生成器，转为可直接显示的 SVG 地址；普通图片地址原样返回。 | `(src?: string \| null, onError?: () => void): string \| undefined` |
| `avatarInitials` | — | `(name: string): string` |
| `Avatar` | — | `({ name, preserveAlt = true, src, tone, size, identityKey }: { name: string; preserveAlt?: boolean; src?: string \| null; tone?: Tone; size?: 'xs' \| 'sm' \| 'md' \| 'lg' \| 'xl'; identityKey?: string })` |
| `AvatarStack` | overlap：小组头像沿用个人配色，主题框色分隔重叠边缘。 | `({ people, size = 'sm', max = 4, overlap = false }: { people: Array<{ name: string; tone?: Tone; src?: string; identityKey?: string }>; size?: 'xs' \| 'sm'; max?: number; overlap?: boolean })` |
| `CardProps` | — | `type CardProps = React.HTMLAttributes<HTMLElement> & { as?: 'article' \| 'section' \| 'div' \| 'aside' \| 'nav'; tone?: 'ai' \| 'accent'; clip?: boolean; interactive?: boolean };` |
| `Card` | 卡片：纯白/深底面，无描边无阴影。interactive = 整卡可点（悬停变 card-2）。 | `({ as = 'article', tone, clip, interactive, className, children, ...rest }: CardProps)` |
| `CardButton` | 卡片按钮版（统计卡等整卡可点击的场景） | `({ className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>)` |
| `CardHeader` | — | `({ title, sub, preserveTitle = false, preserveSub = false, leading, tools, children }: { title: React.ReactNode; sub?: React.ReactNode; preserveTitle?: boolean; preserveSub?: boolean; leading?: React.ReactNode; tools?: React.ReactNode; children?: React.ReactNode })` |
| `CardBody` | — | `({ children, style }: { children: React.ReactNode; style?: React.CSSProperties })` |
| `CardFooter` | — | `({ children }: { children: React.ReactNode })` |
| `StageProgress` | 阶段进度条：total 段，current 为当前阶段（0 起）。 | `({ total, current, label }: { total: number; current: number; label?: string })` |
| `Meter` | 水平计量条，可叠加多段（例如 已QC + 生产中）。 | `({ segments, caption }: { segments: Array<{ value: number; tone?: Tone }>; caption?: React.ReactNode })` |
| `KeyValue` | — | `({ items }: { items: Array<{ label: React.ReactNode; value: React.ReactNode; mono?: boolean; stacked?: boolean; preserveLabel?: boolean }> })` |
| `Facts` | — | `({ items, cols = 2 }: { items: Array<{ label: React.ReactNode; value: React.ReactNode }>; cols?: 2 \| 3 \| 4 })` |
| `Thumb` | — | `({ src, icon, size, alt = '', preserveAlt = false }: { src?: string; icon?: LucideIcon; size?: 'sm' \| 'md' \| 'lg'; alt?: string; preserveAlt?: boolean })` |
| `ObjectCell` | — | `({ thumb, name, meta }: { thumb?: React.ReactNode; name: React.ReactNode; meta?: React.ReactNode })` |
| `Mono` | — | `({ children, preserve = true, className, style }: { children: React.ReactNode; preserve?: boolean; className?: string; style?: React.CSSProperties })` |
| `EmptyState` | — | `({ icon, title, preserveTitle = false, description, preserveDescription = false, action, compact }: { icon?: LucideIcon; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; action?: React.ReactNode; compact?: boolean })` |
| `Skeleton` | — | `({ width = '100%', height = 12, radius }: { width?: number \| string; height?: number; radius?: number })` |
| `BannerVariant` | 页面内提示，不是弹窗。variant： - inline（默认）：原有色块，用于弹窗内与 AI 建议。 - status：对象的当前状态说明，一行色点 + 短文字，放在标题下方，不染整块背景。 - notice：动手前必须看清的阻断或风险，白底、左侧细色条，保留在原位。 | `type BannerVariant = 'inline' \| 'status' \| 'notice';` |
| `Banner` | — | `({ tone = 'accent', icon, title, preserveTitle = false, children, preserveText = false, actions, variant: requested, live, 'data-voice-banner': voiceBanner }: { tone?: Tone; icon?: LucideIcon; title: React.ReactNode; preserveTitle?: boolean; children?: React.ReactNode; preserveText?: boolean; actions?: React.ReactNode; variant?: BannerVariant; live?: boolean; 'data-voice-banner'?: 'true' })` |
| `Pagination` | — | `({ page, pages, onChange }: { page: number; pages: number; onChange: (p: number) => void })` |

## 表单 · `components/mist/form.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `FormGrid` | 表单栅格：默认两列；字段加 full 占满一行。 | `({ cols = 2, children, style }: { cols?: 1 \| 2 \| 3; children: React.ReactNode; style?: React.CSSProperties })` |
| `FieldProps` | — | `type FieldProps = { label: React.ReactNode; required?: boolean; hint?: React.ReactNode; error?: React.ReactNode; full?: boolean; children: React.ReactNode; htmlFor?: string;group?:boolean };` |
| `Field` | 字段外框：标签 + 控件 + 提示/错误。多控件时用 group，让组名与各控件标签独立；默认单控件标签不变。error 存在时整个输入底变红色 tint。 | `({ label, required, hint, error, full, children, htmlFor,group=false }: FieldProps)` |
| `sanitizePastedNumber` | 清洗粘贴入数字框的文本（全角字符、货币符号/代码、千分位逗号与水平空白）。仅当含噪音且结果合法有限时返回清洗值，否则返回 null 放行原生行为。 | `(raw: string): string \| null` |
| `TextInput` | 单行输入。外层是填充底（无描边），聚焦变强调色浅底。 | `forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & InputBase>` |
| `PasswordInput` | 密码输入：右侧眼睛按钮切换明文显示。按下按钮不夺走输入焦点，光标位置保持不变。 | `forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & Omit<InputBase, 'suffix'>>` |
| `CodeInput` | 分格验证码：逐位输入自动跳格，可整段粘贴，退格回到上一格；填满时触发 onComplete。 | `({ length = 6, value, onChange, onComplete, disabled, autoFocus, ariaLabel = '验证码' }: { length?: number; value: string; onChange: (value: string) => void; onComplete?: (value: string) => void; disabled?: boolean; autoFocus?: boolean; ariaLabel?: string })` |
| `TextArea` | — | `forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement> & InputBase>` |
| `SearchField` | — | `({ value, onChange, placeholder = '搜索', autoFocus, disabled, style }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; disabled?: boolean; style?: React.CSSProperties })` |
| `Checkbox` | — | `({ checked, onChange, label, preserveLabel = false, tone, disabled, ariaLabel, 'aria-label': ariaLabelAttr, preserveAriaLabel = false, name, 'data-ai-sensitive': aiSensitive }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; preserveLabel?: boolean; tone?: 'ok'; disabled?: boolean; ariaLabel?: string; 'aria-label'?: string; preserveAriaLabel?: boolean; name?: string; 'data-ai-sensitive'?: 'true' \| 'false' })` |
| `Switch` | — | `({ checked, onChange, label, preserveLabel = false, disabled, ariaLabel, preserveAriaLabel = false, name, 'data-ai-sensitive': aiSensitive }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; preserveLabel?: boolean; disabled?: boolean; ariaLabel?: string; preserveAriaLabel?: boolean; name?: string; 'data-ai-sensitive'?: 'true' \| 'false' })` |
| `Choice` | — | `type Choice<V extends string> = { value: V; title: React.ReactNode; description?: React.ReactNode; icon?: LucideIcon };` |
| `ChoiceCards` | 选择卡（大单选）：用于「认可 / 需修改 / 不采用」这类关键决策。 | `({ options, value, onChange, cols = 3, ariaLabel, disabled }: { options: Choice<V>[]; value: V; onChange: (v: V) => void; cols?: number; ariaLabel?: string; disabled?: boolean })` |
| `UploadZone` | 上传区：点击或拖拽。onFiles 拿到 File[]。 | `({ title = '拖拽文件到这里，或点击上传', hint, accept, multiple = true, ariaLabel, disabled = false, onFiles }: { title?: React.ReactNode; hint?: React.ReactNode; accept?: string; multiple?: boolean; ariaLabel?: string; disabled?: boolean; onFiles: (files: File[]) => void })` |
| `FormSection` | 表单分节（创建/编辑页）：标题 + 说明 + 内容，节与节之间 1px 分隔。 | `({ id, title, description, children }: { id?: string; title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode })` |

## 滑杆 · `components/mist/Slider.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `SliderProps` | — | `type SliderProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' \| 'value' \| 'defaultValue' \| 'min' \| 'max'> & { value: number; min?: number; max?: number };` |
| `Slider` | Mist 填充滑杆：原生输入负责拖动/键盘，独立轨道与短刻度负责呈现。 | `forwardRef<HTMLInputElement, SliderProps>` |

## 表单操作栏 · `components/mist/formFooter.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `FormFooterTargetContext` | — | — |
| `FormFooterWidthContext` | — | — |
| `FormFooter` | Form actions belong outside the scrolling fields. Standalone previews stay in normal flow. | `({ children }: { children: React.ReactNode })` |

## 数据展示 · `components/mist/data.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `MistDensityContext` | — | — |
| `Column` | — | `type Column<T> = { key: string; header: React.ReactNode; width?: string; align?: 'left' \| 'right'; render: (row: T, index: number) => React.ReactNode; preserveCell?: boolean; sortValue?: (row: T) => string \| number \| null \| undefined; hideOnMobile?: boolean; };` |
| `DataTableSort` | — | `type DataTableSort = { key: string; dir: 'asc' \| 'desc' };` |
| `DataTableProps` | — | `type DataTableProps<T> = { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; selectedKey?: string \| null; onRowClick?: (row: T) => void; onRowDoubleClick?: (row: T) => void; density?: 'compact' \| 'default' \| 'comfy'; empty?: React.ReactNode; footer?: React.ReactNode; loading?: boolean; minWidth?: number; ariaLabel?: string; sort?: DataTableSort \| null; onSortChange?: (next: DataTableSort \| null) => void; sortRowsExternally?: boolean; };` |
| `rowEventFromControl` | — | `(event: React.SyntheticEvent<HTMLElement>): boolean` |
| `sortTableRows` | 复用 DataTable 既有的 ZH_COLLATOR 与 Schwartzian sortValue 逻辑对全量行排序（不修改原数组）。 | `(rows: readonly T[], columns: readonly Pick<Column<T>, 'key' \| 'sortValue'>[], sort: DataTableSort \| null): T[]` |
| `DataTable` | 通用数据表（div grid 实现，行可整行点击）。 - 选中行 = 强调色浅底 + 左侧 3px 指示条（不是描边）。 - 行之间唯一 1px 分隔线。 | `({ columns, rows, rowKey, selectedKey, onRowClick, onRowDoubleClick, density: explicitDensity, empty, footer, loading, minWidth, ariaLabel, sort: controlledSort, onSortChange, sortRowsExternally, }: DataTableProps<T>)` |
| `fitTrack` | 列宽 → grid 轨道。fr 列允许收缩但保留可读的最小宽度（放不下时由 DataTable 降级为隐藏次要列/堆叠，而不是撑宽页面）。 | `(width?: string)` |
| `Sparkline` | — | `({ points, width = 96, height = 28, tone = 'accent' }: { points: number[]; width?: number; height?: number; tone?: 'accent' \| 'ok' \| 'warn' \| 'bad' })` |
| `StatCardProps` | — | `type StatCardProps = { icon: LucideIcon; label: React.ReactNode; value: React.ReactNode; unit?: React.ReactNode; delta?: { text: string; dir: 'up' \| 'down' \| 'bad' }; preserveDelta?: boolean; foot?: React.ReactNode; spark?: number[]; onClick?: () => void };` |
| `StatCard` | 统计卡：大数字用 light 字重。整卡可点 → 跳到对应列表；未传 onClick 时渲染为只读卡片。 | `({ icon, label, value, unit, delta, preserveDelta = false, foot, spark, onClick }: StatCardProps)` |
| `StatGrid` | — | `({ cols = 4, children }: { cols?: number; children: React.ReactNode })` |
| `PipelineItem` | — | `type PipelineItem<V extends string \| number> = { value: V; label: React.ReactNode; count: number; color: string };` |
| `Pipeline` | 阶段漏斗筛选：一排卡片显示每个阶段的数量，点击筛选。color 用 token，如 'var(--mist-warn)' | `({ items, value, onChange }: { items: PipelineItem<V>[]; value: V; onChange: (v: V) => void })` |
| `DonutSlice` | — | `type DonutSlice = { label: React.ReactNode; value: number; color: string; display?: React.ReactNode };` |
| `Donut` | 环形占比图 + 图例。第一段为主值，中心显示其百分比。 | `({ slices, centerLabel, caption }: { slices: DonutSlice[]; centerLabel?: string; caption?: React.ReactNode })` |
| `toneColor` | — | `(t: Tone)` |

## 业务模式 · `components/mist/patterns.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `HeroFocus` | 焦点大卡：首页/工作台「当前最该做的一件事」。一页最多一个。 | `({ tag = '当前焦点', meta, title, preserveTitle = false, description, preserveDescription = false, media, preserveMediaAlt = false, steps, actions, className }: { tag?: React.ReactNode; meta?: React.ReactNode[]; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; media?: { src: string; alt: string }; preserveMediaAlt?: boolean; steps?: Array<{ label: string; state: StepState }>; actions?: React.ReactNode; className?: string; })` |
| `AIBrief` | AI 今日简报：小竹总结的 3–5 条要点 + 提问入口。 | `({ icon, title = '今日简报', sub, items, onAsk, askPlaceholder = '问问这些事的来龙去脉…', onRefresh, refreshing, refreshDisabled, refreshTitle, className }: { icon: LucideIcon; title?: React.ReactNode; sub?: React.ReactNode; className?: string; items: Array<{ strong: React.ReactNode; text: React.ReactNode; onClick?: () => void }>; onAsk?: () => void; askPlaceholder?: string; onRefresh?: () => void; refreshing?: boolean; refreshDisabled?: boolean; refreshTitle?: string; })` |
| `TaskItem` | — | `type TaskItem = { id: string; when: string; urgent?: boolean; title: React.ReactNode; meta?: React.ReactNode; status?: { tone: Tone; label: string }; people?: Array<{ name: string; tone?: Tone }> };` |
| `TaskList` | 待办列表：时间 / 标题+来源 / 状态 / 参与人 / 箭头。 | `({ items, onOpen }: { items: TaskItem[]; onOpen: (t: TaskItem) => void })` |
| `WeekStrip` | 周条 | `({ days, value, onChange }: { days: Array<{ key: string; weekday: string; day: number; dots: number }>; value: string; onChange: (k: string) => void })` |
| `Agenda` | 日程列表。tone: 默认强调色 / ai 紫藤 / mute 灰 / warn 黄 | `({ events }: { events: Array<{ time: string; title: React.ReactNode; meta?: React.ReactNode; tone?: 'ai' \| 'mute' \| 'warn' }> })` |
| `IdentityHeader` | 详情页身份行：缩略图 + 元信息 + 大标题 + 右侧关键人/日期/状态。 | `({ thumb, meta, title, preserveTitle = false, facts, actions }: { thumb?: React.ReactNode; meta?: React.ReactNode[]; title: React.ReactNode; preserveTitle?: boolean; facts?: Array<{ label: React.ReactNode; value: React.ReactNode }>; actions?: React.ReactNode })` |
| `Stepper` | 阶段步进条（横向）：done 浅色勾、now 实心强调色、todo 灰、blocked 红。 | `({ steps, onSelect, ariaLabel = '阶段' }: { steps: Array<{ label: string; state: StepState; caption?: string }>; onSelect?: (index: number) => void; ariaLabel?: string })` |
| `VerticalSteps` | 竖向步骤（创建向导、设置分区导航）。 | `({ steps, current, onSelect, mode = 'step', ariaLabel }: { steps: Array<{ id: string; label: string; done?: boolean; icon?: LucideIcon; guideKey?: string; guideLabel?: string }>; current: string; onSelect: (id: string) => void; mode?: 'step' \| 'page'; ariaLabel?: string })` |
| `FlowSteps` | 流程节点（订单履约 / 出运 / 审批链）。 | `({ nodes }: { nodes: Array<{ label: string; caption?: string; icon: LucideIcon; state: StepState }> })` |
| `TimelineEvent` | — | `type TimelineEvent = { who: string; tone?: Tone; avatar?: string; when: string; text: React.ReactNode; attachment?: { icon: LucideIcon; name: string } };` |
| `Timeline` | 动态时间线（操作日志、沟通记录）。 | `({ events }: { events: TimelineEvent[] })` |
| `Checklist` | 核对清单（出运准备、上线检查）。note 可标红（tone='bad'）。 | `({ items, onToggle }: { items: Array<{ label: React.ReactNode; done: boolean; note?: React.ReactNode; noteTone?: 'bad' }>; onToggle?: (index: number) => void })` |
| `Measurement` | — | `type Measurement = { point: string; standard: number; actual: number; tolerance: number };` |
| `MeasurementTable` | QC 测量事实：标准 / 实测 / 公差条 / 偏差；超半公差提示关注，超出提示偏差。支持零公差和逐行不同公差；不推导总体 QC 结论。 | `({ rows, unit = 'cm' }: { rows: Measurement[]; unit?: string })` |
| `SummaryNumbers` | — | `({ items }: { items: Array<{ label: React.ReactNode; value: React.ReactNode; tone?: Tone }> })` |
| `RelatedList` | 关联对象列表（详情页右栏）。 | `({ items }: { items: Array<{ icon: LucideIcon; title: React.ReactNode; sub?: React.ReactNode; preserveSub?: boolean; onClick?: () => void }> })` |
| `VersionPicker` | 版本选择（R1-A-1 / R2-A-2…）。 | `({ versions, value, onChange }: { versions: string[]; value: string; onChange: (v: string) => void })` |
| `ObjectStage` | 商品展台（抠图 + 浅色舞台）。 | `({ src, alt, preserveAlt = false, size, topLeft, topRight, caption, preserveCaption = false }: { src: string; alt: string; preserveAlt?: boolean; size?: 'md' \| 'lg'; topLeft?: React.ReactNode; topRight?: React.ReactNode; caption?: React.ReactNode; preserveCaption?: boolean })` |
| `SummaryBar` | 单据汇总条（订单/发票/核销页顶部的 3–4 个大数字）。 | `({ items }: { items: Array<{ label: React.ReactNode; value: React.ReactNode; unit?: React.ReactNode; hint?: React.ReactNode; preserveHint?: boolean; hintTone?: Tone }> })` |
| `KanbanColumn` | — | `type KanbanColumn<T> = { id: string; title: string; preserveTitle?: boolean; color: string; items: T[] };` |
| `Kanban` | 看板：支持拖拽改列（onMove）。renderCard 只渲染卡片内部内容。 | `({ columns, itemKey, renderCard, onMove, canMove, onOpen }: { columns: KanbanColumn<T>[]; itemKey: (t: T) => string; renderCard: (t: T) => React.ReactNode; onMove?: (key: string, toColumn: string) => void; canMove?: (t: T) => boolean; onOpen?: (t: T) => void })` |
| `SettingRow` | 设置行：左侧标题+说明，右侧控件。 | `({ title, preserveTitle = false, description, preserveDescription = false, control }: { title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; control: React.ReactNode })` |

## 浮层 · `components/mist/overlays.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `InModalContext` | True inside a Dialog or Drawer: page-level feedback there must stay in the overlay, not go to the shell behind the scrim. | — |
| `useInModal` | — | `()` |
| `useModalFocus` | 顶层浮层独占 Esc/焦点，关闭后回到触发器；允许自身的 portal 菜单与顶层悬浮小竹/引导浮卡。 | `(open: boolean, onClose: () => void, ref: React.RefObject<HTMLElement \| null>)` |
| `Portal` | 浮层统一挂到 .mist-root 内（保证 token 生效），没有则挂 body。 | `({ children }: { children: React.ReactNode })` |
| `DialogProps` | — | `type DialogProps = { open: boolean; onClose: () => void; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; icon?: LucideIcon; tone?: 'accent' \| 'bad' \| 'warn' \| 'ok'; children?: React.ReactNode; footer?: React.ReactNode; width?: number };` |
| `Dialog` | 居中弹窗：只用于需要打断的确认（删除、提交不可撤回操作）。普通编辑用 Drawer 或页内表单。 | `({ open, onClose, title, preserveTitle = false, description, preserveDescription = false, icon, tone = 'accent', children, footer, width }: DialogProps)` |
| `DrawerProps` | — | `type DrawerProps = { open: boolean; onClose: () => void; title: React.ReactNode; preserveTitle?: boolean; sub?: React.ReactNode; preserveSub?: boolean; leading?: React.ReactNode; tone?: 'ai'; size?: 'md' \| 'lg' \| 'xl'; children: React.ReactNode; footer?: React.ReactNode; bodyless?: boolean };` |
| `Drawer` | 右侧抽屉：快速查看/编辑记录、AI 助手。不离开当前列表。 | `({ open, onClose, title, preserveTitle = false, sub, preserveSub = false, leading, tone, size, children, footer, bodyless }: DrawerProps)` |
| `CommandItem` | — | `type CommandItem = { id: string; group: string; label: string; hint?: string; hintMono?: boolean; icon?: LucideIcon; image?: string; keywords?: string; preserveLabel?: boolean; preserveHint?: boolean; run: () => void };` |
| `CommandPalette` | ⌘K 命令面板：搜索跳转 + 操作。↑↓ / Home / End 选择，↵ 执行，Esc 关闭。 | `({ open, onClose, items, query, onQueryChange, placeholder = '搜索开发案、订单、客户，或输入命令…' }: { open: boolean; onClose: () => void; items: CommandItem[]; query?: string; onQueryChange?: (query: string) => void; placeholder?: string })` |
| `Dropdown` | 筛选下拉：portal 菜单；方向键/Home/End 导航，Esc 回到触发器，Tab 接续下一控件。 | `({ label, preserveLabel = false, value, options, onChange, disabled = false }: { label: React.ReactNode; preserveLabel?: boolean; value: V; options: Array<{ value: V; label: string; preserveLabel?: boolean }>; onChange: (v: V) => void; disabled?: boolean })` |
| `ActionMenuItem` | 行内“更多”菜单：图标按钮触发，portal 菜单；方向键导航，Esc 关闭并回到触发器。 | `type ActionMenuItem = { label: string; preserveLabel?: boolean; icon?: LucideIcon; tone?: 'bad'; disabled?: boolean; onSelect: () => void };` |
| `ActionMenu` | — | `({ label, preserveLabel = false, icon, items, className, size = 'sm', disabled = false }: { label: string; preserveLabel?: boolean; icon: LucideIcon; items: ActionMenuItem[]; className?: string; size?: 'sm' \| 'md'; disabled?: boolean })` |
| `ToastProvider` | 在 MistRoot 内包一层即可，任何组件 useToast()('已保存') | `({ children }: { children: React.ReactNode })` |
| `useToast` | — | `()` |
| `ToastScope` | Keep feedback from unconnected reference pages visibly scoped as a preview. | `({ children, prefix }: { children: React.ReactNode; prefix?: string })` |

## AI · `components/mist/ai.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `AssistantChatGuideStep` | — | `type AssistantChatGuideStep = AiGuideStep & { action?: 'highlight' \| 'navigate' \| 'click' \| 'fill' \| 'select' \| 'confirm_gate'; value?: string; requiresConfirm?: boolean; continueAfterMount?: boolean; };` |
| `ChatMessage` | — | `type ChatMessage = \| { role: 'user'; text: string } \| { role: 'assistant'; content?: React.ReactNode; copyText?: string; sources?: string[]; preserveSources?: boolean; actions?: React.ReactNode; guideSteps?: readonly AssistantChatGuideStep[]; } \| { role: 'typing' };` |
| `AiContextSummary` | — | `type AiContextSummary = { pageLabel?: string; recordLabel?: string; statusSummary?: string; roleLabel?: string; };` |
| `AssistantDrawerProps` | — | `type AssistantDrawerProps = { open: boolean; onClose: () => void; messages: ChatMessage[]; onSend: (text: string) => void; suggestions?: string[]; title?: string; sub?: string; icon?: LucideIcon; onExpand?: (draftText?: string) => void; expandDisabled?: boolean; onOpenManual?: () => void; onAttachFiles?: (files: File[], draftText?: string) => boolean \| void; attachmentAccept?: string; contextSummary?: AiContextSummary; guideBusy?: boolean; guideActive?: boolean; onStartGuide?: (steps: readonly AssistantChatGuideStep[]) => boolean \| void; minimized?: boolean; onMinimizedChange?: (minimized: boolean) => void; floatingTrigger?: boolean; onOpen?: () => void; shortcutHint?: string; busy?: boolean; onStop?: () => void; onClear?: () => void; onCopy?: (text: string) => void; onResumeTakeover?: () => boolean \| void; onDismissTakeover?: () => void; voiceCallActive?: boolean; };` |
| `formatAssistantErrorMessage` | 将浏览器原始网络/限流/超时异常统一映射为清晰中文文案，并经 uiText 包装。 | `(error: unknown, fallback = '模型服务暂不可用，请重试'): string` |
| `extractClipboardFiles` | — | `(clipboardData: DataTransfer \| null \| undefined, now = new Date()): File[]` |
| `isPermissionDeniedVoiceError` | 判断语音错误是否属于麦克风权限被拒类错误（用于持久展示 alert 提示，不自动消失）。 | `(error: unknown): boolean` |
| `formatVoiceErrorMessage` | 统一映射浏览器麦克风 / SpeechRecognition / 网络原始报错为清晰中文提示。 - `mode: 'realtime'`（默认）：用于实时语音通话（`personalAgentVoice.ts`），保留详细设备排查指引； - `mode: 'speech'`：用于悬浮小竹抽屉的 `SpeechRecognition` 快捷语音输入，保持既有短文案契约。 | `(error: unknown, mode: 'speech' \| 'realtime' = 'realtime'): string` |
| `AiFloatingTrigger` | 右下角精致 AI 微光悬浮胶囊，供关闭态常驻唤出或最小化折收态复用。 | `({ label = '小竹', preserveLabel = false, icon = AssistantEyes, shortcutHint, onClick, ariaLabel, guideActive, dockHeight: providedDockHeight, }: { label?: string; preserveLabel?: boolean; icon?: LucideIcon; shortcutHint?: string; onClick: () => void; ariaLabel?: string; guideActive?: boolean; dockHeight?: number; })` |
| `AssistantDrawer` | 原地悬浮 AI 伴侣浮窗（Floating AI Copilot，保持 AssistantDrawer 导出名向后兼容）。 不铺设全屏暗色遮罩，打开时底层业务页面仍可直接点击、滚动、录入，实现真正的人机同屏协同。 支持拖动标题栏自由移动、双击标题栏复位右下角、一键最小化折收为右下角微光胶囊。 | `({ open, onClose, messages, onSend, suggestions = [], title = '小竹', sub, icon = AssistantEyes, onExpand, expandDisabled = false, onOpenManual, contextSummary, guideBusy, guideActive, onStartGuide, minimized: controlledMinimized, onMinimizedChange, floatingTrigger, onOpen, shortcutHint, busy = false, onStop, onClear, onCopy, onAttachFiles, attachmentAccept, onResumeTakeover, onDismissTakeover, voiceCallActive = false, }: AssistantDrawerProps)` |
| `AiDrawer` | — | — |
| `AiFloatingCopilot` | — | — |

## 品牌 · `components/mist/MistMark.tsx`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `MistMark` | Bambook 六叶标志。颜色跟随 currentColor（浅色主题白色、深色主题品牌青）。 | `({ className = 'mist-brand-mark', title }: { className?: string; title?: string })` |
| `MistWordmark` | 与网页、桌面和账号邮件共用产品名称。 | `()` |

## 公共类型与工具 · `components/mist/types.ts`

| 导出 | 说明 | Props / 签名 |
|---|---|---|
| `Tone` | Mist Atelier 公共类型。所有组件的 tone 只允许这几种。 | `type Tone = 'neutral' \| 'accent' \| 'ok' \| 'warn' \| 'bad' \| 'ai';` |
| `Size` | — | `type Size = 'xs' \| 'sm' \| 'md' \| 'lg';` |
| `StepState` | — | `type StepState = 'done' \| 'now' \| 'todo' \| 'blocked';` |
| `ThemeMode` | — | `type ThemeMode = 'light' \| 'dark';` |
| `toneAttr` | 把 neutral 转为 undefined，避免多余 data-tone 属性 | `(tone?: Tone)` |
| `cx` | — | `(...parts: Array<string \| false \| null \| undefined>)` |


共 162 个导出声明（125 个组件/函数/值，37 个类型）。重导出别名不重复计数。
