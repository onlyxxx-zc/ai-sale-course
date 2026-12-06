import { lazy, Suspense, useEffect, useReducer, useState } from 'react'
import { Loader2, MessagesSquare, Search, Sparkles } from 'lucide-react'
import { BrowserRouter, Link, useLocation, useNavigate } from 'react-router-dom'
import type { Session } from './types'
import Sidebar from './components/Sidebar'
import ConfirmDialog from './components/ConfirmDialog'
import PrimarySidebar from './components/PrimarySidebar'
import CommandPalette from './components/CommandPalette'
import LoginPage from './components/LoginPage'
import ToastContainer from './components/Toast'
import { EmptyPanel } from './components/WorkspaceUI'
import { ToastProvider, useToast } from './contexts/ToastContext'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { deleteWeFlowSession, getChatCorpus, getSession, type ChatCorpus } from './api'
import { getErrorMessage } from './utils/errorMessage'
import { reduceChatNavigationState } from './components/chatNavigation'
import { WIDE_QUERY, getAppMainLayoutClasses } from './appLayout'
import { buildChatPath, buildViewPath, getChatRouteState, getViewModeFromPath } from './appRoutes'
import { cn } from './utils'

const ChatView = lazy(() => import('./components/ChatView'))
const WeFlowImportModal = lazy(() => import('./components/WeFlowImportModal'))
const SearchView = lazy(() => import('./components/SearchView'))
const AIChat = lazy(() => import('./components/AIChat'))
const ExportView = lazy(() => import('./components/ExportView'))
const AdminView = lazy(() => import('./components/AdminView'))
const AccountManagement = lazy(() => import('./components/AccountManagement'))
const CustomDataView = lazy(() => import('./components/CustomDataView'))
const MaterialView = lazy(() => import('./components/MediaLibrary'))
const StudentManagement = lazy(() => import('./components/StudentManagement'))
const ExtractorView = lazy(() => import('./components/ExtractorView'))
const QuizView = lazy(() => import('./components/QuizView'))
const QuizSceneManagement = lazy(() => import('./components/QuizSceneManagement'))
const StaffTraining = lazy(() => import('./components/StaffTraining'))

function LoadingWorkspace({ text }: { text: string }) {
  return (
    <div
      className="flex h-full min-h-[240px] flex-1 items-center justify-center gap-2.5 text-[13.5px] font-medium text-slate-500"
      role="status"
    >
      <Loader2 size={17} className="animate-spin text-cobalt-600" aria-hidden />
      <span>{text}</span>
    </div>
  )
}

function AppContent() {
  const { isAuthenticated, isLoading } = useAuth()

  if (isLoading) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-canvas">
        <LoadingWorkspace text="正在检查登录状态..." />
      </div>
    )
  }

  return isAuthenticated ? <Workspace /> : <LoginPage />
}

function Workspace() {
  const [firstSession, setFirstSession] = useState<Session | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importRevision, setImportRevision] = useState(0)
  const [chatCorpus, setChatCorpus] = useState<ChatCorpus>('weflow')
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_QUERY).matches)

  useEffect(() => {
    const media = window.matchMedia(WIDE_QUERY)
    const update = () => setWide(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const location = useLocation()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const [{ selectedSession, targetMessageId }, dispatchChatNavigation] = useReducer(
    reduceChatNavigationState,
    { selectedSession: null, targetMessageId: null },
  )

  const viewMode = getViewModeFromPath(location.pathname)
  const { sessionId, messageId } = getChatRouteState(location.pathname, location.search)
  const currentCorpus = sessionId ? getChatCorpus(sessionId) : chatCorpus
  const activeSession = sessionId && selectedSession?.session_id === sessionId ? selectedSession : null

  useEffect(() => {
    if (!sessionId) return
    if (activeSession) {
      if (messageId != null && messageId !== targetMessageId) {
        dispatchChatNavigation({ type: 'jump-to-message', session: activeSession, messageId })
      }
      return
    }

    let cancelled = false
    getSession(sessionId)
      .then((session) => {
        if (cancelled) return
        if (messageId != null) {
          dispatchChatNavigation({ type: 'jump-to-message', session, messageId })
        } else {
          dispatchChatNavigation({ type: 'select-session', session })
        }
      })
      .catch(() => {
        if (cancelled) return
        showToast('无法打开这段会话，请从列表重新选择', 'error')
        navigate(buildChatPath(), { replace: true })
      })

    return () => {
      cancelled = true
    }
  }, [sessionId, messageId, activeSession, targetMessageId, navigate, showToast])

  const readingSession = activeSession || (!sessionId && wide ? firstSession : null)

  const jumpToMessage = (id: string, message?: number) => navigate(buildChatPath(id, message))
  const returnToChat = () => navigate(buildChatPath(selectedSession?.session_id))
  const leaveSession = () => {
    dispatchChatNavigation({ type: 'clear-session' })
    navigate(buildChatPath())
  }
  const removeSession = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      await deleteWeFlowSession(deleteTarget.session_id)
      if (sessionId === deleteTarget.session_id) leaveSession()
      if (firstSession?.session_id === deleteTarget.session_id) setFirstSession(null)
      setImportRevision((revision) => revision + 1)
      showToast('会话已删除', 'success')
    } catch (error) {
      showToast(getErrorMessage(error, '删除失败，请重试。'), 'error')
    } finally {
      setDeleting(false)
      setDeleteTarget(null)
    }
  }

  let page
  switch (viewMode) {
    case 'search':
      page = <SearchView onClose={returnToChat} onJumpToMessage={jumpToMessage} />
      break
    case 'ai':
      page = (
        <AIChat
          sessionId={selectedSession?.session_id}
          onClose={returnToChat}
          onJumpToMessage={jumpToMessage}
        />
      )
      break
    case 'export':
      page = <ExportView onClose={returnToChat} />
      break
    case 'admin':
      page = <AdminView onClose={returnToChat} />
      break
    case 'accounts':
      page = <AccountManagement />
      break
    case 'custom':
      page = <CustomDataView />
      break
    case 'extractor':
      page = <ExtractorView />
      break
    case 'materials':
      page = <MaterialView onClose={returnToChat} />
      break
    case 'quiz':
      page = location.pathname.replace(/\/+$/, '') === '/quiz/scenes' ? <QuizSceneManagement /> : <QuizView />
      break
    case 'training':
      page = <StaffTraining page="learning" />
      break
    case 'training-practice':
      page = <StaffTraining page="practice" />
      break
    case 'training-weaknesses':
      page = <StaffTraining page="weaknesses" />
      break
    case 'students':
      page = <StudentManagement onClose={returnToChat} />
      break
    default:
      page = readingSession ? (
        <ChatView
          key={`${readingSession.session_id}-${importRevision}`}
          session={readingSession}
          targetMessageId={activeSession ? targetMessageId : null}
          onBack={() => {
            setChatCorpus(currentCorpus)
            leaveSession()
          }}
          onImport={() => setImportOpen(true)}
          onDelete={readingSession.is_weflow ? () => setDeleteTarget(readingSession) : undefined}
          onTargetReached={() => {
            dispatchChatNavigation({ type: 'target-reached' })
            navigate(buildChatPath(readingSession.session_id), { replace: true })
          }}
        />
      ) : sessionId ? (
        <LoadingWorkspace text="正在打开会话..." />
      ) : (
        <ChatWelcome />
      )
  }

  // On mobile (≤900px) in chat mode: show list when no sessionId, show chat detail when sessionId is present
  const showSessionListOnMobile = viewMode === 'chat' && !sessionId
  const showChatDetailOnMobile = viewMode === 'chat' && Boolean(sessionId)

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink">
      <a
        href="#app-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-cobalt-600 focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:shadow-float"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('app-main')?.focus()
        }}
      >
        跳到主要内容
      </a>

      <PrimarySidebar
        currentView={viewMode}
        sessionId={selectedSession?.session_id}
        activeSessionName={selectedSession?.display_name || selectedSession?.session_id}
        onOpenCommandPalette={() => setCommandOpen(true)}
      />

      {/* Inset Application Canvas Shell */}
      <div className="flex min-h-0 flex-1 flex-col pb-16 min-[901px]:p-3 min-[901px]:pb-3">
        <main
          id="app-main"
          tabIndex={-1}
          className={cn(
            getAppMainLayoutClasses().main,
            'bg-white min-[901px]:rounded-2xl min-[901px]:border min-[901px]:border-slate-200/85 min-[901px]:shadow-shell focus:outline-none',
          )}
        >
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {viewMode === 'chat' && (
              <div
                className={cn(
                  'h-full shrink-0 border-r border-slate-200/80 bg-subtle min-[901px]:block min-[901px]:w-[310px] xl:w-[332px]',
                  showSessionListOnMobile ? 'block w-full' : 'hidden',
                )}
              >
                <Sidebar
                  key={importRevision}
                  onImport={() => setImportOpen(true)}
                  onDelete={setDeleteTarget}
                  corpus={currentCorpus}
                  onCorpusChange={(corpus) => {
                    setChatCorpus(corpus)
                    leaveSession()
                  }}
                  onFirstSession={setFirstSession}
                  selectedSession={readingSession}
                  onSelectSession={(session) => {
                    dispatchChatNavigation({ type: 'select-session', session })
                    navigate(buildChatPath(session.session_id))
                  }}
                />
              </div>
            )}

            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white',
                viewMode === 'chat' && !showChatDetailOnMobile && 'hidden min-[901px]:flex',
              )}
            >
              <Suspense fallback={<LoadingWorkspace text="正在打开页面..." />}>{page}</Suspense>
            </div>
          </div>
        </main>
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        currentView={viewMode}
        sessionId={selectedSession?.session_id}
      />
      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="删除微信会话？"
        message={`将从销售助手永久删除「${deleteTarget?.display_name || deleteTarget?.session_id || ''}」的消息，以及由此会话生成的清洗记录、审核语料和知识条目。微信中的原始聊天会保留。`}
        confirmText="删除会话"
        variant="danger"
        pending={deleting}
        onConfirm={() => void removeSession()}
        onCancel={() => setDeleteTarget(null)}
      />
      <Suspense fallback={null}>
          <WeFlowImportModal
            isOpen={viewMode === 'chat' && importOpen}
            onClose={() => setImportOpen(false)}
            onImported={() => {
              setChatCorpus('weflow')
              setImportRevision((revision) => revision + 1)
              leaveSession()
            }}
            onVoiceFinished={() => setImportRevision((revision) => revision + 1)}
          />
      </Suspense>
    </div>
  )
}

function ChatWelcome() {
  return (
    <div className="flex flex-1 items-center justify-center bg-subtle/40 p-6">
      <EmptyPanel
        icon={MessagesSquare}
        title="从左侧对话列表选择会话"
        description="点击任意客户对话，回看完整聊天上下文、语音消息与客户原话索引。"
      >
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <Link to={buildViewPath('search')} className="sf-btn-secondary">
            <Search size={15} aria-hidden />
            <span>搜索聊天记录</span>
          </Link>
          <Link to={buildViewPath('ai')} className="sf-btn-primary">
            <Sparkles size={15} aria-hidden />
            <span>向 AI 提问</span>
          </Link>
        </div>
      </EmptyPanel>
    </div>
  )
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <AppContent />
          <ToastContainer />
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  )
}
