import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Edit2,
  Eye,
  Filter,
  Image as ImageIcon,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  Unlink2,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { AvatarBadge, EmptyPanel, MetricTile, PageHeader } from './WorkspaceUI'
import ConfirmDialog from './ConfirmDialog'
import { cn } from '../utils'
import { getErrorMessage } from '../utils/errorMessage'
import { useToast } from '../contexts/ToastContext'
import {
  addStudentReport,
  aiImportStudents,
  createStudent,
  deleteStudent,
  getMaterialPreviewUrl,
  getMaterials,
  getStudentDirectory,
  importStudents,
  proxyUploadMaterial,
  removeStudentReport,
  setStudentPrimaryReport,
  updateStudent,
} from '../api'
import type { Material } from '../types'
import type { StudentReportSummary, StudentView } from './studentManagementModel'
import { toStudentPayload, toViewStudent } from './studentManagementModel'
import { getImportPayloads, toImportedStudentDraft, type ImportedStudentDraft } from './studentImportModel'
import { canCloseStudentModal } from './studentModalClosePolicy'
import { studentFieldLabels } from './studentManagementFields'
import { getStudentPageState } from './studentPagination'

interface StudentManagementProps {
  onClose: () => void
}

const STUDENT_PAGE_SIZE = 10

type EditableStudent = Omit<StudentView, 'id'>

const EMPTY_STUDENT: EditableStudent = {
  name: '',
  channel: '微信',
  jobTitle: '',
  preSalary: '',
  postSalary: null,
  bday: '',
  city: '',
  education: '',
  graduationCohort: '',
  enrollDate: '',
  graduationDate: null,
  phone: '',
  douyinOrder: '',
  className: '',
  mainReportMaterialId: null,
  mainReportMaterial: null,
  reportMaterials: [],
  status: 'active',
}

const statusPresentation: Record<
  EditableStudent['status'],
  { label: string; dotClass: string; badgeClass: string }
> = {
  active: {
    label: '跟进中',
    dotClass: 'bg-cobalt-600',
    badgeClass: 'bg-cobalt-50 text-cobalt-700 ring-1 ring-inset ring-cobalt-200/80',
  },
  graduated: {
    label: '已成交',
    dotClass: 'bg-emerald-600',
    badgeClass: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80',
  },
  dropped: {
    label: '已关闭',
    dotClass: 'bg-rose-500',
    badgeClass: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200/80',
  },
}

const STATUS_TABS: Array<{ id: 'all' | EditableStudent['status']; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '跟进中' },
  { id: 'graduated', label: '已成交' },
  { id: 'dropped', label: '已关闭' },
]

export default function StudentManagement({ onClose }: StudentManagementProps) {
  const { showToast } = useToast()

  const [searchQuery, setSearchQuery] = useState('')
  const [classFilter, setClassFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState<'all' | EditableStudent['status']>('all')
  const [currentPage, setCurrentPage] = useState(1)

  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingStudent, setEditingStudent] = useState<StudentView | null>(null)
  const [students, setStudents] = useState<StudentView[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)

  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importRecognizing, setImportRecognizing] = useState(false)
  const [importSaving, setImportSaving] = useState(false)
  const [importSourceName, setImportSourceName] = useState('')
  const [importDrafts, setImportDrafts] = useState<ImportedStudentDraft[]>([])
  const [importRawText, setImportRawText] = useState('')
  const importFileInputRef = useRef<HTMLInputElement>(null)

  const [deletingStudent, setDeletingStudent] = useState<StudentView | null>(null)

  const applyStudentUpdate = useCallback((updatedStudent: StudentView) => {
    setStudents((prev) => prev.map((s) => (s.id === updatedStudent.id ? updatedStudent : s)))
    setEditingStudent((prev) => (prev && prev.id === updatedStudent.id ? updatedStudent : prev))
  }, [])

  const fetchStudents = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const items = await getStudentDirectory()
      setStudents(items.map(toViewStudent))
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchStudents()
  }, [fetchStudents])

  const metrics = useMemo(() => {
    let active = 0
    let graduated = 0
    let dropped = 0
    let withReports = 0
    for (const s of students) {
      if (s.status === 'active') active += 1
      else if (s.status === 'graduated') graduated += 1
      else if (s.status === 'dropped') dropped += 1
      if (s.reportMaterials.length > 0) withReports += 1
    }
    const closeRate = students.length > 0 ? Math.round((graduated / students.length) * 100) : 0
    return { total: students.length, active, graduated, dropped, withReports, closeRate }
  }, [students])

  const classOptions = useMemo(
    () => Array.from(new Set(students.map((s) => s.className).filter(Boolean))),
    [students],
  )

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return students.filter((s) => {
      const nameText = (s.name || '').toLowerCase()
      const phoneText = (s.phone || '').toLowerCase()
      const orderText = (s.douyinOrder || '').toLowerCase()
      const matchSearch = !q || nameText.includes(q) || phoneText.includes(q) || orderText.includes(q)
      const matchClass = classFilter === 'all' || s.className === classFilter
      const matchStatus = statusFilter === 'all' || s.status === statusFilter
      return matchSearch && matchClass && matchStatus
    })
  }, [students, searchQuery, classFilter, statusFilter])

  const studentPage = useMemo(
    () => getStudentPageState(filteredStudents, currentPage, STUDENT_PAGE_SIZE),
    [filteredStudents, currentPage],
  )

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, classFilter, statusFilter])

  useEffect(() => {
    if (currentPage !== studentPage.currentPage) {
      setCurrentPage(studentPage.currentPage)
    }
  }, [currentPage, studentPage.currentPage])

  const handleAdd = () => {
    setEditingStudent(null)
    setIsModalOpen(true)
  }

  const handleEdit = (student: StudentView) => {
    setEditingStudent(student)
    setIsModalOpen(true)
  }

  const handleDelete = (student: StudentView) => {
    setDeletingStudent(student)
  }

  const confirmDelete = async () => {
    if (!deletingStudent) return
    try {
      await deleteStudent(deletingStudent.id)
      showToast('客户已删除', 'success')
      await fetchStudents()
    } catch (err: any) {
      showToast(getErrorMessage(err, '删除失败'), 'error')
    } finally {
      setDeletingStudent(null)
    }
  }

  const handleSave = async (data: EditableStudent) => {
    if (!data.name.trim()) {
      showToast('客户称呼不能为空', 'error')
      return
    }

    setSaving(true)
    try {
      const payload = toStudentPayload(data)
      if (editingStudent) {
        await updateStudent(editingStudent.id, payload)
        showToast('客户信息已更新', 'success')
      } else {
        await createStudent(payload)
        showToast('客户已创建', 'success')
      }
      setIsModalOpen(false)
      setEditingStudent(null)
      await fetchStudents()
    } catch (err: any) {
      showToast(getErrorMessage(err, '保存失败'), 'error')
    } finally {
      setSaving(false)
    }
  }

  const resetImportState = useCallback(() => {
    setImportSourceName('')
    setImportDrafts([])
    setImportRawText('')
    setImportRecognizing(false)
    setImportSaving(false)
    if (importFileInputRef.current) {
      importFileInputRef.current.value = ''
    }
  }, [])

  const closeImportModal = useCallback(() => {
    if (importRecognizing || importSaving) return
    setImportModalOpen(false)
    resetImportState()
  }, [importRecognizing, importSaving, resetImportState])

  const handleImportImage = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('image/')) {
        showToast('导入客户仅支持图片文件', 'error')
        return
      }

      setImportRecognizing(true)
      setImportSourceName(file.name)
      try {
        const result = await aiImportStudents(file)
        setImportDrafts(result.students.map(toImportedStudentDraft))
        setImportRawText(result.raw_text)
        if (result.count === 0) {
          showToast('未识别到客户数据，请更换更清晰的截图', 'warning')
        } else {
          showToast(`已识别 ${result.count} 条客户记录，请确认后导入`, 'success')
        }
      } catch (err: any) {
        showToast(getErrorMessage(err, '客户图片识别失败'), 'error')
      } finally {
        setImportRecognizing(false)
        if (importFileInputRef.current) {
          importFileInputRef.current.value = ''
        }
      }
    },
    [showToast],
  )

  const updateImportDraft = useCallback(
    <K extends keyof ImportedStudentDraft>(index: number, key: K, value: ImportedStudentDraft[K]) => {
      setImportDrafts((prev) =>
        prev.map((draft, draftIndex) => (draftIndex === index ? { ...draft, [key]: value } : draft)),
      )
    },
    [],
  )

  const removeImportDraft = useCallback((index: number) => {
    setImportDrafts((prev) => prev.filter((_, draftIndex) => draftIndex !== index))
  }, [])

  const confirmImportStudents = useCallback(async () => {
    const payloads = getImportPayloads(importDrafts)
    if (payloads.length === 0) {
      showToast('没有可导入的有效客户，请先补全称呼或手机号', 'error')
      return
    }

    setImportSaving(true)
    try {
      const result = await importStudents(payloads)
      showToast(result.detail, 'success')
      setImportModalOpen(false)
      resetImportState()
      await fetchStudents()
    } catch (err: any) {
      showToast(getErrorMessage(err, '批量导入客户失败'), 'error')
    } finally {
      setImportSaving(false)
    }
  }, [fetchStudents, importDrafts, resetImportState, showToast])

  const statusTabCount = (id: 'all' | EditableStudent['status']) => {
    if (id === 'all') return metrics.total
    if (id === 'active') return metrics.active
    if (id === 'graduated') return metrics.graduated
    return metrics.dropped
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white">
      <input
        ref={importFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void handleImportImage(file)
        }}
      />

      <PageHeader
        icon={Users}
        title="客户管理"
        description="统一管理客户档案、商品规格、跟进状态与成交凭证。"
        onBack={onClose}
        badge={
          !loading && !loadError ? (
            <span className="tnum inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11.5px] font-medium text-slate-600">
              {students.length} 位
            </span>
          ) : null
        }
        actions={
          <>
            <button type="button" onClick={() => setImportModalOpen(true)} className="sf-btn-secondary">
              <Upload size={15} aria-hidden />
              <span>AI 截图导入</span>
            </button>
            <button type="button" onClick={handleAdd} className="sf-btn-primary">
              <Plus size={15} aria-hidden />
              <span>新增客户</span>
            </button>
          </>
        }
      />

      {/* Live KPI Summary Strip */}
      <div className="shrink-0 border-b border-slate-200/80 bg-subtle/60 px-5 py-3.5 sm:px-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile label="客户总数" value={metrics.total} sub="档案目录实时汇总" />
          <MetricTile label="跟进中" value={metrics.active} tone="cobalt" sub="持续沟通转化" />
          <MetricTile
            label="已成交"
            value={metrics.graduated}
            tone="emerald"
            sub={`当前成交转化率 ${metrics.closeRate}%`}
          />
          <MetricTile
            label="已关联成交凭证"
            value={metrics.withReports}
            tone="amber"
            sub="已绑定海报/截图记录"
          />
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-3 sm:px-6">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          {/* Search Input */}
          <div className="relative min-w-[210px] flex-1 sm:max-w-[280px]">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <input
              type="text"
              placeholder="搜索客户、手机号或订单号..."
              aria-label="搜索客户或手机号"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="sf-input pl-9 pr-8"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <X size={13} aria-hidden />
              </button>
            )}
          </div>

          {/* Segmented Status Filter */}
          <div
            role="group"
            aria-label="按跟进状态筛选"
            className="inline-flex items-center rounded-[10px] border border-slate-200/90 bg-slate-50 p-0.5"
          >
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={cn(
                    'tnum inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-all',
                    active
                      ? 'bg-white text-slate-900 shadow-card ring-1 ring-slate-200/70'
                      : 'text-slate-500 hover:text-slate-800',
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[11px]',
                      active ? 'bg-cobalt-50 text-cobalt-700' : 'bg-slate-200/60 text-slate-500',
                    )}
                  >
                    {statusTabCount(tab.id)}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Product Filter */}
          <div className="relative">
            <Filter
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <select
              aria-label="按商品筛选"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="sf-select pl-8 text-[13px]"
            >
              <option value="all">全部商品</option>
              {classOptions.map((className) => (
                <option key={className} value={className}>
                  {className}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="tnum text-[12.5px] font-medium text-slate-500" aria-live="polite">
          {!loading && !loadError && (
            <span>
              筛选结果 <strong className="text-slate-900">{filteredStudents.length}</strong> 位
            </span>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 space-y-2.5 overflow-y-auto p-5 sm:p-6" role="status">
            <div className="flex items-center gap-2 text-[13px] font-medium text-slate-500">
              <Loader2 size={15} className="animate-spin text-cobalt-600" aria-hidden />
              <span>正在加载客户档案...</span>
            </div>
            {[1, 2, 3, 4, 5, 6].map((row) => (
              <div
                key={row}
                className="flex items-center gap-4 rounded-xl border border-slate-200/70 bg-white px-4 py-3.5"
              >
                <div className="h-9 w-9 animate-pulse rounded-[10px] bg-slate-200/80" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-36 animate-pulse rounded bg-slate-200/80" />
                  <div className="h-3 w-56 animate-pulse rounded bg-slate-100" />
                </div>
                <div className="hidden h-6 w-20 animate-pulse rounded-full bg-slate-100 sm:block" />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="flex-1 overflow-y-auto">
            <EmptyPanel icon={Users} title="无法加载客户列表" description="网络或服务暂时不可用，请稍后重试。">
              <button type="button" className="sf-btn-secondary" onClick={fetchStudents}>
                重新加载
              </button>
            </EmptyPanel>
          </div>
        ) : studentPage.items.length === 0 ? (
          <div className="flex-1 overflow-y-auto">
            <EmptyPanel
              icon={Users}
              title={students.length ? '没有符合条件的客户' : '还没有客户档案'}
              description={
                students.length
                  ? '尝试更换关键词，或清空商品与状态筛选条件。'
                  : '点击右上角新增客户，或使用 AI 截图批量导入已有档案。'
              }
            >
              {students.length > 0 ? (
                <button
                  type="button"
                  className="sf-btn-secondary"
                  onClick={() => {
                    setSearchQuery('')
                    setClassFilter('all')
                    setStatusFilter('all')
                  }}
                >
                  重置筛选条件
                </button>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button type="button" className="sf-btn-secondary" onClick={() => setImportModalOpen(true)}>
                    <Upload size={15} aria-hidden />
                    AI 截图导入
                  </button>
                  <button type="button" className="sf-btn-primary" onClick={handleAdd}>
                    <Plus size={15} aria-hidden />
                    新增首位客户
                  </button>
                </div>
              )}
            </EmptyPanel>
          </div>
        ) : (
          <>
            {/* Mobile Card List (≤900px) */}
            <ul
              className="flex-1 space-y-3 overflow-y-auto bg-subtle/40 p-4 min-[901px]:hidden"
              aria-label="客户列表"
            >
              {studentPage.items.map((student) => {
                const statusMeta = statusPresentation[student.status]
                return (
                  <li
                    key={student.id}
                    className="rounded-xl border border-slate-200/85 bg-white p-4 shadow-card"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <AvatarBadge name={student.name} size="md" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <strong className="truncate text-[14.5px] font-semibold text-slate-900">
                              {student.name}
                            </strong>
                            <span
                              className={cn(
                                'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                                statusMeta.badgeClass,
                              )}
                            >
                              <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} />
                              {statusMeta.label}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[12px] text-slate-500">
                            {student.channel || '微信'}
                            {student.city ? ` · ${student.city}` : ''}
                            {student.education ? ` · ${student.education}` : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDelete(student)}
                        aria-label={`删除客户 ${student.name}`}
                        className="sf-icon-btn text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>

                    <dl className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg bg-slate-50/90 p-3 text-[12.5px]">
                      <div>
                        <dt className="text-[11px] text-slate-400">商品 / 规格</dt>
                        <dd className="mt-0.5 truncate font-medium text-slate-800">
                          {student.className || '未填写'}
                          {student.jobTitle ? ` · ${student.jobTitle}` : ''}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-slate-400">成交价 / 标价</dt>
                        <dd className="tnum mt-0.5 truncate font-medium text-slate-800">
                          {student.postSalary ? (
                            <span className="text-emerald-700">{student.postSalary}</span>
                          ) : (
                            <span className="text-slate-400">未定</span>
                          )}
                          {student.preSalary ? (
                            <span className="ml-1.5 text-[11.5px] font-normal text-slate-400">
                              标价 {student.preSalary}
                            </span>
                          ) : null}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-slate-400">联系电话</dt>
                        <dd className="tnum mt-0.5 font-mono text-[12px] text-slate-700">
                          {student.phone
                            ? student.phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2')
                            : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-slate-400">成交凭证</dt>
                        <dd className="mt-0.5 truncate text-slate-700">
                          {student.reportMaterials.length > 0
                            ? `${student.reportMaterials.length} 张已关联`
                            : '未关联'}
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        className="sf-btn-secondary h-8 w-full text-[13px]"
                        onClick={() => handleEdit(student)}
                      >
                        <Edit2 size={14} aria-hidden />
                        <span>查看与编辑档案</span>
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>

            {/* Desktop Data Ledger (>900px) */}
            <div
              className="hidden min-h-0 flex-1 overflow-auto min-[901px]:block"
              tabIndex={0}
              role="region"
              aria-label="客户列表"
            >
              <table className="w-full border-collapse text-left whitespace-nowrap">
                <thead>
                  <tr className="sticky top-0 z-10 border-b border-slate-200/90 bg-slate-50/95 text-[11.5px] font-semibold uppercase tracking-wide text-slate-500 backdrop-blur">
                    <th scope="col" className="px-5 py-3">
                      客户 / 渠道
                    </th>
                    <th scope="col" className="px-4 py-3">
                      状态
                    </th>
                    <th scope="col" className="px-4 py-3">
                      商品与规格
                    </th>
                    <th scope="col" className="px-4 py-3">
                      地区 · 店铺 · 会员
                    </th>
                    <th scope="col" className="px-4 py-3">
                      价格
                    </th>
                    <th scope="col" className="px-4 py-3">
                      电话
                    </th>
                    <th scope="col" className="px-4 py-3">
                      咨询 / 成交日期
                    </th>
                    <th scope="col" className="px-4 py-3">
                      订单号
                    </th>
                    <th scope="col" className="px-4 py-3">
                      成交凭证
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white text-[13px]">
                  {studentPage.items.map((student) => {
                    const statusMeta = statusPresentation[student.status]
                    return (
                      <tr
                        key={student.id}
                        onClick={() => handleEdit(student)}
                        className="group cursor-pointer transition-colors hover:bg-slate-50/85"
                      >
                        <th scope="row" className="px-5 py-3.5 font-normal">
                          <div className="flex items-center gap-3">
                            <AvatarBadge name={student.name} size="sm" />
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 group-hover:text-cobalt-700">
                                {student.name}
                              </p>
                              <p className="mt-0.5 text-[11.5px] text-slate-400">
                                {student.channel || '—'}
                              </p>
                            </div>
                          </div>
                        </th>
                        <td className="px-4 py-3.5">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium',
                              statusMeta.badgeClass,
                            )}
                          >
                            <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} />
                            {statusMeta.label}
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-col">
                            <span className="font-medium text-slate-800">
                              {student.className || '—'}
                            </span>
                            {student.jobTitle && (
                              <span className="mt-0.5 text-[11.5px] text-slate-500">
                                {student.jobTitle}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-1.5 text-[12.5px] text-slate-700">
                            <span>{student.city || '—'}</span>
                            <span className="text-slate-300">/</span>
                            <span>{student.education || '—'}</span>
                            {student.graduationCohort && (
                              <span className="ml-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                                {student.graduationCohort}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="tnum px-4 py-3.5">
                          <div className="flex flex-col items-start gap-0.5">
                            {student.postSalary ? (
                              <span className="inline-flex items-center rounded-md bg-emerald-50 px-1.5 py-0.5 text-[12px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200/70">
                                成交 {student.postSalary}
                              </span>
                            ) : (
                              <span className="text-[12px] text-slate-400">未定成交价</span>
                            )}
                            <span className="text-[11.5px] text-slate-400">
                              标价 {student.preSalary || '—'}
                            </span>
                          </div>
                        </td>
                        <td className="tnum px-4 py-3.5 font-mono text-[12.5px] text-slate-700">
                          {student.phone
                            ? student.phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2')
                            : '—'}
                        </td>
                        <td className="tnum px-4 py-3.5">
                          <div className="flex flex-col text-[12px]">
                            <span className="text-slate-800">{student.enrollDate || '—'}</span>
                            {student.graduationDate && (
                              <span className="mt-0.5 text-[11.5px] text-emerald-600">
                                成交 {student.graduationDate}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[12px] text-slate-500">
                          {student.douyinOrder || '—'}
                        </td>
                        <td className="px-4 py-3.5">
                          {student.reportMaterials.length > 0 ? (
                            <div className="max-w-[180px]">
                              <span className="inline-flex items-center gap-1 rounded-full bg-cobalt-50 px-2 py-0.5 text-[11.5px] font-medium text-cobalt-700">
                                <ImageIcon size={12} aria-hidden />
                                {student.reportMaterials.length} 张凭证
                              </span>
                              {student.mainReportMaterial && (
                                <p
                                  className="mt-1 truncate text-[11.5px] text-slate-500"
                                  title={
                                    student.mainReportMaterial.title ||
                                    student.mainReportMaterial.filename
                                  }
                                >
                                  {student.mainReportMaterial.title ||
                                    student.mainReportMaterial.filename}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-[12px] text-slate-400">未关联</span>
                          )}
                        </td>
                        <td
                          className="px-5 py-3.5 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleEdit(student)}
                              className="sf-icon-btn hover:bg-cobalt-50 hover:text-cobalt-700"
                              title="查看和编辑客户"
                              aria-label={`编辑客户 ${student.name}`}
                            >
                              <Edit2 size={15} aria-hidden />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(student)}
                              className="sf-icon-btn hover:bg-rose-50 hover:text-rose-600"
                              title="删除客户"
                              aria-label={`删除客户 ${student.name}`}
                            >
                              <Trash2 size={15} aria-hidden />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination Bar */}
        {studentPage.totalPages > 1 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 bg-subtle/60 px-5 py-3 sm:px-6">
            <p className="tnum text-[12.5px] text-slate-500">
              第 <strong className="text-slate-800">{studentPage.startIndex}</strong> 至{' '}
              <strong className="text-slate-800">{studentPage.endIndex}</strong> 条，共{' '}
              <strong className="text-slate-800">{filteredStudents.length}</strong> 条
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
                disabled={!studentPage.hasPrevious}
                onClick={() => setCurrentPage(studentPage.currentPage - 1)}
              >
                <ChevronLeft size={14} aria-hidden />
                <span>上一页</span>
              </button>
              <span
                className="tnum min-w-[56px] text-center text-[12.5px] font-medium text-slate-700"
                aria-live="polite"
              >
                {studentPage.currentPage} / {studentPage.totalPages}
              </span>
              <button
                type="button"
                className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
                disabled={!studentPage.hasNext}
                onClick={() => setCurrentPage(studentPage.currentPage + 1)}
              >
                <span>下一页</span>
                <ChevronRight size={14} aria-hidden />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Customer Detail / Edit Slide-Over Drawer */}
      <StudentModal
        isOpen={isModalOpen}
        onClose={() => {
          if (saving) return
          setIsModalOpen(false)
        }}
        student={editingStudent}
        onSave={handleSave}
        isSaving={saving}
        onStudentChange={applyStudentUpdate}
        showToast={showToast}
      />

      {/* AI Image Batch Import Modal */}
      <StudentImportModal
        isOpen={importModalOpen}
        drafts={importDrafts}
        sourceName={importSourceName}
        rawText={importRawText}
        isRecognizing={importRecognizing}
        isSaving={importSaving}
        onClose={closeImportModal}
        onPickImage={() => importFileInputRef.current?.click()}
        onFileSelected={(file) => void handleImportImage(file)}
        onUpdateDraft={updateImportDraft}
        onRemoveDraft={removeImportDraft}
        onConfirm={() => void confirmImportStudents()}
      />

      {/* Delete Confirmation */}
      <ConfirmDialog
        isOpen={!!deletingStudent}
        title="确认删除客户"
        confirmText="确认删除"
        variant="danger"
        message={`确定要删除客户「${deletingStudent?.name}」的档案吗？此操作不可恢复。`}
        onConfirm={confirmDelete}
        onCancel={() => setDeletingStudent(null)}
      />
    </div>
  )
}

interface StudentModalProps {
  isOpen: boolean
  onClose: () => void
  student: StudentView | null
  onSave: (data: EditableStudent) => void
  isSaving: boolean
  onStudentChange: (student: StudentView) => void
  showToast: (message: string, type: 'success' | 'error' | 'info' | 'warning') => void
}

function StudentModal({
  isOpen,
  onClose,
  student,
  onSave,
  isSaving,
  onStudentChange,
  showToast,
}: StudentModalProps) {
  const [form, setForm] = useState<EditableStudent>(EMPTY_STUDENT)
  const [reportMaterials, setReportMaterials] = useState<StudentReportSummary[]>([])
  const [reportBusy, setReportBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [availableReports, setAvailableReports] = useState<Material[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!isOpen) return
    if (!student) {
      setForm(EMPTY_STUDENT)
      setReportMaterials([])
      return
    }
    setForm({
      name: student.name,
      channel: student.channel,
      jobTitle: student.jobTitle,
      preSalary: student.preSalary,
      postSalary: student.postSalary,
      bday: student.bday,
      city: student.city,
      education: student.education,
      graduationCohort: student.graduationCohort,
      enrollDate: student.enrollDate,
      graduationDate: student.graduationDate,
      phone: student.phone,
      douyinOrder: student.douyinOrder,
      className: student.className,
      mainReportMaterialId: student.mainReportMaterialId,
      mainReportMaterial: student.mainReportMaterial,
      reportMaterials: student.reportMaterials,
      status: student.status,
    })
    setReportMaterials(student.reportMaterials)
  }, [isOpen, student?.id])

  if (!isOpen) return null

  const requestClose = (source: 'header' | 'backdrop') => {
    if (canCloseStudentModal(source, isSaving)) {
      onClose()
    }
  }

  const updateField = <K extends keyof EditableStudent>(key: K, value: EditableStudent[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const syncStudentReports = (updatedStudent: StudentView) => {
    setReportMaterials(updatedStudent.reportMaterials)
    setForm((prev) => ({
      ...prev,
      mainReportMaterialId: updatedStudent.mainReportMaterialId,
      mainReportMaterial: updatedStudent.mainReportMaterial,
      reportMaterials: updatedStudent.reportMaterials,
    }))
    onStudentChange(updatedStudent)
  }

  const handlePreviewReport = async (report: StudentReportSummary) => {
    try {
      const preview = await getMaterialPreviewUrl(report.id)
      window.open(preview.url, '_blank', 'noopener,noreferrer')
    } catch (err: any) {
      showToast(getErrorMessage(err, '预览成交凭证失败'), 'error')
    }
  }

  const handleUploadReport = async (file: File) => {
    if (!student) {
      showToast('请先保存客户，再上传成交凭证', 'warning')
      return
    }
    if (!file.type.startsWith('image/')) {
      showToast('成交凭证只支持图片文件', 'error')
      return
    }
    setReportBusy(true)
    try {
      const material = await proxyUploadMaterial(
        file,
        'report',
        file.name.replace(/\.[^/.]+$/, ''),
        null,
        student.id,
      )
      const updated = toViewStudent(
        await addStudentReport(student.id, material.id, reportMaterials.length === 0),
      )
      syncStudentReports(updated)
      showToast('成交凭证已上传并关联', 'success')
    } catch (err: any) {
      showToast(getErrorMessage(err, '上传成交凭证失败'), 'error')
    } finally {
      setReportBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const openReportPicker = async () => {
    setPickerOpen(true)
    setPickerLoading(true)
    try {
      const res = await getMaterials({
        category: 'report',
        unbound_only: true,
        all_folders: true,
        page_size: 200,
      })
      setAvailableReports(res.items)
    } catch (err: any) {
      showToast(getErrorMessage(err, '未关联成交凭证加载失败'), 'error')
      setPickerOpen(false)
    } finally {
      setPickerLoading(false)
    }
  }

  const handleBindExistingReport = async (material: Material) => {
    if (!student) return
    setReportBusy(true)
    try {
      const updated = toViewStudent(
        await addStudentReport(student.id, material.id, reportMaterials.length === 0),
      )
      syncStudentReports(updated)
      setPickerOpen(false)
      showToast('成交凭证已关联', 'success')
    } catch (err: any) {
      showToast(getErrorMessage(err, '关联成交凭证失败'), 'error')
    } finally {
      setReportBusy(false)
    }
  }

  const handleUnbindReport = async (materialId: number) => {
    if (!student) return
    setReportBusy(true)
    try {
      const updated = toViewStudent(await removeStudentReport(student.id, materialId))
      syncStudentReports(updated)
      showToast('成交凭证已解绑', 'success')
    } catch (err: any) {
      showToast(getErrorMessage(err, '解绑成交凭证失败'), 'error')
    } finally {
      setReportBusy(false)
    }
  }

  const handleSetPrimary = async (materialId: number) => {
    if (!student) return
    setReportBusy(true)
    try {
      const updated = toViewStudent(await setStudentPrimaryReport(student.id, materialId))
      syncStudentReports(updated)
      showToast('已设为主成交凭证', 'success')
    } catch (err: any) {
      showToast(getErrorMessage(err, '设置主成交凭证失败'), 'error')
    } finally {
      setReportBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end animate-fade-in">
      <div
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]"
        onClick={() => requestClose('backdrop')}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="student-modal-title"
        className="relative z-10 flex h-full w-full max-w-[640px] flex-col border-l border-slate-200 bg-white shadow-modal"
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4">
          <div className="flex items-center gap-3">
            {student && <AvatarBadge name={student.name} size="md" />}
            <div>
              <h2 id="student-modal-title" className="text-[16px] font-semibold text-slate-900">
                {student ? `客户档案 · ${student.name}` : '新增客户档案'}
              </h2>
              <p className="mt-0.5 text-[12.5px] text-slate-500">
                维护客户联系方式、商品订单信息与成交凭证。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => requestClose('header')}
            disabled={isSaving}
            aria-label="关闭客户档案"
            className="sf-icon-btn"
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Group 1: 基本档案 */}
          <section className="space-y-3.5">
            <h3 className="text-[12px] font-semibold uppercase tracking-wider text-slate-400">
              基本档案
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormItem label={studentFieldLabels.name} required>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => updateField('name', e.target.value)}
                  placeholder="客户称呼"
                  className="sf-input"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.channel}>
                <select
                  value={form.channel}
                  onChange={(e) => updateField('channel', e.target.value as EditableStudent['channel'])}
                  className="sf-select w-full"
                >
                  <option value="微信">微信</option>
                  <option value="抖音">抖音</option>
                </select>
              </FormItem>
              <FormItem label={studentFieldLabels.phone}>
                <input
                  type="tel"
                  value={form.phone || ''}
                  onChange={(e) => updateField('phone', e.target.value)}
                  placeholder="11位手机号码"
                  className="sf-input font-mono"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.city}>
                <input
                  type="text"
                  value={form.city || ''}
                  onChange={(e) => updateField('city', e.target.value)}
                  placeholder="如：杭州"
                  className="sf-input"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.education}>
                <input
                  type="text"
                  value={form.education || ''}
                  onChange={(e) => updateField('education', e.target.value)}
                  placeholder="如：旗舰店"
                  className="sf-input"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.graduationCohort}>
                <input
                  type="text"
                  value={form.graduationCohort || ''}
                  onChange={(e) => updateField('graduationCohort', e.target.value)}
                  placeholder="如：金卡"
                  className="sf-input"
                />
              </FormItem>
            </div>
          </section>

          <hr className="border-slate-100" />

          {/* Group 2: 商品与订单 */}
          <section className="space-y-3.5">
            <h3 className="text-[12px] font-semibold uppercase tracking-wider text-slate-400">
              商品与订单进度
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormItem label={studentFieldLabels.status}>
                <select
                  value={form.status}
                  onChange={(e) => updateField('status', e.target.value as EditableStudent['status'])}
                  className="sf-select w-full"
                >
                  <option value="active">跟进中</option>
                  <option value="graduated">已成交</option>
                  <option value="dropped">已关闭</option>
                </select>
              </FormItem>
              <FormItem label={studentFieldLabels.douyinOrder}>
                <input
                  type="text"
                  value={form.douyinOrder || ''}
                  onChange={(e) => updateField('douyinOrder', e.target.value)}
                  placeholder="订单编号 (选填)"
                  className="sf-input font-mono"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.className}>
                <input
                  type="text"
                  value={form.className || ''}
                  onChange={(e) => updateField('className', e.target.value)}
                  placeholder="如：纯棉T恤"
                  className="sf-input"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.jobTitle}>
                <input
                  type="text"
                  value={form.jobTitle || ''}
                  onChange={(e) => updateField('jobTitle', e.target.value)}
                  placeholder="如：黑色 / L"
                  className="sf-input"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.preSalary}>
                <input
                  type="text"
                  value={form.preSalary || ''}
                  onChange={(e) => updateField('preSalary', e.target.value)}
                  placeholder="如：129"
                  className="sf-input tnum"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.postSalary}>
                <input
                  type="text"
                  value={form.postSalary || ''}
                  onChange={(e) => updateField('postSalary', e.target.value)}
                  placeholder="如：89，未成交留空"
                  className="sf-input tnum"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.enrollDate}>
                <input
                  type="date"
                  value={form.enrollDate || ''}
                  onChange={(e) => updateField('enrollDate', e.target.value)}
                  className="sf-input tnum"
                />
              </FormItem>
              <FormItem label={studentFieldLabels.graduationDate}>
                <input
                  type="date"
                  value={form.graduationDate || ''}
                  onChange={(e) => updateField('graduationDate', e.target.value)}
                  className="sf-input tnum"
                />
              </FormItem>
            </div>
          </section>

          <hr className="border-slate-100" />

          {/* Group 3: 成交凭证管理 */}
          <section className="rounded-xl border border-slate-200/85 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-[13.5px] font-semibold text-slate-900">成交凭证管理</h3>
                <p className="mt-0.5 text-[12px] text-slate-500">
                  支持关联多张成交截图，点击星标切换主成交凭证。
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handleUploadReport(file)
                }}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!student || reportBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="sf-btn-primary h-8 px-3 text-[12.5px]"
                >
                  <Upload size={13} aria-hidden />
                  <span>上传凭证</span>
                </button>
                <button
                  type="button"
                  disabled={!student || reportBusy}
                  onClick={() => void openReportPicker()}
                  className="sf-btn-secondary h-8 px-3 text-[12.5px]"
                >
                  <span>选择已有</span>
                </button>
              </div>
            </div>

            {!student ? (
              <div className="mt-3.5 rounded-lg border border-dashed border-slate-300 bg-white/70 px-4 py-4 text-[12.5px] text-slate-500">
                新增客户请先点击下方「保存客户」，保存后即可上传或绑定成交凭证。
              </div>
            ) : reportMaterials.length > 0 ? (
              <div className="mt-3.5 space-y-2">
                {reportMaterials.map((report) => (
                  <div
                    key={report.id}
                    className={cn(
                      'flex items-center justify-between gap-3 rounded-xl border bg-white px-3.5 py-2.5 transition-colors',
                      report.isPrimary
                        ? 'border-cobalt-300 bg-cobalt-50/40'
                        : 'border-slate-200/80 hover:border-slate-300',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {report.isPrimary && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-cobalt-100 px-2 py-0.5 text-[11px] font-medium text-cobalt-700">
                            <Star size={10} fill="currentColor" aria-hidden />
                            主凭证
                          </span>
                        )}
                        <p className="truncate text-[13px] font-medium text-slate-900">
                          {report.title || report.filename}
                        </p>
                      </div>
                      <p className="mt-0.5 truncate text-[11.5px] text-slate-400">
                        {report.filename}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!report.isPrimary && (
                        <button
                          type="button"
                          onClick={() => void handleSetPrimary(report.id)}
                          disabled={reportBusy}
                          className="sf-icon-btn h-7 w-7 hover:bg-amber-50 hover:text-amber-600"
                          title="设为主成交凭证"
                          aria-label="设为主成交凭证"
                        >
                          <Star size={14} aria-hidden />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePreviewReport(report)}
                        disabled={reportBusy}
                        className="sf-icon-btn h-7 w-7 hover:bg-cobalt-50 hover:text-cobalt-700"
                        title="新窗口查看"
                        aria-label="查看成交凭证"
                      >
                        <Eye size={14} aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleUnbindReport(report.id)}
                        disabled={reportBusy}
                        className="sf-icon-btn h-7 w-7 hover:bg-rose-50 hover:text-rose-600"
                        title="解除绑定"
                        aria-label="解除绑定"
                      >
                        <Unlink2 size={14} aria-hidden />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-3.5 rounded-lg border border-dashed border-slate-300 bg-white/70 px-4 py-4 text-[12.5px] text-slate-500">
                暂未绑定成交凭证。可直接上传新图片，或从素材库选择未关联海报。
              </div>
            )}
          </section>
        </div>

        {/* Drawer Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200/80 bg-slate-50/70 px-6 py-3.5">
          <button
            type="button"
            onClick={() => requestClose('header')}
            disabled={isSaving}
            className="sf-btn-secondary"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onSave(form)}
            disabled={isSaving}
            className="sf-btn-primary min-w-[100px]"
          >
            {isSaving ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden />
                <span>保存中...</span>
              </>
            ) : student ? (
              '保存修改'
            ) : (
              '保存客户'
            )}
          </button>
        </div>
      </div>

      {/* Unbound Reports Picker Sub-Modal */}
      {pickerOpen && student && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <div>
                <h3 className="text-[15.5px] font-semibold text-slate-900">选择未关联成交凭证</h3>
                <p className="mt-0.5 text-[12px] text-slate-500">
                  选择素材库中的海报，立即绑定至客户「{student.name}」。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="sf-icon-btn"
                aria-label="关闭选择弹窗"
              >
                <X size={18} aria-hidden />
              </button>
            </div>

            <div className="max-h-[58vh] overflow-y-auto p-5">
              {pickerLoading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-slate-500">
                  <Loader2 size={16} className="animate-spin text-cobalt-600" aria-hidden />
                  <span>正在加载未关联素材...</span>
                </div>
              ) : availableReports.length === 0 ? (
                <EmptyPanel
                  icon={ImageIcon}
                  title="暂无未关联成交凭证"
                  description="所有海报均已关联客户，或可先上传新凭证。"
                  className="py-10"
                />
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {availableReports.map((material) => (
                    <button
                      key={material.id}
                      type="button"
                      disabled={reportBusy}
                      onClick={() => void handleBindExistingReport(material)}
                      className="rounded-xl border border-slate-200 bg-white p-3.5 text-left transition-all hover:border-cobalt-300 hover:bg-cobalt-50/40 disabled:opacity-40"
                    >
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                        <ImageIcon size={11} aria-hidden />
                        未关联海报
                      </span>
                      <p className="mt-2 truncate text-[13.5px] font-medium text-slate-900">
                        {material.title || material.filename}
                      </p>
                      <p className="mt-0.5 truncate text-[11.5px] text-slate-400">
                        {material.filename}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

interface StudentImportModalProps {
  isOpen: boolean
  drafts: ImportedStudentDraft[]
  sourceName: string
  rawText: string
  isRecognizing: boolean
  isSaving: boolean
  onClose: () => void
  onPickImage: () => void
  onFileSelected: (file: File) => void
  onUpdateDraft: <K extends keyof ImportedStudentDraft>(
    index: number,
    key: K,
    value: ImportedStudentDraft[K],
  ) => void
  onRemoveDraft: (index: number) => void
  onConfirm: () => void
}

function StudentImportModal({
  isOpen,
  drafts,
  sourceName,
  rawText,
  isRecognizing,
  isSaving,
  onClose,
  onPickImage,
  onFileSelected,
  onUpdateDraft,
  onRemoveDraft,
  onConfirm,
}: StudentImportModalProps) {
  const [dragActive, setDragActive] = useState(false)

  useEffect(() => {
    if (!isOpen || isRecognizing || isSaving) return
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) {
            e.preventDefault()
            onFileSelected(file)
            return
          }
        }
      }
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [isOpen, isRecognizing, isSaving, onFileSelected])

  if (!isOpen) return null

  const requestClose = (source: 'header' | 'backdrop') => {
    if (canCloseStudentModal(source, isRecognizing || isSaving)) {
      onClose()
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fade-in">
      <div
        className="absolute inset-0 bg-slate-900/45 backdrop-blur-[2px]"
        onClick={() => requestClose('backdrop')}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="student-import-title"
        className="relative z-10 flex max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
      >
        <div className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/70">
              <Sparkles size={17} aria-hidden />
            </span>
            <div>
              <h3 id="student-import-title" className="text-[16px] font-semibold text-slate-900">
                AI 截图批量导入客户
              </h3>
              <p className="mt-0.5 text-[12.5px] text-slate-500">
                上传微信或表格截图，由模型自动解析字段，人工核对后一键入库。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => requestClose('header')}
            disabled={isRecognizing || isSaving}
            aria-label="关闭导入弹窗"
            className="sf-icon-btn"
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Step 1: Upload Trigger Card */}
          <div className="flex flex-col gap-4 rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-[13.5px] font-semibold text-slate-900">第 1 步：选择客户数据截图</p>
              <p className="mt-0.5 text-[12.5px] text-slate-500">
                支持常见图片格式，建议上传文字清晰、列对齐的订单或通讯录截图。
              </p>
              {sourceName && (
                <p className="mt-1.5 text-[12px] font-medium text-cobalt-700">
                  已选文件：{sourceName}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={isRecognizing || isSaving}
              onClick={onPickImage}
              className="sf-btn-primary"
            >
              <Upload size={15} aria-hidden />
              <span>{drafts.length > 0 ? '重新选择图片' : '选择图片并识别'}</span>
            </button>
          </div>

          {/* Step 2: Results or State */}
          {isRecognizing ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50/50 py-16 text-center">
              <Loader2 size={24} className="animate-spin text-cobalt-600" aria-hidden />
              <p className="mt-3 text-[14px] font-medium text-slate-800">AI 正在识别截图中的客户信息...</p>
              <p className="mt-1 text-[12px] text-slate-500">复杂表格可能需要 5-15 秒，请稍候</p>
            </div>
          ) : drafts.length > 0 ? (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[13.5px] font-semibold text-slate-900">
                    第 2 步：核对并编辑识别结果
                  </p>
                  <p className="mt-0.5 text-[12px] text-slate-500">
                    已解析 {drafts.length} 条记录，点击任意单元格即可修改；空白行不会入库。
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <div className="min-w-[820px]">
                  <div className="grid grid-cols-[115px_125px_92px_135px_135px_130px_125px_46px] border-b border-slate-200 bg-slate-50 text-[11.5px] font-semibold text-slate-500">
                    <div className="px-3 py-2.5">客户</div>
                    <div className="px-3 py-2.5">手机号</div>
                    <div className="px-3 py-2.5">渠道</div>
                    <div className="px-3 py-2.5">商品</div>
                    <div className="px-3 py-2.5">规格</div>
                    <div className="px-3 py-2.5">咨询日期</div>
                    <div className="px-3 py-2.5">订单号</div>
                    <div className="px-2 py-2.5 text-center">删</div>
                  </div>
                  <div className="max-h-[38vh] divide-y divide-slate-100 overflow-y-auto bg-white">
                    {drafts.map((draft, index) => (
                      <div
                        key={`${index}-${draft.name}-${draft.phone}`}
                        className="grid grid-cols-[115px_125px_92px_135px_135px_130px_125px_46px] items-center"
                      >
                        <input
                          value={draft.name}
                          onChange={(e) => onUpdateDraft(index, 'name', e.target.value)}
                          placeholder="客户"
                          className="h-10 border-r border-slate-100 px-3 text-[13px] text-slate-900 focus:bg-cobalt-50/40 focus:outline-none"
                        />
                        <input
                          value={draft.phone}
                          onChange={(e) => onUpdateDraft(index, 'phone', e.target.value)}
                          placeholder="手机号"
                          className="h-10 border-r border-slate-100 px-3 font-mono text-[12.5px] text-slate-800 focus:bg-cobalt-50/40 focus:outline-none"
                        />
                        <select
                          value={draft.channel}
                          onChange={(e) =>
                            onUpdateDraft(
                              index,
                              'channel',
                              e.target.value as ImportedStudentDraft['channel'],
                            )
                          }
                          className="h-10 border-r border-slate-100 bg-transparent px-2.5 text-[13px] text-slate-800 focus:bg-cobalt-50/40 focus:outline-none"
                        >
                          <option value="微信">微信</option>
                          <option value="抖音">抖音</option>
                        </select>
                        <input
                          value={draft.className}
                          onChange={(e) => onUpdateDraft(index, 'className', e.target.value)}
                          placeholder="商品"
                          className="h-10 border-r border-slate-100 px-3 text-[13px] text-slate-800 focus:bg-cobalt-50/40 focus:outline-none"
                        />
                        <input
                          value={draft.jobTitle}
                          onChange={(e) => onUpdateDraft(index, 'jobTitle', e.target.value)}
                          placeholder="规格"
                          className="h-10 border-r border-slate-100 px-3 text-[13px] text-slate-800 focus:bg-cobalt-50/40 focus:outline-none"
                        />
                        <input
                          value={draft.enrollDate}
                          onChange={(e) => onUpdateDraft(index, 'enrollDate', e.target.value)}
                          placeholder="YYYY-MM-DD"
                          className="h-10 border-r border-slate-100 px-3 font-mono text-[12.5px] text-slate-800 focus:bg-cobalt-50/40 focus:outline-none"
                        />
                        <input
                          value={draft.douyinOrder}
                          onChange={(e) => onUpdateDraft(index, 'douyinOrder', e.target.value)}
                          placeholder="订单号"
                          className="h-10 border-r border-slate-100 px-3 font-mono text-[12.5px] text-slate-800 focus:bg-cobalt-50/40 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => onRemoveDraft(index)}
                          className="flex h-10 items-center justify-center text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          title="删除本行"
                          aria-label="删除本行"
                        >
                          <Trash2 size={14} aria-hidden />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {rawText && (
                <details className="rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3">
                  <summary className="cursor-pointer text-[12.5px] font-medium text-slate-700">
                    查看模型原始识别文本
                  </summary>
                  <pre className="mt-2.5 whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-slate-500">
                    {rawText}
                  </pre>
                </details>
              )}
            </div>
          ) : (
            <button
              type="button"
              disabled={isRecognizing || isSaving}
              onClick={onPickImage}
              onDragOver={(e) => {
                e.preventDefault()
                setDragActive(true)
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragActive(false)
                const file = e.dataTransfer.files?.[0]
                if (file) onFileSelected(file)
              }}
              className={cn(
                'flex w-full cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-14 text-center transition-all',
                dragActive
                  ? 'border-cobalt-500 bg-cobalt-50/70'
                  : 'border-slate-300 bg-slate-50/40 hover:border-cobalt-400 hover:bg-cobalt-50/30',
              )}
            >
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-cobalt-600 shadow-card ring-1 ring-slate-200/80">
                <Upload size={20} aria-hidden />
              </span>
              <p className="mt-3.5 text-[14.5px] font-semibold text-slate-900">
                点击此处选择截图、拖入图片，或直接按 Ctrl+V 粘贴截图
              </p>
              <p className="mt-1.5 text-[12.5px] text-slate-500">
                支持 PNG / JPG / WebP，AI 识别后将在此呈现可逐行校验与修改的表格草稿。
              </p>
            </button>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200/80 bg-slate-50/70 px-6 py-3.5">
          <button
            type="button"
            onClick={() => requestClose('header')}
            disabled={isRecognizing || isSaving}
            className="sf-btn-secondary"
          >
            关闭
          </button>
          {drafts.length > 0 && (
            <button
              type="button"
              onClick={onConfirm}
              disabled={isSaving || isRecognizing}
              className="sf-btn-primary"
            >
              {isSaving ? (
                <>
                  <Loader2 size={14} className="animate-spin" aria-hidden />
                  <span>正在导入...</span>
                </>
              ) : (
                `确认导入 ${drafts.length} 条记录`
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function FormItem({
  label,
  required,
  children,
}: {
  label: string
  required?: boolean
  children: React.ReactNode
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-medium text-slate-700">
        {label}
        {required && <span className="ml-0.5 text-rose-500">*</span>}
      </span>
      {children}
    </label>
  )
}
