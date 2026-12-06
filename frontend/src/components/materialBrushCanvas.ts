export type BrushPoint = { x: number; y: number }
export type BrushStroke = { points: BrushPoint[]; size: number }
export type BrushLayout = { width: number; height: number; scale: number; x: number; y: number }
export type MaskRectangle = { left: number; top: number; right: number; bottom: number }
export type MaskMark = { kind: 'brush'; stroke: BrushStroke } | { kind: 'rectangle'; bounds: MaskRectangle }

export function rectangleFromPoints(start: BrushPoint, end: BrushPoint): MaskRectangle {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y),
  }
}

export function drawMaskMark(
  context: CanvasRenderingContext2D,
  mark: MaskMark,
  scale: number,
  offsetX = 0,
  offsetY = 0,
) {
  if (mark.kind === 'brush') return drawBrush(context, mark.stroke, scale, offsetX, offsetY)
  const { left, top, right, bottom } = mark.bounds
  // Cover the entire selected pixel at each edge, including a fractional coordinate.
  const x = Math.floor(offsetX + left * scale)
  const y = Math.floor(offsetY + top * scale)
  const x2 = Math.ceil(offsetX + right * scale)
  const y2 = Math.ceil(offsetY + bottom * scale)
  context.fillStyle = '#fff'
  context.fillRect(x, y, x2 - x, y2 - y)
  return { left: x, top: y, right: x2, bottom: y2 }
}

export function drawBrush(
  context: CanvasRenderingContext2D,
  stroke: BrushStroke,
  scale: number,
  offsetX: number,
  offsetY: number,
  from = 0,
) {
  if (from >= stroke.points.length) return null
  const first = stroke.points[Math.max(0, from - 1)]
  const startX = first.x * scale + offsetX
  const startY = first.y * scale + offsetY
  const diameter = stroke.size * scale
  let left = startX, top = startY, right = startX, bottom = startY
  context.fillStyle = '#fff'
  context.strokeStyle = '#fff'
  context.lineWidth = diameter
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.beginPath()
  if (stroke.points.length === 1) {
    context.arc(startX, startY, diameter / 2, 0, Math.PI * 2)
    context.fill()
  } else {
    context.moveTo(startX, startY)
    for (let index = Math.max(1, from); index < stroke.points.length; index++) {
      const point = stroke.points[index]
      const x = point.x * scale + offsetX
      const y = point.y * scale + offsetY
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
      context.lineTo(x, y)
    }
    context.stroke()
  }
  const padding = diameter / 2 + 2
  return { left: left - padding, top: top - padding, right: right + padding, bottom: bottom + padding }
}

export function compositeBrush(
  output: CanvasRenderingContext2D,
  mosaic: HTMLCanvasElement,
  mask: HTMLCanvasElement,
  bounds?: { left: number; top: number; right: number; bottom: number },
) {
  const x = Math.max(0, Math.floor(bounds?.left ?? 0))
  const y = Math.max(0, Math.floor(bounds?.top ?? 0))
  const width = Math.min(output.canvas.width, Math.ceil(bounds?.right ?? output.canvas.width)) - x
  const height = Math.min(output.canvas.height, Math.ceil(bounds?.bottom ?? output.canvas.height)) - y
  if (width <= 0 || height <= 0) return
  output.save()
  output.beginPath()
  output.rect(x, y, width, height)
  output.clip()
  output.clearRect(x, y, width, height)
  output.drawImage(mosaic, x, y, width, height, x, y, width, height)
  output.globalCompositeOperation = 'destination-in'
  output.drawImage(mask, x, y, width, height, x, y, width, height)
  output.restore()
}
