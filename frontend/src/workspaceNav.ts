import {
  Briefcase,
  BookOpen,
  ClipboardList,
  Database,
  Download,
  FolderOpen,
  Layers,
  Lightbulb,
  ListChecks,
  MessageSquareText,
  MessagesSquare,
  Search,
  Settings2,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { ViewMode } from './appRoutes'

export interface WorkspaceItem {
  id: ViewMode
  label: string
  short: string
  description: string
  icon: LucideIcon
  keywords: string[]
}

export interface WorkspaceGroup {
  id: string
  title: string
  icon: LucideIcon
  items: WorkspaceItem[]
}

export const workspaceGroups: WorkspaceGroup[] = [
  {
    id: 'comms',
    title: '销售沟通',
    icon: MessagesSquare,
    items: [
      {
        id: 'chat',
        label: '对话列表',
        short: '对话',
        description: '查看客户聊天记录、语音与原话索引',
        icon: MessageSquareText,
        keywords: ['聊天', '微信', '消息', '记录', '对话', '列表', 'chat', 'inbox'],
      },
      {
        id: 'search',
        label: '会话搜索',
        short: '搜索',
        description: '全文检索历史报价、异议与售后话术',
        icon: Search,
        keywords: ['查找', '关键词', '检索', 'search'],
      },
      {
        id: 'ai',
        label: 'AI 问答',
        short: '问答',
        description: '基于知识库流式问答与引用溯源',
        icon: Sparkles,
        keywords: ['智能', '助手', 'rag', 'copilot', 'ai'],
      },
    ],
  },
  {
    id: 'assets',
    title: '客户与素材',
    icon: Briefcase,
    items: [
      {
        id: 'students',
        label: '客户管理',
        short: '客户',
        description: '客户跟进档案、凭证关联与 AI 截图导入',
        icon: Users,
        keywords: ['crm', '档案', '订单', '成交', '学生', 'students'],
      },
      {
        id: 'materials',
        label: '素材库',
        short: '素材',
        description: '商品资料、活动海报、笔刷打码与云存储',
        icon: FolderOpen,
        keywords: ['文件', '海报', '图片', '打码', 'tos', 'materials'],
      },
    ],
  },
  {
    id: 'knowledge',
    title: '知识与考核',
    icon: Lightbulb,
    items: [
      {
        id: 'extractor',
        label: '知识提炼',
        short: '提炼',
        description: '从真实对话自动抽取并核验标准话术',
        icon: Lightbulb,
        keywords: ['话术', '萃取', '知识条目', 'extractor'],
      },
      {
        id: 'training',
        label: '学习资料',
        short: '学习',
        description: '查看已发布的 SOP 和业务规则',
        icon: BookOpen,
        keywords: ['培训', 'SOP', '学习', 'training'],
      },
      {
        id: 'training-practice',
        label: '情境练习',
        short: '练习',
        description: '做自学题、参加自主摸底和查看练习记录',
        icon: ListChecks,
        keywords: ['培训', '自学', '摸底', 'practice'],
      },
      {
        id: 'training-weaknesses',
        label: '我的易错题',
        short: '易错题',
        description: '回看失分点并安排同题组复练',
        icon: ClipboardList,
        keywords: ['错题', '复练', 'weaknesses'],
      },
      {
        id: 'quiz',
        label: 'AI 考核',
        short: '考核',
        description: '生成全场景试卷、作答并查看评分',
        icon: ClipboardList,
        keywords: ['陪练', '试卷', '考试', '评分', 'quiz'],
      },
    ],
  },
  {
    id: 'data',
    title: '数据中心',
    icon: Layers,
    items: [
      {
        id: 'custom',
        label: '自建语料',
        short: '自建',
        description: '管理手动编写和 AI 生成的训练样本',
        icon: Database,
        keywords: ['对话数据', '样本', '自定义', '语料', '生成', 'custom'],
      },
      {
        id: 'export',
        label: '训练数据导出',
        short: '导出',
        description: 'ShareGPT / Alpaca / OpenAI / RAG 多格式导出',
        icon: Download,
        keywords: ['微调', 'csv', 'jsonl', '蒸馏', 'export'],
      },
      {
        id: 'admin',
        label: '清洗与审核',
        short: '审核',
        description: '查看清洗结果，审核微信导入等来源的会话',
        icon: Settings2,
        keywords: ['后台管理', '微信导入', '预处理', '暂存区', '审核', '运维', 'admin'],
      },
    ],
  },
]

export const allWorkspaceItems: WorkspaceItem[] = workspaceGroups.flatMap((group) => group.items)

export function getGroupForView(view: ViewMode): WorkspaceGroup {
  return workspaceGroups.find((g) => g.items.some((item) => item.id === view)) || workspaceGroups[0]
}
