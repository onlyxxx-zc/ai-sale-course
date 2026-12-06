import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BoxSelect, Hand, Loader2, Minus, Paintbrush, Plus, Redo2, RotateCcw, Scan, Undo2 } from 'lucide-react'
import type { Material } from '../types'
import { getMaterialImage, manualMaskMaterial } from '../api'
import { compositeBrush, drawBrush, drawMaskMark, rectangleFromPoints } from './materialBrushCanvas'
import type { BrushLayout, BrushPoint, BrushStroke, MaskMark, MaskRectangle } from './materialBrushCanvas'

type MaskTool = 'rectangle' | 'brush' | 'pan'
type RectDrag =
  | { kind: 'create'; origin: BrushPoint; bounds: MaskRectangle }
  | { kind: 'move'; origin: BrushPoint; initial: MaskRectangle; bounds: MaskRectangle; index: number }
  | { kind: 'resize'; anchor: BrushPoint; offset: BrushPoint; bounds: MaskRectangle; index: number }

const fitImage = { zoom: 1, x: 0, y: 0 }
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export async function copyImageToClipboard(materialId: number): Promise<void> {
  const canUseClipboard = !!navigator.clipboard?.write && window.isSecureContext

  const blob = await getMaterialImage(materialId)

  if (!canUseClipboard) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `image_${materialId}.png`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    throw new Error('HTTP 环境不支持直接复制，已下载图片到本地')
  }

  const pngBlob: Blob = await new Promise<Blob>((resolve, reject) => {
    const img = new window.Image()
    const url = URL.createObjectURL(blob)
    img.onload = () => {
      try {
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const ctx = c.getContext('2d')
        if (!ctx) {
          URL.revokeObjectURL(url)
          reject(new Error('Canvas 不可用'))
          return
        }
        ctx.drawImage(img, 0, 0)
        c.toBlob(
          (b) => {
            URL.revokeObjectURL(url)
            b ? resolve(b) : reject(new Error('图片转换失败'))
          },
          'image/png',
        )
      } catch (e) {
        URL.revokeObjectURL(url)
        reject(e)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片加载失败'))
    }
    img.src = url
  })

  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
}

export function ManualMaskEditor({
  material,
  onConfirm,
  onCancel,
  showToast,
}: {
  material: Material
  onConfirm: (newMasked: Material) => void
  onCancel: () => void
  showToast: (msg: string, type: 'success' | 'error') => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const backgroundRef = useRef<HTMLCanvasElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  const selectionBoxRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const mosaicRef = useRef<HTMLCanvasElement | null>(null)
  const maskRef = useRef<HTMLCanvasElement | null>(null)
  const layoutRef = useRef<BrushLayout | null>(null)
  const pointerRect = useRef<DOMRect | null>(null)
  const activePointer = useRef<number | null>(null)
  const hoverPoint = useRef<BrushPoint | null>(null)
  const drawnPoints = useRef(0)
  const marksRef = useRef<MaskMark[]>([])
  const currentStroke = useRef<BrushStroke | null>(null)
  const rectangleDrag = useRef<RectDrag | null>(null)
  const panDrag = useRef<{ origin: BrushPoint; x: number; y: number } | null>(null)
  const selection = useRef<number | null>(null)
  const view = useRef(fitImage)
  const renderView = useRef<(() => void) | null>(null)
  const history = useRef<{ past: MaskMark[][]; future: MaskMark[][] }>({ past: [], future: [] })
  const spaceHeld = useRef(false)
  const [tool, setTool] = useState<MaskTool>('rectangle')
  const [isHoldingSpace, setIsHoldingSpace] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [editState, setEditState] = useState({ count: 0, undo: false, redo: false })
  const [brushSize, setBrushSize] = useState(30)
  const [imgLoaded, setImgLoaded] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const rafRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | undefined
    setImgLoaded(false)
    setLoadFailed(false)
    function failure() {
      if (!cancelled) {
        setLoadFailed(true)
        showToast('读取图片失败', 'error')
      }
    }
    getMaterialImage(material.id)
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        const image = new window.Image()
        image.onload = () => {
          if (cancelled) return
          imgRef.current = image
          setImgLoaded(true)
        }
        image.onerror = failure
        image.src = objectUrl
      })
      .catch(failure)
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [material.id, showToast])

  const replayMask = useCallback(() => {
    const layout = layoutRef.current
    const output = canvasRef.current?.getContext('2d')
    const mask = maskRef.current
    const context = mask?.getContext('2d')
    const mosaic = mosaicRef.current
    if (!layout || !output || !mask || !context || !mosaic) return
    context.clearRect(0, 0, layout.width, layout.height)
    for (const mark of marksRef.current) {
      drawMaskMark(context, mark, layout.scale, layout.x, layout.y)
    }
    if (currentStroke.current) {
      drawBrush(context, currentStroke.current, layout.scale, layout.x, layout.y)
      drawnPoints.current = currentStroke.current.points.length
    }
    compositeBrush(output, mosaic, mask)
  }, [])

  useEffect(() => {
    const viewport = viewportRef.current
    const image = imgRef.current
    const background = backgroundRef.current
    const overlay = canvasRef.current
    if (!imgLoaded || !viewport || !image || !background || !overlay) return
    const small = document.createElement('canvas')
    const mosaic = document.createElement('canvas')
    const mask = document.createElement('canvas')
    small.width = Math.ceil(image.naturalWidth / 10)
    small.height = Math.ceil(image.naturalHeight / 10)
    small.getContext('2d')?.drawImage(image, 0, 0, small.width, small.height)
    mosaicRef.current = mosaic
    maskRef.current = mask

    let previousView: typeof fitImage | undefined
    function resize() {
      if (!viewport || !image || !background || !overlay) return
      const width = viewport.clientWidth
      const height = viewport.clientHeight
      if (!width || !height) return
      pointerRect.current = overlay.getBoundingClientRect()
      const resized = layoutRef.current?.width !== width || layoutRef.current.height !== height
      if (!resized && previousView === view.current) return
      previousView = view.current
      const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight, 1) * view.current.zoom
      const imageWidth = image.naturalWidth * scale
      const imageHeight = image.naturalHeight * scale
      const x = (width - imageWidth) / 2 + clamp(view.current.x, -Math.max(0, (imageWidth - width) / 2), Math.max(0, (imageWidth - width) / 2))
      const y = (height - imageHeight) / 2 + clamp(view.current.y, -Math.max(0, (imageHeight - height) / 2), Math.max(0, (imageHeight - height) / 2))
      layoutRef.current = { width, height, scale, x, y }
      for (const layer of [background, overlay, mosaic, mask]) {
        if (layer.width !== width || layer.height !== height) {
          layer.width = width
          layer.height = height
        }
      }
      const backgroundContext = background.getContext('2d')
      backgroundContext?.clearRect(0, 0, width, height)
      backgroundContext?.drawImage(image, x, y, imageWidth, imageHeight)
      const context = mosaic.getContext('2d')
      if (context) {
        context.clearRect(0, 0, width, height)
        context.imageSmoothingEnabled = false
        context.drawImage(small, x, y, imageWidth, imageHeight)
      }
      replayMask()
      updateSelectionBox()
    }
    renderView.current = resize
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(viewport)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      layoutRef.current = null
      renderView.current = null
    }
  }, [imgLoaded, replayMask])

  function paintNewPoints() {
    const stroke = currentStroke.current
    if (!stroke || drawnPoints.current === stroke.points.length) return
    const layout = layoutRef.current
    const mask = maskRef.current
    const maskContext = mask?.getContext('2d')
    const mosaic = mosaicRef.current
    const overlay = canvasRef.current?.getContext('2d')
    if (!layout || !mask || !maskContext || !mosaic || !overlay) return
    const bounds = drawBrush(maskContext, stroke, layout.scale, layout.x, layout.y, drawnPoints.current)
    if (bounds) compositeBrush(overlay, mosaic, mask, bounds)
    drawnPoints.current = stroke.points.length
  }

  function updateCursor() {
    const cursor = cursorRef.current
    const hover = hoverPoint.current
    const layout = layoutRef.current
    const rectangle = pointerRect.current
    const image = imgRef.current
    if (!cursor) return
    if (tool !== 'brush' || spaceHeld.current || panDrag.current || !hover || !layout || !rectangle || !image) {
      cursor.style.visibility = 'hidden'
      return
    }
    const x = hover.x - rectangle.left
    const y = hover.y - rectangle.top
    const onImage = x >= layout.x && x <= layout.x + image.naturalWidth * layout.scale &&
      y >= layout.y && y <= layout.y + image.naturalHeight * layout.scale
    cursor.style.visibility = onImage ? 'visible' : 'hidden'
    if (onImage) {
      const diameter = (currentStroke.current?.size ?? brushSize) * layout.scale
      cursor.style.width = diameter + 'px'
      cursor.style.height = diameter + 'px'
      cursor.style.transform = 'translate3d(' + (x - diameter / 2) + 'px, ' + (y - diameter / 2) + 'px, 0)'
    }
  }

  function selectedBounds() {
    const mark = selection.current === null ? undefined : marksRef.current[selection.current]
    return mark?.kind === 'rectangle' ? mark.bounds : null
  }

  function updateSelectionBox() {
    const element = selectionBoxRef.current
    const layout = layoutRef.current
    const bounds = rectangleDrag.current?.bounds ?? selectedBounds()
    if (!element) return
    if (!bounds || !layout) {
      element.style.visibility = 'hidden'
      return
    }
    element.style.visibility = 'visible'
    element.style.width = (bounds.right - bounds.left) * layout.scale + 'px'
    element.style.height = (bounds.bottom - bounds.top) * layout.scale + 'px'
    element.style.transform = 'translate3d(' + (layout.x + bounds.left * layout.scale)
      + 'px, ' + (layout.y + bounds.top * layout.scale) + 'px, 0)'
  }

  function scheduleFrame() {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      if (panDrag.current) renderView.current?.()
      paintNewPoints()
      updateCursor()
      updateSelectionBox()
    })
  }

  function imagePoint(clientX: number, clientY: number) {
    const layout = layoutRef.current
    const rectangle = pointerRect.current
    if (!layout || !rectangle) return null
    return {
      x: (clientX - rectangle.left - layout.x) / layout.scale,
      y: (clientY - rectangle.top - layout.y) / layout.scale,
    }
  }

  function addPoint(clientX: number, clientY: number) {
    const stroke = currentStroke.current
    const point = imagePoint(clientX, clientY)
    if (!stroke || !point) return
    const last = stroke.points[stroke.points.length - 1]
    if ((point.x - last.x) ** 2 + (point.y - last.y) ** 2 >= 1) stroke.points.push(point)
  }

  function startRectangle(point: BrushPoint) {
    const current = selectedBounds()
    const sensitivity = 10 / (layoutRef.current?.scale ?? 1)
    if (current && selection.current !== null) {
      const edgeX = Math.abs(point.x - current.left) < sensitivity ? current.left
        : Math.abs(point.x - current.right) < sensitivity ? current.right : null
      const edgeY = Math.abs(point.y - current.top) < sensitivity ? current.top
        : Math.abs(point.y - current.bottom) < sensitivity ? current.bottom : null
      if (edgeX !== null && edgeY !== null) {
        rectangleDrag.current = {
          kind: 'resize', anchor: {
            x: edgeX === current.left ? current.right : current.left,
            y: edgeY === current.top ? current.bottom : current.top,
          },
          offset: { x: edgeX - point.x, y: edgeY - point.y },
          bounds: current, index: selection.current,
        }
        return
      }
    }
    for (let index = marksRef.current.length - 1; index >= 0; index--) {
      const mark = marksRef.current[index]
      if (mark.kind !== 'rectangle') continue
      const b = mark.bounds
      if (point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom) {
        selection.current = index
        rectangleDrag.current = { kind: 'move', origin: point, initial: b, bounds: b, index }
        return
      }
    }
    selection.current = null
    rectangleDrag.current = { kind: 'create', origin: point, bounds: rectangleFromPoints(point, point) }
  }

  function updateRectangle(clientX: number, clientY: number) {
    const drag = rectangleDrag.current
    const end = imagePoint(clientX, clientY)
    const image = imgRef.current
    if (!drag || !end || !image) return
    const limitX = image.naturalWidth
    const limitY = image.naturalHeight
    if (drag.kind === 'move') {
      const { left, top, right, bottom } = drag.initial
      const dx = clamp(end.x - drag.origin.x, -left, limitX - right)
      const dy = clamp(end.y - drag.origin.y, -top, limitY - bottom)
      drag.bounds = { left: left + dx, top: top + dy, right: right + dx, bottom: bottom + dy }
      return
    }
    const point = {
      x: clamp(end.x + (drag.kind === 'resize' ? drag.offset.x : 0), 0, limitX),
      y: clamp(end.y + (drag.kind === 'resize' ? drag.offset.y : 0), 0, limitY),
    }
    drag.bounds = rectangleFromPoints(drag.kind === 'resize' ? drag.anchor : drag.origin, point)
  }

  function handlePointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (submitting || activePointer.current !== null || event.button !== 0) return
    if (tool === 'pan' || spaceHeld.current) {
      const layout = layoutRef.current
      const image = imgRef.current
      if (!layout || !image) return
      event.currentTarget.setPointerCapture(event.pointerId)
      activePointer.current = event.pointerId
      panDrag.current = {
        origin: { x: event.clientX, y: event.clientY },
        x: layout.x - (layout.width - image.naturalWidth * layout.scale) / 2,
        y: layout.y - (layout.height - image.naturalHeight * layout.scale) / 2,
      }
      setIsPanning(true)
      return
    }
    const image = imgRef.current
    pointerRect.current = event.currentTarget.getBoundingClientRect()
    const point = imagePoint(event.clientX, event.clientY)
    if (!point || !image || point.x < 0 || point.y < 0 ||
        point.x >= image.naturalWidth || point.y >= image.naturalHeight) return
    event.currentTarget.setPointerCapture(event.pointerId)
    activePointer.current = event.pointerId
    if (tool === 'rectangle') {
      startRectangle(point)
    } else {
      selection.current = null
      currentStroke.current = { points: [point], size: brushSize }
    }
    hoverPoint.current = { x: event.clientX, y: event.clientY }
    drawnPoints.current = 0
    scheduleFrame()
  }

  function handlePointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointer.current !== null && event.pointerId !== activePointer.current) return
    hoverPoint.current = { x: event.clientX, y: event.clientY }
    const movingView = panDrag.current
    if (movingView) {
      view.current = { zoom: view.current.zoom, x: movingView.x + event.clientX - movingView.origin.x,
        y: movingView.y + event.clientY - movingView.origin.y }
    } else if (rectangleDrag.current) {
      updateRectangle(event.clientX, event.clientY)
    } else if (currentStroke.current) {
      for (const sample of event.nativeEvent.getCoalescedEvents?.() ?? []) {
        addPoint(sample.clientX, sample.clientY)
      }
      addPoint(event.clientX, event.clientY)
    }
    scheduleFrame()
  }

  function finishStroke(event: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointer.current !== event.pointerId) return
    activePointer.current = null
    if (panDrag.current) {
      renderView.current?.()
      panDrag.current = null
      setIsPanning(false)
    }
    if (rectangleDrag.current) {
      if (event.type === 'pointerup') updateRectangle(event.clientX, event.clientY)
      const drag = rectangleDrag.current
      rectangleDrag.current = null
      const { left, top, right, bottom } = drag.bounds
      if (right - left >= 2 && bottom - top >= 2 && event.type === 'pointerup') {
        const index = drag.kind === 'create' ? marksRef.current.length : drag.index
        const previous = marksRef.current[index]
        const changed = previous?.kind !== 'rectangle' || previous.bounds.left !== left ||
          previous.bounds.top !== top || previous.bounds.right !== right || previous.bounds.bottom !== bottom
        if (changed) {
          const next = [...marksRef.current]
          next[index] = { kind: 'rectangle', bounds: drag.bounds }
          commit(next)
        }
        selection.current = index
      }
    }
    if (currentStroke.current) {
      if (event.type === 'pointerup') addPoint(event.clientX, event.clientY)
      paintNewPoints()
      const next = [...marksRef.current, { kind: 'brush' as const, stroke: currentStroke.current }]
      currentStroke.current = null
      commit(next, false)
    }
    if (event.pointerType !== 'mouse') hoverPoint.current = null
    scheduleFrame()
  }

  const showHistory = useCallback(() => {
    setEditState({ count: marksRef.current.length, undo: !!history.current.past.length,
      redo: !!history.current.future.length })
  }, [])

  function commit(next: MaskMark[], repaint = true) {
    history.current.past.push(marksRef.current)
    history.current.future = []
    marksRef.current = next
    if (repaint) replayMask()
    showHistory()
  }

  const applyHistory = useCallback((direction: 'past' | 'future') => {
    if (activePointer.current !== null) return
    const prior = history.current[direction].pop()
    if (!prior) return
    history.current[direction === 'past' ? 'future' : 'past'].push(marksRef.current)
    marksRef.current = prior
    selection.current = null
    replayMask()
    updateSelectionBox()
    showHistory()
  }, [replayMask, showHistory])

  function handleClear() {
    if (activePointer.current !== null || !marksRef.current.length) return
    selection.current = null
    commit([])
    updateSelectionBox()
  }

  function removeSelection() {
    if (activePointer.current !== null || selection.current === null) return
    const index = selection.current
    selection.current = null
    commit(marksRef.current.filter((_, position) => position !== index))
    updateSelectionBox()
  }

  function changeZoom(factor: number) {
    if (activePointer.current !== null) return
    const amount = clamp(factor, 1, 5)
    const ratio = amount / view.current.zoom
    view.current = amount === 1 ? fitImage : { zoom: amount, x: view.current.x * ratio, y: view.current.y * ratio }
    setZoom(amount)
    renderView.current?.()
    scheduleFrame()
  }

  const keyboard = useRef({ changeZoom, removeSelection, onCancel })
  useEffect(() => {
    keyboard.current = { changeZoom, removeSelection, onCancel }
  })

  useEffect(() => {
    function releaseSpace() {
      spaceHeld.current = false
      setIsHoldingSpace(false)
    }
    function keyDown(event: KeyboardEvent) {
      if (submitting || event.defaultPrevented || event.isComposing) return
      if (event.target instanceof HTMLElement &&
          (event.target.isContentEditable || event.target.matches('input, textarea, select'))) return
      const key = event.key.toLowerCase()
      const modifier = event.ctrlKey || event.metaKey
      if (modifier && (key === 'z' || key === 'y')) {
        event.preventDefault()
        applyHistory(key === 'y' || event.shiftKey ? 'future' : 'past')
      } else if (!modifier && !event.altKey) {
        if (key === ' ' && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault()
          if (!event.repeat) {
            spaceHeld.current = true
            setIsHoldingSpace(true)
          }
        } else if (key === 'escape') {
          keyboard.current.onCancel()
        } else if (key === 'delete' || key === 'backspace') {
          event.preventDefault()
          keyboard.current.removeSelection()
        } else if (activePointer.current === null && ['r', 'b', 'h'].includes(key)) {
          setTool(key === 'r' ? 'rectangle' : key === 'b' ? 'brush' : 'pan')
        } else if (key === '=' || key === '+' || key === '-' || key === '0') {
          event.preventDefault()
          keyboard.current.changeZoom(key === '0' ? 1 : view.current.zoom + (key === '-' ? -0.25 : 0.25))
        }
      }
    }
    function keyUp(event: KeyboardEvent) {
      if (event.key === ' ' && spaceHeld.current) releaseSpace()
    }
    window.addEventListener('keydown', keyDown)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', releaseSpace)
    return () => {
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', releaseSpace)
    }
  }, [applyHistory, submitting])

  const handleSubmit = async () => {
    if (!marksRef.current.length) {
      showToast('请先标出需要打码的区域', 'error')
      return
    }
    if (!imgRef.current || activePointer.current !== null) return
    setSubmitting(true)
    try {
      const img = imgRef.current
      const maskCanvas = document.createElement('canvas')
      maskCanvas.width = img.naturalWidth
      maskCanvas.height = img.naturalHeight
      const ctx = maskCanvas.getContext('2d')
      if (!ctx) {
        showToast('生成 mask 失败', 'error')
        setSubmitting(false)
        return
      }

      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, maskCanvas.width, maskCanvas.height)
      ctx.fillStyle = '#fff'
      ctx.strokeStyle = '#fff'
      for (const mark of marksRef.current) {
        drawMaskMark(ctx, mark, 1)
      }

      const maskBlob = await new Promise<Blob | null>((resolve) =>
        maskCanvas.toBlob((b) => resolve(b), 'image/png'),
      )
      if (!maskBlob) {
        showToast('生成 mask 失败', 'error')
        setSubmitting(false)
        return
      }

      const newMasked = await manualMaskMaterial(material.id, maskBlob)
      showToast('手动打码完成', 'success')
      onConfirm(newMasked)
    } catch (err: any) {
      showToast(err?.response?.data?.detail || '打码失败', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="素材打码" className="fixed inset-0 z-[9999] flex flex-col bg-slate-950">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-white/10 bg-slate-900 px-4 py-2 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-2 font-semibold text-slate-100">素材打码</span>
          <div role="group" aria-label="打码工具" className="flex rounded-lg border border-white/10 bg-slate-950/60 p-0.5">
            {([
              ['rectangle', BoxSelect, '框选', 'R'],
              ['brush', Paintbrush, '笔刷', 'B'],
              ['pan', Hand, '平移', 'H'],
            ] as const).map(([value, Icon, label, shortcut]) => (
              <button
                key={value}
                type="button"
                disabled={submitting}
                aria-pressed={tool === value}
                aria-keyshortcuts={shortcut}
                title={label + '（' + shortcut + '）'}
                className={'inline-flex min-h-10 items-center gap-1.5 rounded-md px-2.5 text-sm ' + (
                  tool === value ? 'bg-cobalt-600 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'
                )}
                onClick={() => setTool(value)}
              >
                <Icon size={16} aria-hidden />{label}
                <kbd className="hidden text-[11px] opacity-80 sm:inline">{shortcut}</kbd>
              </button>
            ))}
          </div>
          <div role="group" aria-label="画布缩放" className="flex items-center gap-1 rounded-lg border border-white/10 px-1 text-slate-200">
            <button type="button" aria-label="缩小画布" disabled={zoom === 1 || submitting}
              onClick={() => changeZoom(zoom - 0.25)} className="grid h-10 w-9 place-items-center rounded-md hover:bg-white/10 disabled:opacity-35">
              <Minus size={15} aria-hidden />
            </button>
            <button type="button" aria-label="适合屏幕" title="适合屏幕（0）" disabled={submitting}
              onClick={() => changeZoom(1)} className="inline-flex h-10 items-center gap-1 rounded-md px-1 text-xs hover:bg-white/10">
              <Scan size={14} aria-hidden />{zoom === 1 ? '适合屏幕' : Math.round(zoom * 100) + '%'}
            </button>
            <button type="button" aria-label="放大画布" disabled={zoom === 5 || submitting}
              onClick={() => changeZoom(zoom + 0.25)} className="grid h-10 w-9 place-items-center rounded-md hover:bg-white/10 disabled:opacity-35">
              <Plus size={15} aria-hidden />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {tool === 'brush' && <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-slate-800/90 px-2.5 py-1.5">
            <button
              type="button"
              aria-label="减小笔刷"
              onClick={() => setBrushSize((s) => Math.max(10, s - 5))}
              className="text-slate-400 transition-colors hover:text-white"
            >
              <Minus size={14} aria-hidden />
            </button>
            <input
              type="range"
              min={10}
              max={80}
              step={1}
              aria-label="笔刷粗细"
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
              className="h-1 w-24 cursor-pointer accent-cobalt-500"
            />
            <button
              type="button"
              aria-label="增大笔刷"
              onClick={() => setBrushSize((s) => Math.min(80, s + 5))}
              className="text-slate-400 transition-colors hover:text-white"
            >
              <Plus size={14} aria-hidden />
            </button>
            <span className="tnum w-7 text-center font-mono text-[11.5px] text-slate-300">
              {brushSize}
            </span>
          </div>}

          <span className="tnum text-[12px] text-slate-300" role="status">{editState.count} 处打码</span>

          <button
            type="button"
            onClick={() => applyHistory('past')}
            disabled={!editState.undo || submitting}
            title="撤销（Ctrl+Z）"
            aria-keyshortcuts="Control+Z Meta+Z"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-35"
          >
            <Undo2 size={14} aria-hidden />
            撤销
          </button>
          <button
            type="button"
            onClick={() => applyHistory('future')}
            disabled={!editState.redo || submitting}
            title="重做（Ctrl+Shift+Z）"
            aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm text-slate-300 hover:bg-white/10 disabled:opacity-35"
          >
            <Redo2 size={14} aria-hidden />重做
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={editState.count === 0 || submitting}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-35"
          >
            <RotateCcw size={14} aria-hidden />
            清空
          </button>

          <div className="h-5 w-px bg-white/15" />

          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="inline-flex h-8 items-center rounded-lg border border-white/15 px-3 text-[12.5px] font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={editState.count === 0 || submitting}
            className="sf-btn-primary h-8 px-3.5 text-[12.5px]"
          >
            {submitting ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden />
                <span>生成中...</span>
              </>
            ) : (
              <span>确认打码</span>
            )}
          </button>
        </div>
      </div>
      <p className="border-b border-white/10 bg-slate-900/60 px-4 py-2 text-xs text-slate-300 sm:px-5">
        {tool === 'rectangle' ? '拖出矩形。拖动框内可移动，拖四角可调整，Delete 可删除选中的框。'
          : tool === 'brush' ? '涂抹要遮住的位置。'
          : '放大后拖动查看图片细节。'}
        <span className="ml-2 text-slate-400">按住空格临时平移</span>
      </p>

      <div className="relative flex-1 overflow-hidden">
        {!imgLoaded ? (
          <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-slate-400">
            {!loadFailed && <Loader2 size={32} className="animate-spin text-cobalt-400" aria-hidden />}
            <span className="text-[13px]">{loadFailed ? '原图加载失败，请关闭后重新打开。' : '正在加载高清原图…'}</span>
          </div>
        ) : (
          <div ref={viewportRef} className="absolute inset-4 overflow-hidden">
            <canvas ref={backgroundRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
            <canvas
              aria-label="图片打码区域"
              ref={canvasRef}
              className={'absolute inset-0 h-full w-full touch-none ' + (
                isPanning ? 'cursor-grabbing' : isHoldingSpace || tool === 'pan' ? 'cursor-grab'
                  : tool === 'rectangle' ? 'cursor-crosshair' : 'cursor-none'
              )}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
              onLostPointerCapture={finishStroke}
              onPointerEnter={(event) => {
                pointerRect.current = event.currentTarget.getBoundingClientRect()
                handlePointerMove(event)
              }}
              onPointerLeave={() => {
                hoverPoint.current = null
                scheduleFrame()
              }}
            />
            <div
              ref={cursorRef}
              aria-hidden="true"
              className="invisible pointer-events-none absolute left-0 top-0 rounded-full border-2 border-cobalt-400 bg-cobalt-500/20"
            />
            <div
              ref={selectionBoxRef}
              aria-hidden="true"
              className="invisible pointer-events-none absolute left-0 top-0 border-2 border-cobalt-400 shadow-[0_0_0_1px_rgba(15,23,42,0.65)]"
            >
              {['-left-1.5 -top-1.5', '-right-1.5 -top-1.5', '-left-1.5 -bottom-1.5', '-right-1.5 -bottom-1.5'].map((position) => (
                <span key={position} className={'absolute h-2.5 w-2.5 rounded-sm border border-cobalt-500 bg-white ' + position} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
