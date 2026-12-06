import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  Eye,
  File,
  FileText,
  FileType2,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Link2,
  Loader2,
  Paintbrush,
  Pencil,
  Plus,
  Search,
  Tag,
  Trash2,
  Unlink2,
  Upload,
  X,
} from 'lucide-react'
import { EmptyPanel, PageHeader } from './WorkspaceUI'
import ConfirmDialog from './ConfirmDialog'
import { ManualMaskEditor, copyImageToClipboard } from './MaterialMaskStudio'
import type { Material } from '../types'
import { cn } from '../utils'
import { getErrorMessage } from '../utils/errorMessage'
import { useToast } from '../contexts/ToastContext'
import { getMaterialDisplayName, getMaterialUploadTime } from './materialDisplay'
import {
  bindStudentMainReport,
  createFolder,
  deleteFolder,
  deleteMaterial,
  exportMaterialsRag,
  getFolders,
  getMaterialDownloadUrl,
  getMaterialPreviewUrl,
  getMaterials,
  getMaterialAnalysisStatuses,
  getMaterialTags,
  getStudentDirectory,
  moveMaterial,
  previewMaterialsRag,
  proxyUploadMaterial,
  attachMaterialOriginal,
  renameFolder,
  unbindStudentMainReport,
  updateMaterial,
} from '../api'
import type { FolderData } from '../api'
import { buildMaterialMoveSuccessState, canDragMaterialMove, getMoveTarget } from './materialFolderMove'
import { getMaterialPreviewNavigation } from './materialPreviewNavigation'

interface StudentBindingOption {
  id: number
  name: string
}

const analysisLabels: Record<string, string> = {
  queued: '等待解析',
  processing: '解析中',
  ready: '查看解析结果',
  failed: '解析失败 · 查看原因',
}

export const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(1)} MB`
}

function RemarkEditor({ value, onSave }: { value: string; onSave: (v: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(value)

  useEffect(() => {
    setText(value)
  }, [value])

  const handleSave = async () => {
    const trimmed = text.trim()
    if (trimmed !== value) {
      await onSave(trimmed)
    }
    setEditing(false)
  }

  if (editing) {
    return (
      <div className="flex items-center gap-1.5">
        <Pencil size={13} className="shrink-0 text-amber-600" aria-hidden />
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSave()
            if (e.key === 'Escape') {
              setText(value)
              setEditing(false)
            }
          }}
          onBlur={() => void handleSave()}
          placeholder="输入备注（如：商品详情、成交截图…）"
          className="sf-input h-7 px-2 text-[12px]"
        />
      </div>
    )
  }

  return (
    <button
      type="button"
      className="group/remark -mx-1.5 flex w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-slate-100"
      onClick={() => setEditing(true)}
      title="点击编辑备注"
    >
      <Pencil size={12} className="shrink-0 text-slate-400 group-hover/remark:text-amber-600" aria-hidden />
      {value ? (
        <span className="truncate text-[12px] font-medium text-amber-700">备注：{value}</span>
      ) : (
        <span className="truncate text-[12px] text-slate-400 group-hover/remark:text-slate-600">
          添加备注…
        </span>
      )}
    </button>
  )
}

function TagEditor({
  tags,
  allSuggestions,
  onChange,
}: {
  tags: string[]
  allSuggestions: { name: string; count: number }[]
  onChange: (newTags: string[]) => void
}) {
  const [input, setInput] = useState('')
  const [showSuggest, setShowSuggest] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const filtered = allSuggestions.filter(
    (s) => !tags.includes(s.name) && s.name.toLowerCase().includes(input.toLowerCase()),
  )

  const addTag = (name: string) => {
    const t = name.trim()
    if (t && !tags.includes(t)) {
      onChange([...tags, t])
    }
    setInput('')
    setShowSuggest(false)
    inputRef.current?.focus()
  }

  const removeTag = (name: string) => {
    onChange(tags.filter((t) => t !== name))
  }

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSuggest(false)
      }
    }
    if (showSuggest) document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showSuggest])

  const hasNewTagOption =
    input.trim() && !tags.includes(input.trim()) && !filtered.some((f) => f.name === input.trim())

  return (
    <div className="flex flex-col gap-2" ref={containerRef}>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-full bg-cobalt-50 px-2.5 py-0.5 text-[12px] font-medium text-cobalt-700 ring-1 ring-inset ring-cobalt-200/80"
            >
              #{tag}
              <button
                type="button"
                aria-label={`移除标签 ${tag}`}
                onClick={() => removeTag(tag)}
                className="ml-0.5 rounded-full p-0.5 text-cobalt-500 hover:bg-cobalt-100 hover:text-rose-600"
              >
                <X size={11} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            setShowSuggest(true)
          }}
          onFocus={() => setShowSuggest(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && input.trim()) {
              e.preventDefault()
              addTag(input)
            }
            if (e.key === 'Backspace' && !input && tags.length > 0) {
              removeTag(tags[tags.length - 1])
            }
            if (e.key === 'Escape') setShowSuggest(false)
          }}
          placeholder={
            allSuggestions.length > 0
              ? `输入或选择已有标签（共 ${allSuggestions.length} 个）...`
              : '输入标签后按回车添加...'
          }
          className="sf-input h-8 text-[12.5px]"
        />
        {showSuggest && (
          <div className="absolute bottom-full left-0 right-0 z-20 mb-1.5 max-h-44 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-float">
            {hasNewTagOption && (
              <button
                type="button"
                onClick={() => addTag(input)}
                className="flex w-full items-center gap-1.5 border-b border-slate-100 px-3 py-2 text-left text-[12.5px] font-medium text-cobalt-700 hover:bg-cobalt-50"
              >
                <Plus size={13} aria-hidden />
                创建标签「{input.trim()}」
              </button>
            )}
            {filtered.length > 0 ? (
              <>
                {!input && (
                  <div className="border-b border-slate-100 px-3 py-1.5 text-[11px] font-medium text-slate-400">
                    已有标签（点击添加）
                  </div>
                )}
                {filtered.slice(0, 12).map((s) => (
                  <button
                    type="button"
                    key={s.name}
                    onClick={() => addTag(s.name)}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[12.5px] text-slate-700 hover:bg-slate-50"
                  >
                    <span>#{s.name}</span>
                    <span className="tnum text-[11px] text-slate-400">{s.count} 项</span>
                  </button>
                ))}
                {filtered.length > 12 && (
                  <div className="px-3 py-1.5 text-center text-[11px] text-slate-400">
                    还有 {filtered.length - 12} 个标签，输入关键字筛选
                  </div>
                )}
              </>
            ) : !hasNewTagOption ? (
              <div className="px-3 py-3 text-center text-[12px] text-slate-400">
                {input ? '无匹配标签，按回车直接创建' : '暂无已有标签，输入后按回车创建'}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}

function ImageThumbnail({ material }: { material: Material }) {
  const [url, setUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let isMounted = true
    setUrl(null)
    if (!material.oss_key || !material.file_type.startsWith('image/')) {
      setLoading(false)
      return
    }
    getMaterialPreviewUrl(material.id)
      .then((res) => {
        if (isMounted) {
          setUrl(res.url)
          setLoading(false)
        }
      })
      .catch(() => {
        if (isMounted) setLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [material.id, material.oss_key, material.file_type])

  if (loading) {
    return <Loader2 size={22} className="animate-spin text-slate-400" aria-hidden />
  }

  if (url) {
    return (
      <img
        src={url}
        alt={getMaterialDisplayName(material)}
        loading="lazy"
        onError={() => setUrl(null)}
        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
    )
  }

  return (
    <span className="flex flex-col items-center gap-2 text-xs text-slate-500">
      <ImageIcon size={34} className="text-slate-300" strokeWidth={1.4} aria-hidden />
      {material.oss_key ? '预览加载失败' : '未关联原图'}
    </span>
  )
}

function ChatMaterialView({
  materials,
  onPreview,
  onMasked,
  showToast,
  editingId,
  editValue,
  setEditingId,
  setEditValue,
  saveRename,
  onUpdateRemark,
  onChooseImages,
  uploading,
  searching,
  canMove,
  draggingId,
  onDragStart,
  onDragEnd,
  onDelete,
  onAnalyze,
}: {
  materials: Material[]
  onPreview: (m: Material) => void
  onMasked: (m: Material) => void
  showToast: (msg: string, type: 'success' | 'error') => void
  editingId: number | null
  editValue: string
  setEditingId: (id: number | null) => void
  setEditValue: (v: string) => void
  saveRename: (item: Material) => void
  onUpdateRemark: (id: number, remark: string) => Promise<void>
  onChooseImages: () => void
  uploading: boolean
  searching: boolean
  canMove: boolean
  draggingId: number | null
  onDragStart: (event: React.DragEvent, material: Material) => void
  onDragEnd: () => void
  onDelete: (material: Material) => void
  onAnalyze?: (material: Material) => void
}) {
  const [manualMaskItem, setManualMaskItem] = useState<Material | null>(null)
  const [copyingId, setCopyingId] = useState<string | null>(null)
  const [analysisStatuses, setAnalysisStatuses] = useState<Record<number, string>>({})
  const visibleJobIds = materials.flatMap((item) => item.analysis_job_id ? [item.analysis_job_id] : [])
    .sort((left, right) => left - right).join(',')

  const canViewAnalysis = Boolean(onAnalyze)
  useEffect(() => {
    if (!canViewAnalysis || !visibleJobIds) return
    const controller = new AbortController()
    const ids = [...new Set(visibleJobIds.split(',').map(Number))]
    let timer: number | undefined
    async function refreshAnalysis() {
      try {
        const statuses = await getMaterialAnalysisStatuses(ids, controller.signal)
        if (controller.signal.aborted) return
        setAnalysisStatuses(Object.fromEntries(statuses.map((job) => [job.id, job.status])))
        if (statuses.some((job) => job.status === 'queued' || job.status === 'processing')) {
          timer = window.setTimeout(refreshAnalysis, 3500)
        }
      } catch {
        if (!controller.signal.aborted) timer = window.setTimeout(refreshAnalysis, 10000)
      }
    }
    void refreshAnalysis()
    return () => {
      controller.abort()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [canViewAnalysis, visibleJobIds])

  const maskedMap = useMemo(() => {
    const map = new Map<number, Material>()
    for (const m of materials) {
      if (m.category === 'masked' && m.source_material_id) {
        const existing = map.get(m.source_material_id)
        if (!existing || m.id > existing.id) {
          map.set(m.source_material_id, m)
        }
      }
    }
    return map
  }, [materials])

  const handleCopy = async (e: React.MouseEvent, materialId: number, key: string) => {
    e.stopPropagation()
    setCopyingId(key)
    try {
      await copyImageToClipboard(materialId)
      showToast('已复制到剪贴板', 'success')
    } catch (err: any) {
      showToast(`复制失败: ${err?.message || '未知错误'}`, 'error')
    } finally {
      setCopyingId(null)
    }
  }

  const displayList = materials.filter((m) => m.category !== 'masked')

  if (displayList.length === 0) {
    return (
      <EmptyPanel
        icon={FolderOpen}
        title={searching ? '没有匹配的聊天素材' : '暂无聊天素材'}
        description={searching ? '试试其他关键词。' : '拖入图片或按 Ctrl+V 粘贴截图。'}
        className="rounded-2xl border border-dashed border-slate-200 bg-subtle/50"
      >
        {!searching && (
          <button type="button" className="sf-btn-primary min-h-11" onClick={onChooseImages} disabled={uploading}>
            <Upload size={15} aria-hidden />
            {uploading ? '上传中…' : '选择图片'}
          </button>
        )}
      </EmptyPanel>
    )
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {displayList.map((item) => {
          const maskedItem = maskedMap.get(item.id)
          const hasMasked = !!maskedItem || item.is_pre_masked
          const status = item.analysis_job_id ? analysisStatuses[item.analysis_job_id] : undefined
          const analysisLabel = item.analysis_job_id
            ? (analysisLabels[status || ''] ?? '已提交解析')
            : item.analysis_submission_failed ? '提交失败 · 重试' : '解析已有图片'
          return (
            <div
              key={item.id}
              onClick={() => onPreview(item)}
              tabIndex={0}
              aria-label={getMaterialDisplayName(item)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget || document.querySelector('[aria-modal="true"]')) return
                if (event.key === 'Delete' || event.key === 'Enter') {
                  event.preventDefault()
                  if (event.key === 'Delete') onDelete(item)
                  else onPreview(item)
                }
              }}
              draggable={canMove}
              onDragStart={(event) => onDragStart(event, item)}
              onDragEnd={onDragEnd}
              className={cn(
                'group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-card hover:border-cobalt-300 focus-visible:ring-2 focus-visible:ring-cobalt-500',
                draggingId === item.id && 'opacity-50 ring-2 ring-cobalt-400',
              )}
            >
              <div className="relative aspect-[3/4] overflow-hidden bg-slate-100">
                <div className="pointer-events-none flex h-full w-full items-center justify-center">
                  <ImageThumbnail material={item} />
                </div>

                <button type="button" title="删除图片（Delete）" aria-label={'删除图片 ' + getMaterialDisplayName(item)}
                  onClick={(event) => { event.stopPropagation(); onDelete(item) }}
                  className="absolute right-2 top-2 z-20 grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white text-slate-600 shadow-sm hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                >
                  <Trash2 size={16} aria-hidden />
                </button>

                {hasMasked && (
                  <span className="absolute left-2 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-emerald-600/95 px-2 py-0.5 text-[11px] font-medium text-white shadow-sm">
                    <Check size={10} aria-hidden />
                    已打码
                  </span>
                )}

                <div className="absolute inset-0 flex flex-col justify-end gap-1.5 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-transparent p-2.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => void handleCopy(e, item.id, `orig-${item.id}`)}
                      disabled={copyingId === `orig-${item.id}`}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-white/95 px-2 py-1.5 text-[11.5px] font-medium text-slate-800 shadow-sm hover:bg-white disabled:opacity-50"
                    >
                      {copyingId === `orig-${item.id}` ? <ClipboardCheck size={12} /> : <Copy size={12} />}
                      原图
                    </button>
                    {maskedItem && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => void handleCopy(e, maskedItem.id, `mask-${item.id}`)}
                          disabled={copyingId === `mask-${item.id}`}
                          className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-500 px-2 py-1.5 text-[11.5px] font-medium text-white shadow-sm hover:bg-emerald-600 disabled:opacity-50"
                        >
                          {copyingId === `mask-${item.id}` ? <ClipboardCheck size={12} /> : <Copy size={12} />}
                          打码图
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onPreview(maskedItem)
                          }}
                          title="查看打码图"
                          className="inline-flex items-center justify-center rounded-lg bg-white/90 px-2 py-1.5 text-slate-800 hover:bg-white"
                        >
                          <Eye size={12} />
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setManualMaskItem(item)
                    }}
                    className="sf-btn-primary h-8 w-full text-[12px]"
                  >
                    <Paintbrush size={13} aria-hidden />
                    <span>打码</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-1 flex-col gap-1 border-t border-slate-100 p-3">
                {onAnalyze && item.oss_key && !item.oss_key.startsWith('/media/') && (
                  <button type="button" onClick={(event) => { event.stopPropagation(); onAnalyze(item) }}
                    className="inline-flex min-h-8 self-start items-center gap-1 rounded text-left text-xs font-medium text-cobalt-700 hover:underline">
                    <FileText size={13} aria-hidden />{analysisLabel}
                  </button>
                )}
                {editingId === item.id ? (
                  <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <input
                      autoFocus
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') saveRename(item)
                        if (e.key === 'Escape') setEditingId(null)
                      }}
                      className="sf-input h-7 px-2 text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={() => saveRename(item)}
                      className="sf-icon-btn h-7 w-7 text-emerald-600 hover:bg-emerald-50"
                    >
                      <Check size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="sf-icon-btn h-7 w-7 text-rose-600 hover:bg-rose-50"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ) : (
                  <div className="group/title flex items-center justify-between gap-1">
                    <span
                      className="truncate text-[13px] font-semibold text-slate-900"
                      title={getMaterialDisplayName(item)}
                    >
                      {getMaterialDisplayName(item)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEditingId(item.id)
                        setEditValue(getMaterialDisplayName(item))
                      }}
                      className="sf-icon-btn h-6 w-6 opacity-0 group-hover/title:opacity-100"
                      title="修改名称"
                    >
                      <Pencil size={11} />
                    </button>
                  </div>
                )}

                <div onClick={(e) => e.stopPropagation()}>
                  <RemarkEditor
                    value={item.remark || ''}
                    onSave={(next) => onUpdateRemark(item.id, next)}
                  />
                </div>

                <span className="tnum mt-auto pt-1 text-[11px] text-slate-400">
                  {formatFileSize(item.file_size)} · {getMaterialUploadTime(item)}
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {manualMaskItem && (
        <ManualMaskEditor
          material={manualMaskItem}
          onConfirm={(newMasked) => {
            setManualMaskItem(null)
            onMasked(newMasked)
          }}
          onCancel={() => setManualMaskItem(null)}
          showToast={showToast}
        />
      )}
    </div>
  )
}

export default function MaterialView({ onClose, onOpenJobs, onAnalyze }: {
  onClose: () => void
  onOpenJobs?: () => void
  onAnalyze?: (material: Material) => void
}) {
  const [materials, setMaterials] = useState<Material[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useState<'home' | 'course' | 'report' | 'brand'>('home')
  const [uploading, setUploading] = useState(false)
  const uploadInFlight = useRef(false)
  const materialListRequest = useRef(0)
  const [previewItem, setPreviewItem] = useState<Material | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { showToast } = useToast()
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [attachingOriginal, setAttachingOriginal] = useState(false)
  const previewRequest = useRef(0)

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editValue, setEditValue] = useState('')
  const [deletingItem, setDeletingItem] = useState<Material | null>(null)

  const [folderPath, setFolderPath] = useState<FolderData[]>([])
  const currentFolder = useMemo(
    () => (folderPath.length > 0 ? folderPath[folderPath.length - 1] : null),
    [folderPath],
  )
  const currentFolderId = currentFolder?.id ?? null
  const [folders, setFolders] = useState<FolderData[]>([])
  const [showNewFolderModal, setShowNewFolderModal] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [deletingFolder, setDeletingFolder] = useState<FolderData | null>(null)
  const [renamingFolderId, setRenamingFolderId] = useState<number | null>(null)
  const [renameFolderValue, setRenameFolderValue] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const dragCounter = useRef(0)
  const [draggingMaterialId, setDraggingMaterialId] = useState<number | null>(null)
  const [dropFolderId, setDropFolderId] = useState<number | null>(null)
  const [dropOnRoot, setDropOnRoot] = useState(false)
  const [movingMaterialId, setMovingMaterialId] = useState<number | null>(null)

  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [allTags, setAllTags] = useState<{ name: string; count: number }[]>([])

  const [showRagExport, setShowRagExport] = useState(false)
  const [ragPreview, setRagPreview] = useState<{
    total_materials: number
    tagged_materials: number
    untagged_materials: number
    unmasked_materials?: number
    masked_materials?: number
    total_tags: number
    total_rows: number
    tag_stats: {
      tag: string
      material_count: number
      question_count: number
      sample_questions: string[]
    }[]
  } | null>(null)
  const [ragExporting, setRagExporting] = useState(false)
  const [ragLoading, setRagLoading] = useState(false)
  const [studentOptions, setStudentOptions] = useState<StudentBindingOption[]>([])
  const [studentOptionsLoading, setStudentOptionsLoading] = useState(false)
  const [selectedStudentId, setSelectedStudentId] = useState('')
  const [bindingStudent, setBindingStudent] = useState(false)

  const withOriginalExtension = (newName: string, originalFilename: string) => {
    if (newName.includes('.')) return newName
    const dotIndex = originalFilename.lastIndexOf('.')
    if (dotIndex <= 0 || dotIndex === originalFilename.length - 1) return newName
    const ext = originalFilename.slice(dotIndex + 1)
    return `${newName}.${ext}`
  }

  const fetchFolders = useCallback(async (category: string, parentId?: number | null) => {
    try {
      const data = await getFolders(category, parentId)
      setFolders(data)
    } catch {
      setFolders([])
    }
  }, [])

  const navigateToFolder = useCallback(
    (folder: FolderData) => {
      setFolderPath((prev) => [...prev, folder])
      const cat = activeTab === 'brand' ? 'brand' : 'report'
      void fetchFolders(cat, folder.id)
    },
    [activeTab, fetchFolders],
  )

  const navigateToRoot = useCallback(() => {
    setFolderPath([])
    const cat = activeTab === 'brand' ? 'brand' : 'report'
    void fetchFolders(cat)
  }, [activeTab, fetchFolders])

  const navigateToBreadcrumb = useCallback(
    (idx: number) => {
      const newPath = folderPath.slice(0, idx + 1)
      setFolderPath(newPath)
      const cat = activeTab === 'brand' ? 'brand' : 'report'
      const parentId = newPath[newPath.length - 1]?.id
      void fetchFolders(cat, parentId)
    },
    [activeTab, fetchFolders, folderPath],
  )

  const loadStudentOptions = useCallback(async () => {
    setStudentOptionsLoading(true)
    try {
      const items = await getStudentDirectory()
      setStudentOptions(items.map((item) => ({ id: item.id, name: item.name })))
    } catch {
      setStudentOptions([])
    } finally {
      setStudentOptionsLoading(false)
    }
  }, [])

  const fetchMaterials = useCallback(async () => {
    const requestId = ++materialListRequest.current
    setLoading(true)
    setError(null)
    try {
      const reqCategory = activeTab === 'home' || activeTab === 'brand' ? undefined : activeTab
      const hasGlobalFilter = !!(selectedTag || searchQuery)
      const folderId =
        !hasGlobalFilter && (activeTab === 'report' || activeTab === 'brand') && currentFolderId
          ? currentFolderId
          : undefined
      const allFolders = activeTab === 'home' || hasGlobalFilter
      const res = await getMaterials({
        category: reqCategory,
        search: searchQuery || undefined,
        tag: selectedTag || undefined,
        folder_id: folderId,
        all_folders: allFolders || undefined,
        page_size: 200,
      })
      if (materialListRequest.current === requestId) setMaterials(res.items)
    } catch (err: any) {
      if (materialListRequest.current === requestId) {
        setError(err?.response?.data?.detail || '加载失败，请检查后端服务是否启动')
      }
    } finally {
      if (materialListRequest.current === requestId) setLoading(false)
    }
  }, [activeTab, searchQuery, selectedTag, currentFolderId])

  const refreshVisibleMaterials = useRef(fetchMaterials)
  useEffect(() => {
    refreshVisibleMaterials.current = fetchMaterials
  }, [fetchMaterials])

  const fetchTags = useCallback(async (tab: typeof activeTab) => {
    try {
      const category = tab === 'report' || tab === 'brand' || tab === 'course' ? tab : undefined
      const data = await getMaterialTags(category)
      setAllTags(data)
    } catch {
      setAllTags([])
    }
  }, [])

  useEffect(() => {
    void fetchMaterials()
  }, [fetchMaterials])

  useEffect(() => {
    setFolderPath([])
    if (activeTab === 'report') void fetchFolders('report')
    else if (activeTab === 'brand') void fetchFolders('brand')
  }, [activeTab, fetchFolders])

  useEffect(() => {
    setSelectedStudentId('')
    if (previewItem?.category === 'report' && !previewItem.bound_student_id) {
      void loadStudentOptions()
    }
  }, [previewItem?.id, previewItem?.category, previewItem?.bound_student_id, loadStudentOptions])

  useEffect(() => {
    setSelectedTag(null)
    void fetchTags(activeTab)
  }, [activeTab, fetchTags])

  const filteredMaterials = useMemo(
    () =>
      materials.filter((item) => {
        const q = searchQuery.toLowerCase()
        const matchesSearch =
          item.filename.toLowerCase().includes(q) ||
          (item.title && item.title.toLowerCase().includes(q)) ||
          item.tags.some((t) => t.toLowerCase().includes(q))
        const matchesCategory = activeTab === 'home' || activeTab === 'brand' || item.category === activeTab
        return matchesSearch && matchesCategory
      }),
    [materials, searchQuery, activeTab],
  )

  const previewNavigation = getMaterialPreviewNavigation(filteredMaterials, previewItem?.id)
  const canUseFolderDragMove =
    (activeTab === 'report' || activeTab === 'brand') && !selectedTag && canDragMaterialMove(searchQuery) && movingMaterialId == null

  const resetFolderDragState = useCallback(() => {
    setDraggingMaterialId(null)
    setDropFolderId(null)
    setDropOnRoot(false)
  }, [])

  const handleMoveMaterialToFolder = useCallback(
    async (targetFolderId: number | null, folderName?: string) => {
      if (draggingMaterialId == null) return
      const moveTarget = getMoveTarget({ currentFolderId, targetFolderId, searchQuery })
      if (!moveTarget) {
        resetFolderDragState()
        return
      }
      setMovingMaterialId(draggingMaterialId)
      try {
        await moveMaterial(draggingMaterialId, moveTarget.folder_id)
        setMaterials((prev) => buildMaterialMoveSuccessState(prev, draggingMaterialId).materials)
        await Promise.all([fetchMaterials(), fetchFolders(activeTab, currentFolder?.id)])
        showToast(folderName ? `已移动到「${folderName}」` : moveTarget.successMessage, 'success')
      } catch (err: any) {
        showToast(getErrorMessage(err, '移动素材失败'), 'error')
      } finally {
        setMovingMaterialId(null)
        resetFolderDragState()
      }
    },
    [
      currentFolder?.id,
      activeTab,
      currentFolderId,
      draggingMaterialId,
      fetchFolders,
      fetchMaterials,
      resetFolderDragState,
      searchQuery,
      showToast,
    ],
  )

  const handleMaterialDragStart = useCallback(
    (event: React.DragEvent, material: Material) => {
      if (!canUseFolderDragMove || material.file_type === 'folder') {
        event.preventDefault()
        return
      }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', String(material.id))
      event.dataTransfer.setData('application/x-workspace-material', String(material.id))
      setDraggingMaterialId(material.id)
    },
    [canUseFolderDragMove],
  )

  const handleMaterialDragEnd = useCallback(() => {
    if (movingMaterialId == null) resetFolderDragState()
  }, [movingMaterialId, resetFolderDragState])

  const handleFolderDragOver = useCallback(
    (event: React.DragEvent, folder: FolderData) => {
      if (!canUseFolderDragMove || draggingMaterialId == null) return
      const moveTarget = getMoveTarget({ currentFolderId, targetFolderId: folder.id, searchQuery })
      if (!moveTarget) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (dropFolderId !== folder.id) setDropFolderId(folder.id)
      if (dropOnRoot) setDropOnRoot(false)
    },
    [canUseFolderDragMove, currentFolderId, draggingMaterialId, dropFolderId, dropOnRoot, searchQuery],
  )

  const handleFolderDragLeave = useCallback(
    (event: React.DragEvent, folderId: number) => {
      const nextTarget = event.relatedTarget as Node | null
      if (nextTarget && event.currentTarget.contains(nextTarget)) return
      if (dropFolderId === folderId) setDropFolderId(null)
    },
    [dropFolderId],
  )

  const handleFolderDrop = useCallback(
    async (event: React.DragEvent, folder: FolderData) => {
      if (!event.dataTransfer.types.includes('application/x-workspace-material')) return
      event.preventDefault()
      event.stopPropagation()
      await handleMoveMaterialToFolder(folder.id, folder.name)
    },
    [handleMoveMaterialToFolder],
  )

  const handleRootDragOver = useCallback(
    (event: React.DragEvent) => {
      if (!canUseFolderDragMove || draggingMaterialId == null) return
      const moveTarget = getMoveTarget({ currentFolderId, targetFolderId: null, searchQuery })
      if (!moveTarget) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (!dropOnRoot) setDropOnRoot(true)
      if (dropFolderId != null) setDropFolderId(null)
    },
    [canUseFolderDragMove, currentFolderId, draggingMaterialId, dropFolderId, dropOnRoot, searchQuery],
  )

  const handleRootDragLeave = useCallback(
    (event: React.DragEvent) => {
      const nextTarget = event.relatedTarget as Node | null
      if (nextTarget && event.currentTarget.contains(nextTarget)) return
      if (dropOnRoot) setDropOnRoot(false)
    },
    [dropOnRoot],
  )

  const handleRootDrop = useCallback(
    async (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes('application/x-workspace-material')) return
      event.preventDefault()
      event.stopPropagation()
      await handleMoveMaterialToFolder(null)
    },
    [handleMoveMaterialToFolder],
  )

  const getFileIcon = (fileType: string) => {
    if (fileType.includes('pdf')) {
      return (
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 ring-1 ring-inset ring-rose-200/80">
          <FileText size={18} aria-hidden />
        </span>
      )
    }
    if (fileType.includes('presentation') || fileType.includes('powerpoint')) {
      return (
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 ring-1 ring-inset ring-amber-200/80">
          <FileType2 size={18} aria-hidden />
        </span>
      )
    }
    if (fileType.startsWith('image/')) {
      return (
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/80">
          <ImageIcon size={18} aria-hidden />
        </span>
      )
    }
    return (
      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200/80">
        <File size={18} aria-hidden />
      </span>
    )
  }

  const uploadFiles = useCallback(async (files: File[]) => {
    if (!files.length || uploadInFlight.current) return
    if (activeTab === 'brand' && files.some((file) => !file.type.startsWith('image/'))) {
      showToast('聊天素材请上传截图图片。', 'error')
      return
    }
    uploadInFlight.current = true
    setUploading(true)
    let successCount = 0
    let analysisFailures = 0
    const failures: string[] = []
    try {
      for (const file of files) {
        const isImage = file.type.startsWith('image/')
        const category = activeTab === 'brand' ? 'brand' : isImage ? 'report' : 'course'
        const uploadFolderId =
          (activeTab === 'report' || activeTab === 'brand') && currentFolderId && category === activeTab
            ? currentFolderId
            : undefined
        try {
          const record = await proxyUploadMaterial(file, category, file.name.replace(/\.[^/.]+$/, ''), uploadFolderId)
          successCount += 1
          if (record.analysis_submission_failed) analysisFailures += 1
        } catch (error) {
          failures.push(file.name + '：' + getErrorMessage(error, '上传失败'))
        }
      }
      if (failures.length) {
        showToast(
          files.length === 1 ? failures[0] : '已上传 ' + successCount + ' 张，' + failures.length + ' 张失败。' + failures[0],
          'error',
        )
      } else if (analysisFailures) {
        showToast('截图已保存，' + analysisFailures + ' 张暂未提交解析，可在图片卡片上重试。', 'error')
      } else {
        const analysisNotice = activeTab === 'brand' ? '，已提交后台解析' : ''
        showToast('成功上传 ' + successCount + ' 个文件' + analysisNotice, 'success')
      }
    } finally {
      uploadInFlight.current = false
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
      if (successCount) void refreshVisibleMaterials.current()
    }
  }, [activeTab, currentFolderId, showToast])

  const modalOpen = Boolean(previewItem || deletingItem || showNewFolderModal || deletingFolder || showRagExport)
  useEffect(() => {
    if (activeTab !== 'brand' || modalOpen) return

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
      const editingText = event.composedPath().some((target) =>
        target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select')),
      )
      if (editingText || !event.clipboardData) return
      const isImage = (file: File) => file.type.startsWith('image/')
      let images = Array.from(event.clipboardData.files).filter(isImage)
      if (!images.length) {
        images = Array.from(event.clipboardData.items)
          .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null)
      }
      if (!images.length) return
      event.preventDefault()
      if (uploadInFlight.current) {
        showToast('正在上传，请稍后再粘贴截图', 'error')
        return
      }
      const timestamp = new Date().toISOString().slice(0, 23).replace(/[:.T]/g, '-')
      const files = images.map((file, index) => {
        if (file.name && !/^image\.[a-z0-9]+$/i.test(file.name)) return file
        const extension = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
        const suffix = images.length > 1 ? '-' + (index + 1) : ''
        return new window.File([file], '聊天截图-' + timestamp + suffix + '.' + extension, { type: file.type })
      })
      void uploadFiles(files)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [activeTab, modalOpen, showToast, uploadFiles])

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return
    await uploadFiles(Array.from(e.target.files))
  }

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current += 1
    setDragOver(true)
  }

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current -= 1
    if (dragCounter.current <= 0) {
      dragCounter.current = 0
      setDragOver(false)
    }
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current = 0
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length > 0) await uploadFiles(files)
  }

  const handleDownload = async (item: Material) => {
    try {
      showToast(`正在获取下载链接: ${getMaterialDisplayName(item)}`, 'info')
      const res = await getMaterialDownloadUrl(item.id)
      window.open(res.url, '_blank')
      setMaterials((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, download_count: m.download_count + 1 } : m)),
      )
    } catch (err: any) {
      showToast(`下载失败: ${err?.response?.data?.detail || '请稍后重试'}`, 'error')
    }
  }

  const saveRename = async (item: Material) => {
    const nextName = editValue.trim()
    const currentDisplayName = getMaterialDisplayName(item)
    if (!nextName || nextName === currentDisplayName) {
      setEditingId(null)
      return
    }
    try {
      const nextFilename = withOriginalExtension(nextName, item.filename)
      await updateMaterial(item.id, { title: nextName, filename: nextFilename })
      showToast('名称修改成功', 'success')
      setMaterials((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, title: nextName, filename: nextFilename } : m)),
      )
      setPreviewItem((prev) =>
        prev && prev.id === item.id ? { ...prev, title: nextName, filename: nextFilename } : prev,
      )
    } catch (err: any) {
      showToast(`修改失败: ${err?.response?.data?.detail || '请稍后重试'}`, 'error')
    } finally {
      setEditingId(null)
    }
  }

  const updateRemarkForMaterial = async (materialId: number, newRemark: string) => {
    try {
      await updateMaterial(materialId, { remark: newRemark })
      setMaterials((prev) =>
        prev.map((m) => (m.id === materialId ? { ...m, remark: newRemark || null } : m)),
      )
      setPreviewItem((prev) =>
        prev && prev.id === materialId ? { ...prev, remark: newRemark || null } : prev,
      )
      showToast('备注已保存', 'success')
    } catch {
      showToast('备注保存失败', 'error')
    }
  }

  const confirmDelete = async () => {
    if (!deletingItem) return
    try {
      await deleteMaterial(deletingItem.id)
      showToast('素材已删除', 'success')
      setMaterials((prev) => prev.filter((m) => m.id !== deletingItem.id))
      if (previewItem?.id === deletingItem.id) setPreviewItem(null)
    } catch (err: any) {
      showToast(`删除失败: ${err?.response?.data?.detail || '请稍后重试'}`, 'error')
    } finally {
      setDeletingItem(null)
    }
  }

  const handlePreview = async (item: Material) => {
    const requestId = ++previewRequest.current
    setPreviewItem(item)
    setPreviewUrl(null)
    setPreviewLoading(Boolean(item.oss_key))
    if (!item.oss_key) return
    try {
      const res = await getMaterialPreviewUrl(item.id)
      if (previewRequest.current === requestId) setPreviewUrl(res.url)
    } catch {
      // The preview pane shows an unavailable state if the URL could not be loaded.
    } finally {
      if (previewRequest.current === requestId) setPreviewLoading(false)
    }
  }

  const handleAttachOriginal = async (item: Material, file: File) => {
    const requestId = previewRequest.current
    setAttachingOriginal(true)
    try {
      const updated = await attachMaterialOriginal(item.id, file)
      setMaterials((previous) => previous.map((entry) => entry.id === updated.id ? updated : entry))
      if (previewRequest.current === requestId) await handlePreview(updated)
      showToast('原件已上传', 'success')
    } catch (error: any) {
      showToast(error?.response?.data?.detail || '原件上传失败，请重试', 'error')
    } finally {
      setAttachingOriginal(false)
    }
  }

  const closePreview = () => {
    previewRequest.current += 1
    setPreviewItem(null)
  }

  const syncMaterialState = useCallback((nextMaterial: Material) => {
    setMaterials((prev) => prev.map((m) => (m.id === nextMaterial.id ? nextMaterial : m)))
    setPreviewItem((prev) => (prev && prev.id === nextMaterial.id ? nextMaterial : prev))
  }, [])

  const handleBindStudent = async () => {
    if (!previewItem || previewItem.category !== 'report' || !selectedStudentId) return
    setBindingStudent(true)
    try {
      const updatedStudent = await bindStudentMainReport(Number(selectedStudentId), previewItem.id)
      syncMaterialState({
        ...previewItem,
        bound_student_id: updatedStudent.id,
        bound_student_name: updatedStudent.name,
      })
      setSelectedStudentId('')
      showToast(`已关联客户「${updatedStudent.name}」`, 'success')
    } catch (err: any) {
      showToast(getErrorMessage(err, '关联客户失败'), 'error')
    } finally {
      setBindingStudent(false)
    }
  }

  const handleUnbindStudent = async () => {
    if (!previewItem?.bound_student_id) return
    setBindingStudent(true)
    try {
      await unbindStudentMainReport(previewItem.bound_student_id)
      syncMaterialState({
        ...previewItem,
        bound_student_id: null,
        bound_student_name: null,
      })
      showToast('客户关联已解除', 'success')
      void loadStudentOptions()
    } catch (err: any) {
      showToast(getErrorMessage(err, '解除关联失败'), 'error')
    } finally {
      setBindingStudent(false)
    }
  }

  const handleCreateFolderSubmit = async () => {
    const name = newFolderName.trim()
    if (!name || creatingFolder) return
    setCreatingFolder(true)
    try {
      await createFolder(name, activeTab, currentFolderId)
      showToast(`文件夹「${name}」创建成功`, 'success')
      void fetchFolders(activeTab, currentFolderId ?? undefined)
      setShowNewFolderModal(false)
    } catch (err: any) {
      showToast(err?.response?.data?.detail || '创建失败', 'error')
    } finally {
      setCreatingFolder(false)
    }
  }

  const confirmDeleteFolder = async () => {
    if (!deletingFolder) return
    try {
      await deleteFolder(deletingFolder.id)
      showToast(`文件夹「${deletingFolder.name}」已删除`, 'success')
      if (currentFolder?.id === deletingFolder.id) {
        const parentPath = folderPath.slice(0, -1)
        setFolderPath(parentPath)
        void fetchFolders(activeTab, parentPath[parentPath.length - 1]?.id)
      } else {
        void fetchFolders(activeTab, currentFolderId ?? undefined)
      }
    } catch (err: any) {
      showToast(err?.response?.data?.detail || '删除失败', 'error')
    } finally {
      setDeletingFolder(null)
    }
  }

  const renderFolderCards = (category: 'report' | 'brand', enableDrop: boolean) => {
    if (searchQuery || folders.length === 0) return null
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
        {folders.map((folder) => (
          <div
            key={`folder-${folder.id}`}
            onClick={() => navigateToFolder(folder)}
            onDragOver={enableDrop ? (e) => handleFolderDragOver(e, folder) : undefined}
            onDragLeave={enableDrop ? (e) => handleFolderDragLeave(e, folder.id) : undefined}
            onDrop={enableDrop ? (e) => void handleFolderDrop(e, folder) : undefined}
            className={cn(
              'group relative flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border bg-white p-3.5 shadow-card transition-all hover:border-cobalt-300 hover:bg-cobalt-50/30',
              dropFolderId === folder.id
                ? 'border-cobalt-500 bg-cobalt-50 ring-2 ring-cobalt-500/25'
                : 'border-slate-200/85',
            )}
          >
            {renamingFolderId === folder.id ? (
              <div className="flex w-full flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <Folder size={28} className="text-cobalt-500" />
                <input
                  type="text"
                  autoFocus
                  value={renameFolderValue}
                  onChange={(e) => setRenameFolderValue(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter') {
                      const n = renameFolderValue.trim()
                      if (n && n !== folder.name) {
                        try {
                          await renameFolder(folder.id, n)
                          showToast('重命名成功', 'success')
                          void fetchFolders(category, currentFolder?.id)
                        } catch (err: any) {
                          showToast(err?.response?.data?.detail || '重命名失败', 'error')
                        }
                      }
                      setRenamingFolderId(null)
                    }
                    if (e.key === 'Escape') setRenamingFolderId(null)
                  }}
                  className="sf-input h-7 px-2 text-center text-[12px]"
                />
              </div>
            ) : (
              <>
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-cobalt-50 text-cobalt-600 transition-transform group-hover:scale-105">
                  <Folder size={22} aria-hidden />
                </span>
                <span
                  className="w-full truncate text-center text-[13px] font-medium text-slate-800"
                  title={folder.name}
                >
                  {folder.name}
                </span>
                <span className="tnum text-[11px] text-slate-400">{folder.file_count} 个文件</span>
                <div className="absolute right-1.5 top-1.5 flex gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setRenamingFolderId(folder.id)
                      setRenameFolderValue(folder.name)
                    }}
                    className="sf-icon-btn h-6 w-6 bg-white/90 shadow-sm hover:text-cobalt-700"
                    title="重命名文件夹"
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setDeletingFolder(folder)
                    }}
                    className="sf-icon-btn h-6 w-6 bg-white/90 shadow-sm hover:bg-rose-50 hover:text-rose-600"
                    title="删除文件夹"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag-and-drop Upload Overlay */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] animate-fade-in">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-cobalt-400 bg-white px-12 py-10 shadow-modal">
            <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-cobalt-50 text-cobalt-600">
              <Upload size={26} aria-hidden />
            </span>
            <p className="text-[16px] font-semibold text-slate-900">松开文件即可上传至素材库</p>
            <p className="text-[13px] text-slate-500">支持图片、PDF、PPT 及常见办公文档</p>
          </div>
        </div>
      )}

      <input type="file" ref={fileInputRef} onChange={handleUpload} accept={activeTab === 'brand' ? 'image/*' : undefined} className="hidden" multiple />

      <PageHeader
        icon={FolderOpen}
        title="素材库"
        description="集中管理商品资料、活动海报、聊天打码素材与 RAG 标签资产。"
        onBack={onClose}
        actions={
          <>
            {onOpenJobs && (
              <button type="button" className="sf-btn-secondary" onClick={onOpenJobs}>
                <FileText size={15} aria-hidden />处理任务
              </button>
            )}
            {(activeTab === 'report' || activeTab === 'brand') && (
              <button
                type="button"
                onClick={async () => {
                  const cat = activeTab === 'brand' ? 'brand' : 'report'
                  setShowRagExport(true)
                  setRagLoading(true)
                  try {
                    const data = await previewMaterialsRag(cat)
                    setRagPreview(data)
                  } catch (err: any) {
                    showToast(err?.response?.data?.detail || '预览失败', 'error')
                    setShowRagExport(false)
                  } finally {
                    setRagLoading(false)
                  }
                }}
                className="sf-btn-secondary"
              >
                <Download size={15} aria-hidden />
                <span>导出知识库</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              title={activeTab === 'brand' ? '也可按 Ctrl+V 或 ⌘V 粘贴截图' : undefined}
              className="sf-btn-primary"
            >
              {uploading ? (
                <Loader2 size={15} className="animate-spin" aria-hidden />
              ) : (
                <Upload size={15} aria-hidden />
              )}
              <span>{uploading ? '上传中...' : '上传素材'}</span>
              {activeTab === 'brand' && !uploading && (
                <kbd aria-hidden="true" className="ml-1 hidden rounded bg-white/15 px-1.5 py-0.5 font-sans text-[10px] leading-tight sm:inline">
                  {navigator.platform.includes('Mac') ? '⌘V' : 'Ctrl+V'}
                </kbd>
              )}
            </button>
          </>
        }
      />

      {/* Category Tabs + Search Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-subtle/60 px-5 py-3 sm:px-6">
        <div
          role="group"
          aria-label="素材分类"
          className="inline-flex items-center rounded-[10px] border border-slate-200/90 bg-slate-100/80 p-0.5"
        >
          {(
            [
              ['home', '概览首页'],
              ['course', '商品资料'],
              ['report', '活动海报'],
              ['brand', '聊天素材'],
            ] as const
          ).map(([tab, label]) => {
            const active = activeTab === tab
            return (
              <button
                key={tab}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTab(tab)}
                className={cn(
                  'h-8 rounded-lg px-3 text-[13px] font-medium transition-all',
                  active
                    ? 'bg-white text-slate-900 shadow-card ring-1 ring-slate-200/70'
                    : 'text-slate-500 hover:text-slate-900',
                )}
              >
                {label}
              </button>
            )
          })}
        </div>

        <div className="relative min-w-[210px] flex-1 sm:max-w-[300px]">
          <Search
            size={15}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            aria-hidden
          />
          <input
            type="search"
            aria-label="搜索素材"
            placeholder="搜索文件名、标题或标签..."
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
      </div>

      {/* Tag Filter Ribbon */}
      {allTags.length > 0 && activeTab !== 'home' && (
        <fieldset className="shrink-0 border-b border-slate-200/70 bg-white px-5 py-2.5 sm:px-6">
          <legend className="sr-only">按素材标签筛选</legend>
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
            <Tag size={13} className="mr-1 shrink-0 text-slate-400" aria-hidden />
            <button
              type="button"
              aria-pressed={!selectedTag}
              onClick={() => setSelectedTag(null)}
              className={cn(
                'shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors',
                !selectedTag
                  ? 'bg-cobalt-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80',
              )}
            >
              全部标签
            </button>
            {allTags.map((t) => {
              const active = selectedTag === t.name
              return (
                <button
                  type="button"
                  key={t.name}
                  aria-pressed={active}
                  onClick={() => setSelectedTag(active ? null : t.name)}
                  className={cn(
                    'tnum inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors',
                    active
                      ? 'bg-cobalt-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80',
                  )}
                >
                  <span>#{t.name}</span>
                  <span className={cn('text-[11px]', active ? 'text-cobalt-100' : 'text-slate-400')}>
                    {t.count}
                  </span>
                </button>
              )
            })}
          </div>
        </fieldset>
      )}

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-2.5 py-20 text-slate-500" role="status">
            <Loader2 size={22} className="animate-spin text-cobalt-600" aria-hidden />
            <p className="text-[13px] font-medium">正在加载素材库…</p>
          </div>
        ) : error ? (
          <EmptyPanel icon={AlertTriangle} title="素材加载失败" description={error}>
            <button type="button" onClick={fetchMaterials} className="sf-btn-secondary">
              重新加载
            </button>
          </EmptyPanel>
        ) : activeTab === 'home' ? (
          <div className="mx-auto max-w-7xl space-y-8 pb-8">
            {!searchQuery && (
              <section aria-labelledby="material-index-title">
                <h2 id="material-index-title" className="mb-3 text-[13.5px] font-semibold text-slate-900">
                  按分类浏览
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: 'course',
                        name: '商品资料',
                        detail: '商品规格文档、PDF 卖点与培训课件',
                        icon: FileText,
                        tone: 'bg-rose-50 text-rose-600 ring-rose-200/80',
                      },
                      {
                        id: 'report',
                        name: '活动海报',
                        detail: '成交喜报、活动宣传图与文件夹归档',
                        icon: ImageIcon,
                        tone: 'bg-cobalt-50 text-cobalt-600 ring-cobalt-200/80',
                      },
                      {
                        id: 'brand',
                        name: '聊天素材',
                        detail: '高频沟通截图与隐私笔刷打码工作台',
                        icon: FolderOpen,
                        tone: 'bg-emerald-50 text-emerald-600 ring-emerald-200/80',
                      },
                    ] as const
                  ).map(({ id, name, detail, icon: Icon, tone }) => (
                    <button
                      type="button"
                      key={id}
                      onClick={() => setActiveTab(id)}
                      className="group flex items-center gap-3.5 rounded-xl border border-slate-200/85 bg-white p-4 text-left shadow-card transition-all hover:border-cobalt-300 hover:shadow-float"
                    >
                      <span
                        className={cn(
                          'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset',
                          tone,
                        )}
                      >
                        <Icon size={20} strokeWidth={1.8} aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <strong className="block text-[14px] font-semibold text-slate-900 group-hover:text-cobalt-700">
                          {name}
                        </strong>
                        <small className="mt-0.5 block truncate text-[12px] text-slate-500">
                          {detail}
                        </small>
                      </span>
                      <ChevronRight
                        size={16}
                        className="shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-cobalt-600"
                        aria-hidden
                      />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Recommended Course Docs */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-slate-900">
                  <FileText size={16} className="text-cobalt-600" aria-hidden />
                  推荐商品资料
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('course')}
                  className="sf-btn-ghost h-8 px-2.5 text-[12.5px] text-cobalt-700"
                >
                  查看全部 <ChevronRight size={14} aria-hidden />
                </button>
              </div>

              <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200/85 bg-white">
                {filteredMaterials
                  .filter((m) => m.category === 'course')
                  .slice(0, 4)
                  .map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-slate-50/80"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {getFileIcon(item.file_type)}
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => void handlePreview(item)}
                            className="truncate text-left text-[13.5px] font-medium text-slate-900 hover:text-cobalt-700"
                          >
                            {getMaterialDisplayName(item)}
                          </button>
                          <div className="tnum mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400">
                            <span>{formatFileSize(item.file_size)}</span>
                            <span>·</span>
                            <span>上传于 {getMaterialUploadTime(item)}</span>
                            {item.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`下载：${getMaterialDisplayName(item)}`}
                        onClick={() => void handleDownload(item)}
                        className="sf-icon-btn hover:bg-cobalt-50 hover:text-cobalt-700"
                      >
                        <Download size={15} aria-hidden />
                      </button>
                    </div>
                  ))}
                {filteredMaterials.filter((m) => m.category === 'course').length === 0 && (
                  <div className="px-4 py-8 text-center text-[13px] text-slate-400">暂无商品资料</div>
                )}
              </div>
            </section>

            {/* Recent Posters */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-slate-900">
                  <ImageIcon size={16} className="text-cobalt-600" aria-hidden />
                  最近海报
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('report')}
                  className="sf-btn-ghost h-8 px-2.5 text-[12.5px] text-cobalt-700"
                >
                  查看全部 <ChevronRight size={14} aria-hidden />
                </button>
              </div>

              {filteredMaterials.filter((m) => m.category === 'report').length === 0 ? (
                <div className="rounded-xl border border-slate-200/80 bg-subtle/40 p-8 text-center text-[13px] text-slate-400">
                  暂无最新海报
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {filteredMaterials
                    .filter((m) => m.category === 'report')
                    .slice(0, 6)
                    .map((item) => (
                      <div
                        key={item.id}
                        className="group overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-card transition-all hover:border-cobalt-300 hover:shadow-float"
                      >
                        <button
                          type="button"
                          aria-label={`预览：${getMaterialDisplayName(item)}`}
                          onClick={() => void handlePreview(item)}
                          className="relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden bg-slate-100"
                        >
                          <ImageThumbnail material={item} />
                          <span className="absolute bottom-2 right-2 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/95 text-slate-700 shadow-sm opacity-90 transition-opacity group-hover:opacity-100">
                            <Eye size={15} aria-hidden />
                          </span>
                        </button>
                        <div className="flex items-center justify-between gap-2 border-t border-slate-100 p-2.5">
                          <div className="min-w-0 flex-1">
                            <p
                              className="truncate text-[12.5px] font-medium text-slate-900"
                              title={getMaterialDisplayName(item)}
                            >
                              {getMaterialDisplayName(item)}
                            </p>
                            <p className="tnum mt-0.5 truncate text-[11px] text-slate-400">
                              {getMaterialUploadTime(item)}
                            </p>
                          </div>
                          <button
                            type="button"
                            aria-label={`下载：${getMaterialDisplayName(item)}`}
                            onClick={() => void handleDownload(item)}
                            className="sf-icon-btn h-7 w-7 hover:bg-cobalt-50 hover:text-cobalt-700"
                          >
                            <Download size={14} aria-hidden />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </section>
          </div>
        ) : activeTab === 'course' ? (
          <div className="mx-auto max-w-6xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[14.5px] font-semibold text-slate-900">商品资料文档</h2>
              <span className="tnum text-[12.5px] text-slate-500">共 {filteredMaterials.length} 个文件</span>
            </div>

            {filteredMaterials.length === 0 ? (
              <EmptyPanel
                icon={FolderOpen}
                title={searchQuery ? '没有找到匹配的商品资料' : '暂无商品资料'}
                description={searchQuery ? '试试换一个关键词。' : '点击右上角上传商品手册、PDF 或培训 PPT。'}
              />
            ) : (
              <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200/85 bg-white">
                {filteredMaterials.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-slate-50/70"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3.5">
                      {getFileIcon(item.file_type)}
                      <div className="min-w-0 flex-1">
                        {editingId === item.id ? (
                          <div className="flex max-w-md items-center gap-1.5">
                            <input
                              type="text"
                              aria-label="素材名称"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void saveRename(item)
                                if (e.key === 'Escape') setEditingId(null)
                              }}
                              autoFocus
                              className="sf-input h-8 text-[13px]"
                            />
                            <button
                              type="button"
                              aria-label="保存名称"
                              onClick={() => void saveRename(item)}
                              className="sf-icon-btn text-emerald-600 hover:bg-emerald-50"
                            >
                              <Check size={15} />
                            </button>
                            <button
                              type="button"
                              aria-label="取消重命名"
                              onClick={() => setEditingId(null)}
                              className="sf-icon-btn text-rose-600 hover:bg-rose-50"
                            >
                              <X size={15} />
                            </button>
                          </div>
                        ) : (
                          <div className="group/title flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handlePreview(item)}
                              className="truncate text-left text-[14px] font-semibold text-slate-900 hover:text-cobalt-700"
                            >
                              {getMaterialDisplayName(item)}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setEditingId(item.id)
                                setEditValue(getMaterialDisplayName(item))
                              }}
                              className="sf-icon-btn h-6 w-6 opacity-0 group-hover/title:opacity-100"
                              aria-label="修改名称"
                              title="修改名称"
                            >
                              <Pencil size={12} />
                            </button>
                          </div>
                        )}
                        <div className="tnum mt-1 flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
                          <span>{formatFileSize(item.file_size)}</span>
                          <span className="text-slate-300">·</span>
                          <span>上传于 {getMaterialUploadTime(item)}</span>
                          {item.tags.map((tag) => (
                            <button
                              type="button"
                              key={tag}
                              onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors',
                                selectedTag === tag
                                  ? 'bg-cobalt-600 text-white'
                                  : 'bg-slate-100 text-slate-600 hover:bg-cobalt-50 hover:text-cobalt-700',
                              )}
                            >
                              #{tag}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handlePreview(item)}
                        className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
                      >
                        <Eye size={14} aria-hidden />
                        预览
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDownload(item)}
                        className="sf-btn-secondary h-8 px-2.5 text-[12.5px]"
                      >
                        <Download size={14} aria-hidden />
                        下载
                      </button>
                      <button
                        type="button"
                        aria-label="删除素材"
                        onClick={() => setDeletingItem(item)}
                        className="sf-icon-btn hover:bg-rose-50 hover:text-rose-600"
                        title="删除素材"
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : activeTab === 'report' ? (
          <div className="mx-auto max-w-7xl space-y-5 pb-8">
            {/* Breadcrumb & Folder Action Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={navigateToRoot}
                  onDragOver={handleRootDragOver}
                  onDragLeave={handleRootDragLeave}
                  onDrop={handleRootDrop}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13.5px] transition-all',
                    currentFolder
                      ? 'font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                      : 'font-semibold text-slate-900',
                    dropOnRoot && 'bg-cobalt-50 text-cobalt-700 ring-2 ring-cobalt-400',
                  )}
                >
                  <ImageIcon size={16} className="text-cobalt-600" aria-hidden />
                  活动海报
                </button>
                {folderPath.map((f, idx) => (
                  <span key={f.id} className="inline-flex items-center gap-1">
                    <ChevronRight size={14} className="text-slate-400" aria-hidden />
                    {idx < folderPath.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => navigateToBreadcrumb(idx)}
                        className="rounded-md px-2 py-1 text-[13px] text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        {f.name}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-cobalt-50 px-2.5 py-1 text-[13px] font-medium text-cobalt-700">
                        <Folder size={13} aria-hidden />
                        {f.name}
                      </span>
                    )}
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-3">
                {!searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewFolderName('')
                      setShowNewFolderModal(true)
                    }}
                    className="sf-btn-secondary h-8 px-3 text-[12.5px]"
                  >
                    <FolderPlus size={14} aria-hidden />
                    <span>新建文件夹</span>
                  </button>
                )}
                <span className="tnum text-[12.5px] text-slate-500">
                  共 {filteredMaterials.length} 个文件
                </span>
              </div>
            </div>

            {renderFolderCards('report', true)}

            {filteredMaterials.length === 0 ? (
              <EmptyPanel
                icon={FolderOpen}
                title={currentFolder ? '该文件夹内暂无文件' : '暂无海报素材'}
                description={
                  currentFolder
                    ? '可直接拖拽文件到此窗口，或点击右上角「上传素材」。'
                    : '上传活动海报或成交喜报，支持拖拽归类到文件夹。'
                }
                className="rounded-2xl border border-dashed border-slate-200 bg-subtle/50"
              />
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {filteredMaterials.map((item) => (
                  <div
                    key={item.id}
                    draggable={canUseFolderDragMove && item.file_type !== 'folder'}
                    onDragStart={(event) => handleMaterialDragStart(event, item)}
                    onDragEnd={handleMaterialDragEnd}
                    onClick={() => void handlePreview(item)}
                    className={cn(
                      'group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-card transition-all hover:border-cobalt-300 hover:shadow-float',
                      draggingMaterialId === item.id && 'opacity-50 ring-2 ring-cobalt-400',
                      movingMaterialId === item.id && 'pointer-events-none opacity-60',
                    )}
                  >
                    <div className="relative flex aspect-[3/4] items-center justify-center overflow-hidden bg-slate-100">
                      <ImageThumbnail material={item} />
                      <div className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-950/45 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void handlePreview(item)
                          }}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-800 shadow-float transition-transform hover:scale-105 hover:text-cobalt-600"
                          title="预览大图"
                        >
                          <Eye size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation()
                            try {
                              await copyImageToClipboard(item.id)
                              showToast('已复制到剪贴板', 'success')
                            } catch {
                              showToast('复制失败', 'error')
                            }
                          }}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-800 shadow-float transition-transform hover:scale-105 hover:text-cobalt-600"
                          title="复制图片"
                        >
                          <Copy size={16} />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col gap-1.5 border-t border-slate-100 p-3">
                      {editingId === item.id ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            autoFocus
                            value={editValue}
                            onChange={(e) => setEditValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void saveRename(item)
                              if (e.key === 'Escape') setEditingId(null)
                            }}
                            className="sf-input h-7 px-2 text-[12px]"
                          />
                          <button
                            type="button"
                            onClick={() => void saveRename(item)}
                            className="sf-icon-btn h-7 w-7 text-emerald-600 hover:bg-emerald-50"
                          >
                            <Check size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="sf-icon-btn h-7 w-7 text-rose-600 hover:bg-rose-50"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ) : (
                        <div className="group/title flex items-center justify-between gap-1">
                          <p
                            className="truncate text-[13px] font-semibold text-slate-900 group-hover:text-cobalt-700"
                            title={getMaterialDisplayName(item)}
                          >
                            {getMaterialDisplayName(item)}
                          </p>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setEditingId(item.id)
                              setEditValue(getMaterialDisplayName(item))
                            }}
                            className="sf-icon-btn h-6 w-6 opacity-0 group-hover/title:opacity-100"
                            title="修改名称"
                          >
                            <Pencil size={11} />
                          </button>
                        </div>
                      )}

                      <div onClick={(e) => e.stopPropagation()}>
                        <RemarkEditor
                          value={item.remark || ''}
                          onSave={(next) => updateRemarkForMaterial(item.id, next)}
                        />
                      </div>

                      <div>
                        {item.bound_student_name ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-cobalt-50 px-2 py-0.5 text-[11px] font-medium text-cobalt-700 ring-1 ring-inset ring-cobalt-200/80">
                            <Link2 size={10} aria-hidden />
                            {item.bound_student_name}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                            <Unlink2 size={10} aria-hidden />
                            未关联客户
                          </span>
                        )}
                      </div>

                      <div className="mt-auto flex items-center justify-between border-t border-slate-100 pt-2">
                        <span className="tnum text-[11px] text-slate-400">
                          {formatFileSize(item.file_size)}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleDownload(item)
                            }}
                            className="sf-icon-btn h-7 w-7 hover:bg-cobalt-50 hover:text-cobalt-700"
                            title="下载文件"
                          >
                            <Download size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setDeletingItem(item)
                            }}
                            className="sf-icon-btn h-7 w-7 hover:bg-rose-50 hover:text-rose-600"
                            title="删除素材"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-7xl space-y-5 pb-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={navigateToRoot}
                  onDragOver={handleRootDragOver}
                  onDragLeave={handleRootDragLeave}
                  onDrop={(event) => void handleRootDrop(event)}
                  className={cn(
                    'rounded-lg px-2 py-1 text-[13.5px] transition-colors',
                    dropOnRoot && 'bg-cobalt-50 ring-2 ring-cobalt-400',
                    currentFolder
                      ? 'font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                      : 'font-semibold text-slate-900',
                  )}
                >
                  聊天素材
                </button>
                {folderPath.map((f, idx) => (
                  <span key={f.id} className="inline-flex items-center gap-1">
                    <ChevronRight size={14} className="text-slate-400" />
                    {idx < folderPath.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => navigateToBreadcrumb(idx)}
                        className="rounded-md px-2 py-1 text-[13px] text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        {f.name}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-cobalt-50 px-2.5 py-1 text-[13px] font-medium text-cobalt-700">
                        <Folder size={13} />
                        {f.name}
                      </span>
                    )}
                  </span>
                ))}
              </div>
              {!searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setNewFolderName('')
                    setShowNewFolderModal(true)
                  }}
                  className="sf-btn-secondary h-8 px-3 text-[12.5px]"
                >
                  <FolderPlus size={14} aria-hidden />
                  <span>新建文件夹</span>
                </button>
              )}
            </div>

            {renderFolderCards('brand', true)}
            <ChatMaterialView
              materials={filteredMaterials.filter(
                (m) => m.file_type?.startsWith('image/') && (m.category === 'brand' || m.category === 'masked'),
              )}
              onPreview={(m) => void handlePreview(m)}
              onMasked={(newMasked) => {
                setMaterials((prev) => [...prev, newMasked])
                void fetchMaterials()
              }}
              showToast={showToast}
              editingId={editingId}
              editValue={editValue}
              setEditingId={setEditingId}
              setEditValue={setEditValue}
              saveRename={(m) => void saveRename(m)}
              onUpdateRemark={updateRemarkForMaterial}
              onChooseImages={() => fileInputRef.current?.click()}
              uploading={uploading}
              searching={Boolean(searchQuery || selectedTag)}
              canMove={canUseFolderDragMove}
              draggingId={draggingMaterialId}
              onDragStart={handleMaterialDragStart}
              onDragEnd={handleMaterialDragEnd}
              onDelete={setDeletingItem}
              onAnalyze={onAnalyze}
            />
          </div>
        )}
      </div>

      {/* Preview Lightbox Modal (Split Media Stage + Inspector Panel) */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-6 animate-fade-in"
          onClick={closePreview}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="flex h-full max-h-[90dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal lg:flex-row"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Left: Media Canvas Stage */}
            <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden bg-slate-950 p-4">
              {previewItem.category === 'report' &&
                previewItem.file_type.startsWith('image/') &&
                previewNavigation.previous && (
                  <button
                    type="button"
                    onClick={() => void handlePreview(previewNavigation.previous!)}
                    title="上一张"
                    aria-label="上一张海报"
                    className="absolute left-3 top-1/2 z-10 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-float transition-transform hover:scale-105 hover:bg-white"
                  >
                    <ChevronLeft size={22} />
                  </button>
                )}
              {previewItem.category === 'report' &&
                previewItem.file_type.startsWith('image/') &&
                previewNavigation.next && (
                  <button
                    type="button"
                    onClick={() => void handlePreview(previewNavigation.next!)}
                    title="下一张"
                    aria-label="下一张海报"
                    className="absolute right-3 top-1/2 z-10 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-float transition-transform hover:scale-105 hover:bg-white"
                  >
                    <ChevronRight size={22} />
                  </button>
                )}

              <div className="flex h-full w-full items-center justify-center overflow-auto">
                {previewLoading ? (
                  <div className="flex flex-col items-center gap-3 text-slate-300">
                    <Loader2 size={32} className="animate-spin text-cobalt-400" />
                    <span className="text-[13px]">加载高清预览中...</span>
                  </div>
                ) : previewItem.file_type.startsWith('image/') ? (
                  previewUrl ? (
                    <img
                      src={previewUrl}
                      alt={getMaterialDisplayName(previewItem)}
                      onError={() => setPreviewUrl(null)}
                      className="max-h-full max-w-full rounded-lg object-contain"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-slate-400">
                      <ImageIcon size={48} />
                      <p className="text-[13px]">{previewItem.oss_key ? '暂时无法读取图片' : '这条素材未关联原图'}</p>
                    </div>
                  )
                ) : previewItem.file_type.includes('pdf') ? (
                  previewUrl ? (
                    <iframe
                      src={previewUrl}
                      title={getMaterialDisplayName(previewItem)}
                      className="h-full w-full rounded-lg bg-white"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-slate-400">
                      <FileText size={48} />
                      <p className="text-[14px] text-slate-200">PDF 文档在线预览不可用</p>
                      <p className="text-[12px]">请点击右侧下载按钮保存到本地查看</p>
                    </div>
                  )
                ) : (
                  <div className="flex flex-col items-center gap-2 text-slate-400">
                    <FileType2 size={48} />
                    <p className="text-[14px] text-slate-200">暂不支持在线预览该文档格式</p>
                    <p className="text-[12px]">请下载到本地使用办公软件打开</p>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Metadata & Tagging Inspector */}
            <div className="flex w-full shrink-0 flex-col border-t border-slate-200 bg-white lg:w-[360px] lg:border-l lg:border-t-0">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  {getFileIcon(previewItem.file_type)}
                  <div className="min-w-0">
                    <h3 className="truncate text-[14.5px] font-semibold text-slate-900">
                      {getMaterialDisplayName(previewItem)}
                    </h3>
                    <p className="tnum mt-0.5 text-[12px] text-slate-500">
                      {formatFileSize(previewItem.file_size)} · {getMaterialUploadTime(previewItem)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closePreview}
                  className="sf-icon-btn"
                  aria-label="关闭预览"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
                {/* Actions */}
                <div className="flex items-center gap-2">
                  {previewItem.oss_key ? (
                    <button type="button" onClick={() => void handleDownload(previewItem)} className="sf-btn-primary flex-1">
                      <Download size={14} aria-hidden />保存到本地
                    </button>
                  ) : (
                    <label className="sf-btn-primary flex-1 cursor-pointer focus-within:ring-2 focus-within:ring-cobalt-500">
                      <Upload size={14} aria-hidden />{attachingOriginal ? '正在上传' : '补传原件'}
                      <input
                        className="sr-only"
                        type="file"
                        aria-label="补传原件"
                        disabled={attachingOriginal}
                        accept={previewItem.file_type.startsWith('image/') ? 'image/png,image/jpeg,image/webp' : 'application/pdf'}
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0]
                          event.currentTarget.value = ''
                          if (file) void handleAttachOriginal(previewItem, file)
                        }}
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => setDeletingItem(previewItem)}
                    className="sf-btn-secondary text-rose-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 size={14} aria-hidden />
                    删除
                  </button>
                </div>

                {/* Customer Binding (report category) */}
                {previewItem.category === 'report' && (
                  <div className="space-y-2.5 rounded-xl border border-slate-200/85 bg-slate-50/70 p-3.5">
                    <div>
                      <p className="text-[13px] font-semibold text-slate-900">客户成交凭证关联</p>
                      <p className="mt-0.5 text-[11.5px] text-slate-500">
                        单张海报仅可绑定一位客户，改绑前需先解除关联。
                      </p>
                    </div>
                    {previewItem.bound_student_name ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-cobalt-200 bg-cobalt-50/70 px-3 py-2">
                        <span className="truncate text-[13px] font-medium text-cobalt-800">
                          {previewItem.bound_student_name}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleUnbindStudent()}
                          disabled={bindingStudent}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                        >
                          <Unlink2 size={13} />
                          解绑
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <select
                          value={selectedStudentId}
                          onChange={(e) => setSelectedStudentId(e.target.value)}
                          disabled={studentOptionsLoading || bindingStudent}
                          className="sf-select h-8 flex-1 text-[12.5px]"
                        >
                          <option value="">
                            {studentOptionsLoading ? '加载客户中...' : '选择要绑定的客户'}
                          </option>
                          {studentOptions.map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => void handleBindStudent()}
                          disabled={!selectedStudentId || bindingStudent || studentOptionsLoading}
                          className="sf-btn-primary h-8 px-3 text-[12.5px]"
                        >
                          <Link2 size={13} />
                          绑定
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Remark */}
                <div className="space-y-1.5">
                  <p className="text-[12px] font-semibold text-slate-500">素材备注</p>
                  <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2">
                    <RemarkEditor
                      value={previewItem.remark || ''}
                      onSave={(next) => updateRemarkForMaterial(previewItem.id, next)}
                    />
                  </div>
                </div>

                {/* Tags */}
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-500">
                    <Tag size={12} aria-hidden />
                    知识库检索标签
                  </p>
                  <TagEditor
                    tags={previewItem.tags || []}
                    allSuggestions={allTags}
                    onChange={async (newTags) => {
                      try {
                        await updateMaterial(previewItem.id, { tags: newTags })
                        setPreviewItem((prev) => (prev ? { ...prev, tags: newTags } : prev))
                        setMaterials((prev) =>
                          prev.map((m) => (m.id === previewItem.id ? { ...m, tags: newTags } : m)),
                        )
                        void fetchTags(activeTab)
                      } catch {
                        showToast('标签更新失败', 'error')
                      }
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* New Folder Modal */}
      {showNewFolderModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
          onClick={() => setShowNewFolderModal(false)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-cobalt-50 text-cobalt-600 ring-1 ring-inset ring-cobalt-200/80">
                  <FolderPlus size={19} />
                </span>
                <div>
                  <h3 className="text-[15.5px] font-semibold text-slate-900">新建文件夹</h3>
                  <p className="text-[12px] text-slate-500">在当前目录创建子分类文件夹</p>
                </div>
              </div>
              <input
                type="text"
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateFolderSubmit()
                  if (e.key === 'Escape') setShowNewFolderModal(false)
                }}
                placeholder="请输入文件夹名称..."
                className="sf-input mt-4"
              />
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setShowNewFolderModal(false)}
                className="sf-btn-secondary"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!newFolderName.trim() || creatingFolder}
                onClick={() => void handleCreateFolderSubmit()}
                className="sf-btn-primary"
              >
                {creatingFolder ? '创建中...' : '确认创建'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RAG Knowledge Base Export Modal */}
      {showRagExport && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] animate-fade-in"
          onClick={() => {
            setShowRagExport(false)
            setRagPreview(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rag-export-title"
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-modal animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-inset ring-emerald-200/80">
                  <Download size={19} />
                </span>
                <div>
                  <h3 id="rag-export-title" className="text-[15.5px] font-semibold text-slate-900">
                    导出 RAG 知识库 CSV
                  </h3>
                  <p className="text-[12px] text-slate-500">
                    将{activeTab === 'brand' ? '聊天' : '海报'}素材按标签打包并同步至 TOS
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowRagExport(false)
                  setRagPreview(null)
                }}
                className="sf-icon-btn"
              >
                <X size={18} />
              </button>
            </div>

            <div className="max-h-[55vh] overflow-y-auto px-6 py-5">
              {ragLoading ? (
                <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-slate-500">
                  <Loader2 size={24} className="animate-spin text-cobalt-600" />
                  <p className="text-[13px]">正在统计素材标签分布...</p>
                </div>
              ) : ragPreview ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-center">
                      <div className="tnum text-[22px] font-semibold text-slate-900">
                        {ragPreview.total_materials}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-slate-500">总素材数</div>
                    </div>
                    <div className="rounded-xl border border-slate-200/80 bg-emerald-50/60 p-3 text-center">
                      <div className="tnum text-[22px] font-semibold text-emerald-700">
                        {ragPreview.total_tags}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-slate-500">覆盖标签</div>
                    </div>
                    <div className="rounded-xl border border-slate-200/80 bg-cobalt-50/60 p-3 text-center">
                      <div className="tnum text-[22px] font-semibold text-cobalt-700">
                        {ragPreview.total_rows}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-slate-500">生成条目</div>
                    </div>
                  </div>

                  {ragPreview.untagged_materials > 0 && (
                    <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-800">
                      <AlertTriangle size={14} className="shrink-0 text-amber-600" />
                      <span>{ragPreview.untagged_materials} 个素材未打标签，不会包含在本次导出中。</span>
                    </div>
                  )}

                  {ragPreview.unmasked_materials != null && ragPreview.unmasked_materials > 0 && (
                    <div className="flex items-center gap-2 rounded-xl border border-cobalt-200 bg-cobalt-50 px-3.5 py-2.5 text-[12px] text-cobalt-800">
                      <AlertTriangle size={14} className="shrink-0 text-cobalt-600" />
                      <span>
                        已打码 {ragPreview.masked_materials || 0} 个，未打码 {ragPreview.unmasked_materials}{' '}
                        个（未打码将使用原图导出）。
                      </span>
                    </div>
                  )}

                  <div>
                    <h4 className="mb-2 text-[12px] font-semibold text-slate-500">标签条目预览</h4>
                    <div className="max-h-[190px] space-y-1.5 overflow-y-auto">
                      {ragPreview.tag_stats.map((ts) => (
                        <div
                          key={ts.tag}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2"
                        >
                          <div className="flex items-center gap-2">
                            <span className="rounded-full bg-cobalt-50 px-2 py-0.5 text-[11.5px] font-medium text-cobalt-700">
                              #{ts.tag}
                            </span>
                            <span className="tnum text-[11.5px] text-slate-500">
                              {ts.material_count} 张
                            </span>
                          </div>
                          <span
                            className="max-w-[200px] truncate text-[12px] text-slate-500"
                            title={ts.sample_questions.join(' / ')}
                          >
                            {ts.sample_questions[0]}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
              <span className="text-[11.5px] text-slate-500">导出 CSV 并自动上传至 TOS</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRagExport(false)
                    setRagPreview(null)
                  }}
                  className="sf-btn-secondary"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={ragLoading || ragExporting || !ragPreview || ragPreview.total_rows === 0}
                  onClick={async () => {
                    setRagExporting(true)
                    try {
                      const ragCat = activeTab === 'brand' ? 'brand' : 'report'
                      const { blob, tosKey } = await exportMaterialsRag(ragCat, 5)
                      const url = URL.createObjectURL(blob)
                      const a = document.createElement('a')
                      a.href = url
                      a.download = `rag_materials_${ragCat}.csv`
                      document.body.appendChild(a)
                      a.click()
                      document.body.removeChild(a)
                      URL.revokeObjectURL(url)
                      if (tosKey) {
                        showToast(
                          `已导出 ${ragPreview?.total_rows} 条并上传到 TOS: ${tosKey}`,
                          'success',
                        )
                      } else {
                        showToast(`成功导出 ${ragPreview?.total_rows} 条知识库条目`, 'success')
                      }
                      setShowRagExport(false)
                      setRagPreview(null)
                    } catch (err: any) {
                      showToast(err?.response?.data?.detail || '导出失败', 'error')
                    } finally {
                      setRagExporting(false)
                    }
                  }}
                  className="sf-btn-primary"
                >
                  {ragExporting ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      导出中...
                    </>
                  ) : (
                    <>
                      <Download size={14} />
                      下载 CSV
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Material Confirm */}
      <ConfirmDialog
        isOpen={!!deletingItem}
        title="确认删除素材"
        confirmText="确认删除"
        variant="danger"
        message={`将永久删除素材「${deletingItem ? getMaterialDisplayName(deletingItem) : ''}」，此操作不可恢复。`}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeletingItem(null)}
      />

      {/* Delete Folder Confirm */}
      <ConfirmDialog
        isOpen={!!deletingFolder}
        title="确认删除文件夹"
        confirmText="确认删除"
        variant="danger"
        message={`将永久删除文件夹「${deletingFolder?.name || ''}」${deletingFolder && deletingFolder.file_count > 0 ? `及其中的 ${deletingFolder.file_count} 个文件` : ''}，此操作不可恢复。`}
        onConfirm={() => void confirmDeleteFolder()}
        onCancel={() => setDeletingFolder(null)}
      />
    </div>
  )
}
