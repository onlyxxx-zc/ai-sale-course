import { useRef, useState, type FormEvent } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MessageSquareText,
  Search,
  Sparkles,
} from 'lucide-react'
import axios from 'axios'
import api from '../api'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../contexts/ToastContext'
import { Brand } from './WorkspaceUI'
import { cn } from '../utils'

const capabilities = [
  {
    icon: MessageSquareText,
    title: '全量会话归档',
    text: '按客户与销售场景沉淀沟通全貌，一键跳转原话上下文。',
  },
  {
    icon: Search,
    title: '毫秒级话术检索',
    text: '输入异议或关键词，快速调取高转化报价与售后范例。',
  },
  {
    icon: Sparkles,
    title: 'AI 问答与实战考核',
    text: '基于团队真实知识库流式解答，自动出题并双轨评分。',
  },
]

export default function LoginPage() {
  const [isLogin, setIsLogin] = useState(true)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [nickname, setNickname] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const usernameRef = useRef<HTMLInputElement>(null)
  const { login: saveLoginState } = useAuth()
  const { showToast } = useToast()

  const changeMode = (login: boolean) => {
    setIsLogin(login)
    setErrorMsg('')
    setShowPassword(false)
    setPassword('')
    usernameRef.current?.focus()
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (loading) return
    setErrorMsg('')
    setLoading(true)

    try {
      if (isLogin) {
        const { data } = await api.post('/auth/login', { username, password })
        saveLoginState(data.access_token, data.refresh_token, data.user)
        showToast('已登录', 'success')
      } else {
        await api.post('/auth/register', { username, password, nickname: nickname || undefined })
        changeMode(true)
        showToast('账号已创建，请登录', 'success')
      }
    } catch (error) {
      const detail = axios.isAxiosError(error) ? error.response?.data?.detail : undefined
      const message = typeof detail === 'string' ? detail : detail?.message
      setErrorMsg(
        typeof message === 'string'
          ? message
          : isLogin
            ? '登录失败。请检查用户名和密码，或稍后重试。'
            : '注册失败。请检查填写的信息，或稍后重试。',
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="grid min-h-[100dvh] w-full grid-cols-1 bg-white lg:grid-cols-[1.08fr_0.92fr]">
      {/* Left Architectural Product Showcase */}
      <section
        aria-hidden
        className="relative hidden flex-col justify-between overflow-hidden bg-[#0b1120] px-10 py-10 text-white lg:flex xl:px-14 xl:py-12"
      >
        {/* Subtle Cobalt Radial & Architectural Grid */}
        <div
          className="pointer-events-none absolute inset-0 sf-auth-grid opacity-80"
          style={{
            maskImage: 'radial-gradient(ellipse 85% 75% at 30% 25%, #000 35%, transparent 100%)',
          }}
        />
        <div
          className="pointer-events-none absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full opacity-25 blur-3xl"
          style={{ background: 'radial-gradient(circle, #2563eb 0%, transparent 70%)' }}
        />

        <div className="relative z-10">
          <Brand subtitle dark />
        </div>

        <div className="relative z-10 my-auto max-w-lg py-8">
          <h2 className="text-[32px] font-semibold leading-[1.2] tracking-[-0.025em] text-white xl:text-[36px]">
            把每一次客户对话，
            <br />
            沉淀为团队的销售资产。
          </h2>
          <p className="mt-4 text-[14.5px] leading-relaxed text-slate-400">
            会话归档、话术检索、知识提炼、素材管理与 AI 实战考核，在同一套协同工作台里闭环完成。
          </p>

          {/* Compact Authentic Product Preview Card */}
          <div className="mt-8 rounded-2xl border border-white/10 bg-slate-900/75 p-5 shadow-2xl backdrop-blur-md">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-cobalt-500/20 text-xs font-semibold text-cobalt-300 ring-1 ring-inset ring-cobalt-400/30">
                  林
                </span>
                <div>
                  <p className="text-[13px] font-medium text-white">客户异议处理 · 价格对比</p>
                  <p className="text-[11px] text-slate-400">知识库实时匹配 · 历史高转化话术</p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-inset ring-emerald-400/25">
                <CheckCircle2 size={11} />
                已人工验证
              </span>
            </div>

            <div className="mt-3.5 space-y-2.5 text-[12.5px]">
              <div className="rounded-xl bg-white/[0.05] px-3.5 py-2.5 text-slate-300">
                <span className="mr-2 text-[11px] font-medium text-slate-400">客户</span>
                这款比别家贵了一点，活动期还有额外优惠吗？
              </div>
              <div className="rounded-xl border border-cobalt-400/25 bg-cobalt-500/15 px-3.5 py-2.5 text-cobalt-50">
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-cobalt-300">
                  <Sparkles size={11} />
                  推荐话术回复
                </div>
                理解您的顾虑，咱们用的是 260g 精梳棉并支持 7 天无理由退换；今天下单可叠满减券并优先顺丰发出。
              </div>
            </div>
          </div>

          <ul className="mt-8 grid gap-4">
            {capabilities.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex items-start gap-3">
                <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-cobalt-400">
                  <Icon size={15} strokeWidth={1.8} />
                </span>
                <div>
                  <p className="text-[13.5px] font-medium text-slate-100">{title}</p>
                  <p className="mt-0.5 text-[12.5px] text-slate-400">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="relative z-10 text-[12px] text-slate-500">
          内部协同系统 · 仅限授权团队成员访问
        </p>
      </section>

      {/* Right Authentication Form Stage */}
      <section
        aria-labelledby="auth-heading"
        className="flex flex-col justify-between bg-white px-6 py-8 sm:px-12 lg:px-14"
      >
        <div className="lg:hidden">
          <Brand subtitle />
        </div>

        <div className="mx-auto my-auto w-full max-w-[380px] py-8">
          {/* Segmented Mode Switcher */}
          <div className="mb-7 inline-grid w-full grid-cols-2 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => changeMode(true)}
              className={cn(
                'h-9 rounded-lg text-[13.5px] font-medium transition-all',
                isLogin
                  ? 'bg-white text-slate-900 shadow-card'
                  : 'text-slate-500 hover:text-slate-800',
              )}
            >
              账号登录
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => changeMode(false)}
              className={cn(
                'h-9 rounded-lg text-[13.5px] font-medium transition-all',
                !isLogin
                  ? 'bg-white text-slate-900 shadow-card'
                  : 'text-slate-500 hover:text-slate-800',
              )}
            >
              创建账号
            </button>
          </div>

          <h1 id="auth-heading" className="text-[24px] font-semibold tracking-[-0.02em] text-slate-900">
            {isLogin ? '欢迎回到工作台' : '注册团队成员账号'}
          </h1>
          <p className="mt-1.5 text-[13.5px] text-slate-500">
            {isLogin ? '输入团队用户名与密码以进入系统。' : '用户名至少 3 个字符，密码至少 6 个字符。'}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" aria-busy={loading}>
            <div className="space-y-1.5">
              <label htmlFor="username" className="block text-[13px] font-medium text-slate-700">
                用户名
              </label>
              <input
                ref={usernameRef}
                id="username"
                name="username"
                required
                autoComplete="username"
                autoCapitalize="none"
                minLength={isLogin ? undefined : 3}
                maxLength={isLogin ? undefined : 50}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="输入用户名"
                aria-describedby={errorMsg ? 'auth-error' : undefined}
                className="sf-input h-10"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="password" className="block text-[13px] font-medium text-slate-700">
                密码
              </label>
              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={isLogin ? 'current-password' : 'new-password'}
                  value={password}
                  minLength={isLogin ? undefined : 6}
                  maxLength={isLogin ? undefined : 100}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={isLogin ? '输入密码' : '至少 6 个字符'}
                  aria-describedby={errorMsg ? 'auth-error' : undefined}
                  className="sf-input h-10 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((open) => !open)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                >
                  {showPassword ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
                </button>
              </div>
            </div>

            {!isLogin && (
              <div className="space-y-1.5">
                <label htmlFor="nickname" className="flex items-center justify-between text-[13px] font-medium text-slate-700">
                  <span>昵称</span>
                  <span className="text-[11.5px] font-normal text-slate-400">选填</span>
                </label>
                <input
                  id="nickname"
                  name="nickname"
                  autoComplete="nickname"
                  maxLength={50}
                  value={nickname}
                  onChange={(event) => setNickname(event.target.value)}
                  placeholder="在团队工作台展示的名称"
                  className="sf-input h-10"
                />
              </div>
            )}

            {errorMsg && (
              <div
                id="auth-error"
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-700"
              >
                <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="sf-btn-primary mt-2 h-10 w-full text-[14px]"
            >
              {loading && <Loader2 size={15} className="animate-spin" aria-hidden />}
              <span>{loading ? (isLogin ? '正在登录...' : '正在创建...') : isLogin ? '进入工作台' : '创建并前往登录'}</span>
            </button>
          </form>

          <p className="mt-6 text-center text-[13px] text-slate-500">
            {isLogin ? '还没有团队账号？' : '已有账号？'}
            <button
              type="button"
              disabled={loading}
              onClick={() => changeMode(!isLogin)}
              className="ml-1 font-medium text-cobalt-600 transition-colors hover:text-cobalt-700 hover:underline"
            >
              {isLogin ? '立即创建' : '返回登录'}
            </button>
          </p>
        </div>

        <p className="text-center text-[12px] text-slate-400 lg:text-left">
          销售助手 · 数据仅限内部工作台使用
        </p>
      </section>
    </main>
  )
}
