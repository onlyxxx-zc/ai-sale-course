/**
 * 应用外壳布局常量。
 * WIDE_QUERY 必须与 styles/responsive.css 的 900px 断点严格互补：
 * 宽屏（≥901px）允许「无选中会话时自动打开首条」，窄屏始终先看列表。
 */
export const WIDE_QUERY = '(min-width: 901px)'

export function getAppMainLayoutClasses() {
  return {
    main: 'flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden relative',
  }
}
