import { useEffect, useState } from 'react'
import { LockKeyhole, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import api from '../api'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../contexts/ToastContext'
import { getErrorMessage } from '../utils/errorMessage'
import ConfirmDialog from './ConfirmDialog'
import { EmptyPanel, PageHeader } from './WorkspaceUI'

type Account = {
  id: number
  username: string
  nickname: string | null
  role: string
  is_active: boolean
  is_super_admin: boolean
  created_at: string
}

function roleLabel(account: Account) {
  if (account.is_super_admin) return '超级管理员'
  return account.role === 'admin' ? '管理员' : '普通账号'
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function formatCreatedAt(value: string) {
  const utc = /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + 'Z'
  const date = new Date(utc)
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date)
}

export default function AccountManagement() {
  const { user } = useAuth()
  const { showToast } = useToast()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [query, setQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState<'all' | 'super' | 'admin' | 'user'>('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<Account | null>(null)
  const [saving, setSaving] = useState<number | null>(null)

  const canManage = user?.can_manage_accounts === true
  useEffect(() => {
    if (!canManage) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    api.get<Account[]>('/accounts', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setAccounts(data) })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(getErrorMessage(failure, '账号列表加载失败'))
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [canManage, revision])

  async function confirmChange(account: Account) {
    if (saving !== null) return
    const role = account.role === 'admin' ? 'user' : 'admin'
    setSelected(null)
    setSaving(account.id)
    try {
      const { data } = await api.patch<Account>('/accounts/' + account.id + '/role', { role })
      setAccounts((previous) => previous.map((item) => item.id === data.id ? data : item))
      showToast(role === 'admin' ? '已授予管理员权限' : '已撤销管理员权限', 'success')
    } catch (failure) {
      showToast(getErrorMessage(failure, '权限修改失败，请重试'), 'error')
    } finally {
      setSaving(null)
    }
  }

  if (!canManage) {
    return <EmptyPanel icon={LockKeyhole} title="仅超级管理员可管理账号"
      description="请使用 only 账号登录。" className="min-h-64" />
  }
  const term = query.trim().toLowerCase()
  const visible = accounts.filter((account) => {
    const role = account.is_super_admin ? 'super' : account.role
    const matchesQuery = account.username.toLowerCase().includes(term) || account.nickname?.toLowerCase().includes(term)
    return matchesQuery && (roleFilter === 'all' || role === roleFilter)
  })

  return <section className="h-full min-w-0 overflow-auto bg-white">
    <PageHeader icon={ShieldCheck} title="账号管理" />
    <div className="px-3 pb-5 pt-4 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-[1_1_100%] sm:max-w-xs sm:basis-60">
          <span className="sr-only">查找账号</span>
          <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input type="search" className="sf-input min-h-11 w-full !pl-9" placeholder="搜索用户名或昵称"
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label>
          <span className="sr-only">筛选角色</span>
          <select className="sf-select min-h-11" value={roleFilter}
            onChange={(event) => setRoleFilter(event.target.value as typeof roleFilter)}>
            <option value="all">全部角色</option>
            <option value="super">超级管理员</option>
            <option value="admin">管理员</option>
            <option value="user">普通账号</option>
          </select>
        </label>
        <button type="button" className="sf-btn-secondary min-h-11" disabled={loading || saving !== null}
          onClick={() => setRevision((value) => value + 1)}><RefreshCw size={15} aria-hidden />刷新</button>
      </div>
      {error && <p role="alert" className="mb-3 text-sm text-rose-700">{error}</p>}
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <table aria-label="工作台账号" aria-busy={loading} className="w-full table-fixed text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th scope="col" className="p-2 sm:w-[23%] sm:px-4 sm:py-3">用户名</th>
              <th scope="col" className="hidden w-[17%] px-4 py-3 md:table-cell">昵称</th>
              <th scope="col" className="w-[6rem] p-2 sm:w-[18%] sm:px-4 sm:py-3">角色</th>
              <th scope="col" className="hidden w-[13%] px-4 py-3 sm:table-cell">状态</th>
              <th scope="col" className="hidden w-[19%] px-4 py-3 lg:table-cell">注册时间</th>
              <th scope="col" className="w-[5.75rem] p-2 text-right sm:w-[9rem] sm:px-4 sm:py-3">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map((account) => (
              <tr key={account.id} className="hover:bg-slate-50/80">
                <th scope="row" className="break-all p-2 font-medium text-slate-900 sm:px-4">
                  <span>{account.username}</span>
                  {account.nickname && account.nickname !== account.username &&
                    <span className="mt-0.5 block text-xs font-normal text-slate-600 md:hidden">{account.nickname}</span>}
                  {!account.is_active && <span className="block text-xs font-normal text-slate-600 sm:hidden">已停用</span>}
                </th>
                <td className="hidden break-all px-4 text-slate-700 md:table-cell">{account.nickname || '—'}</td>
                <td className={'p-2 text-xs sm:px-4 sm:text-sm ' + (
                  account.is_super_admin ? 'font-semibold text-cobalt-700' : 'text-slate-700'
                )}>{roleLabel(account)}</td>
                <td className="hidden px-4 sm:table-cell">
                  <span className="inline-flex items-center gap-2 whitespace-nowrap text-slate-700">
                    <span aria-hidden className={'h-1.5 w-1.5 rounded-full ' + (account.is_active ? 'bg-emerald-600' : 'bg-slate-400')} />
                    {account.is_active ? '正常' : '已停用'}
                  </span>
                </td>
                <td className="tnum hidden whitespace-nowrap px-4 text-slate-600 lg:table-cell">{formatCreatedAt(account.created_at)}</td>
                <td className="px-2 text-right sm:px-4">
                  {account.is_super_admin
                    ? <span className="inline-flex min-h-11 items-center whitespace-nowrap text-xs text-slate-600">当前账号</span>
                    : <button type="button" className="inline-flex min-h-11 items-center justify-end whitespace-nowrap rounded px-1 text-xs font-medium text-cobalt-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-cobalt-600 disabled:text-slate-500 sm:text-sm"
                      disabled={saving !== null || loading} aria-label={'修改权限 @' + account.username}
                      onClick={() => setSelected(account)}>
                      {saving === account.id ? '保存中…' : '修改权限'}
                    </button>}
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr><td colSpan={6} className="p-5 text-center text-sm text-slate-600">
                {loading ? '正在加载账号…' : error ? '账号列表暂不可用' : '没有匹配的账号'}
              </td></tr>
            )}
          </tbody>
        </table>
        <p className="tnum border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 sm:px-4" role="status">
          {loading ? '正在加载…' : '共 ' + accounts.length + ' 个账号 · 当前显示 ' + visible.length + ' 个'}
        </p>
      </div>
    </div>
    <ConfirmDialog isOpen={selected !== null}
      title={selected?.role === 'admin' ? '撤销管理员权限' : '授予管理员权限'}
      message={selected?.role === 'admin'
        ? '撤销后，@' + selected.username + ' 仍可登录并使用普通账号功能。'
        : '授予后，@' + (selected?.username || '') + ' 可使用工作台管理员功能。'}
      confirmText={selected?.role === 'admin' ? '确认撤销' : '确认授予'}
      variant={selected?.role === 'admin' ? 'danger' : 'default'}
      onCancel={() => setSelected(null)} onConfirm={() => { if (selected) void confirmChange(selected) }} />
  </section>
}
