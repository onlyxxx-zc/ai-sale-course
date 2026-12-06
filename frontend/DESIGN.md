# 销售助手前端设计规范（Cool Alabaster & Royal Cobalt）

## 视觉方向

**冷瓷白架构框架 + 纯白内嵌画布 + 皇家钴蓝主强调**。参考 Figma Community 现代 SaaS CRM / AI Copilot 工作台规范，彻底摒弃旧版深色侧栏与暖纸底样式，改用双层顶部命令导航 + 内嵌圆角工作台画布 + 全局命令面板 (`Ctrl/⌘ + K`)。

核心准则：

1. **三层表面层级**：`--bg-canvas` (`#f3f5f9`) 作为外框与画布底色，`--bg-surface` (`#ffffff`) 承载主画布与内容卡，`--bg-subtle` (`#f8fafc`) 用于次级工具条、列表侧栏与嵌入分组。
2. **克制的皇家钴蓝**：`cobalt-600` (`#2563eb`) 专用于主要操作按钮、当前导航态、焦点环、已发送消息气泡与关键数据强调；语义状态采用 `emerald` / `amber` / `rose`。
3. **统一排版与等宽数字**：正文采用 `Geist` + `Noto Sans SC`，代码与单号采用 `JetBrains Mono`，所有 KPI、金额、时间与分页统一使用 `.tnum` (`tabular-nums`)。
4. **阴影克制**：内容卡片仅使用发丝线描边与极轻 `shadow-card`，明显浮层阴影 (`shadow-float` / `shadow-modal`) 仅用于弹窗、抽屉、下拉菜单与命令面板。

## 样式与组件分层

| 文件 | 职责 |
|---|---|
| `src/index.css` | CSS 变量令牌、浏览器表面细节（选区、滚动条、焦点环、dialog backdrop）及 `.sf-*` 基础表单/按钮原语 |
| `tailwind.config.js` | `canvas/surface/subtle/well/ink/line/cobalt` 语义色板、阴影与关键帧动画 |
| `src/workspaceNav.ts` | 四大业务分组（客户沟通 / 客户与素材 / 知识与考核 / 数据与运维）与路由元信息 |
| `src/components/WorkspaceUI.tsx` | `Brand`、`AvatarBadge`、`PageHeader`、`EmptyPanel`、`MetricTile` 共享原语 |
| `src/components/PrimarySidebar.tsx` | 顶部双层命令导航（桌面端）+ 移动端底部 5 项导航与「更多」抽屉 |
| `src/components/CommandPalette.tsx` | 全局 `Ctrl/⌘ + K` 快速跳转命令面板 |
| `src/components/ConfirmDialog.tsx` | 基于原生 `<dialog>` 的统一二次确认弹窗 |
| `src/components/MaterialMaskStudio.tsx` | 独立暗房式全屏图片笔刷马赛克打码工作台 |

## 控件原语（`src/index.css`）

- 输入控件：`.sf-input`、`.sf-textarea`、`.sf-select`
- 按钮：`.sf-btn-primary`（皇家钴蓝）、`.sf-btn-secondary`（白底描边）、`.sf-btn-danger`（玫瑰红）、`.sf-btn-ghost`、`.sf-icon-btn`
- 数据与检索：`.tnum`（等宽数字）、`.sf-mark`（关键词高亮）

## 响应式断点

与 `src/appLayout.ts` 的 `WIDE_QUERY = '(min-width: 901px)'` 严格一致：

- `> 900px`：顶部分组主导航 + 上下文二级条 + 圆角内嵌工作台画布；会话列表与阅读区并行，客户管理为数据台账表格。
- `≤ 900px`：移动端底部导航 + 「更多」抽屉；控件触控高度提升至 `42px`；会话列表与详情互斥；客户管理自动切换为信息卡片列表。

## 验证命令

```bash
cd frontend
npx tsc --noEmit                                         # TypeScript 类型检查
npm run build                                            # Vite 生产构建
node --experimental-strip-types --test tests/*.test.ts   # 45 项纯函数契约测试
```
