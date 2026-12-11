import { useEffect, useImperativeHandle, useRef, useState } from 'react'

const WIDTH = 640
const HEIGHT = 400
const COLORS = ['#22243a', '#f05b4f', '#f4ad35', '#48a979', '#4285d4', '#9564c8', '#e879a8', '#ffffff']
const BRUSH_SIZES = [4, 10, 20]

function drawStroke(context, stroke) {
  if (!stroke?.points?.length) return
  context.beginPath()
  context.strokeStyle = stroke.color
  context.fillStyle = stroke.color
  context.lineWidth = stroke.width
  context.lineCap = 'round'
  context.lineJoin = 'round'
  const [first, ...rest] = stroke.points
  context.moveTo(first.x * WIDTH, first.y * HEIGHT)
  if (rest.length === 0) {
    context.lineTo(first.x * WIDTH + 0.1, first.y * HEIGHT + 0.1)
  } else {
    rest.forEach((point) => context.lineTo(point.x * WIDTH, point.y * HEIGHT))
  }
  context.stroke()
}

function DrawingCanvas({ initialDrawing, onChange, readOnly = false, drawingRef }) {
  const canvasRef = useRef(null)
  const draftRef = useRef(null)
  const strokesRef = useRef(initialDrawing?.strokes || [])
  const [strokes, setStrokes] = useState(initialDrawing?.strokes || [])
  const [color, setColor] = useState(COLORS[0])
  const [brushSize, setBrushSize] = useState(BRUSH_SIZES[1])
  const [eraser, setEraser] = useState(false)

  useImperativeHandle(drawingRef, () => ({
    exportDrawing() {
      const canvas = canvasRef.current
      if (!canvas) throw new Error('No se pudo acceder al lienzo.')
      const webp = canvas.toDataURL('image/webp', 0.6)
      const imageData = webp.startsWith('data:image/webp;')
        ? webp
        : canvas.toDataURL('image/jpeg', 0.6)
      return { width: WIDTH, height: HEIGHT, imageData }
    },
  }), [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, WIDTH, HEIGHT)
    if (typeof initialDrawing?.imageData === 'string') {
      const image = new Image()
      image.onload = () => context.drawImage(image, 0, 0, WIDTH, HEIGHT)
      image.src = initialDrawing.imageData
    } else {
      strokes.forEach((stroke) => drawStroke(context, stroke))
    }
  }, [initialDrawing, strokes])

  function pointFromEvent(event) {
    const rect = canvasRef.current.getBoundingClientRect()
    return {
      x: Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * 1000) / 1000,
      y: Math.round(Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * 1000) / 1000,
    }
  }

  function beginStroke(event) {
    if (readOnly) return
    event.preventDefault()
    const canvas = canvasRef.current
    canvas.setPointerCapture(event.pointerId)
    const point = pointFromEvent(event)
    const stroke = {
      color: eraser ? '#ffffff' : color,
      width: eraser ? Math.max(brushSize * 2, 24) : brushSize,
      points: [point],
    }
    draftRef.current = stroke
    drawStroke(canvas.getContext('2d'), stroke)
  }

  function continueStroke(event) {
    if (!draftRef.current) return
    event.preventDefault()
    const stroke = draftRef.current
    const point = pointFromEvent(event)
    const previous = stroke.points[stroke.points.length - 1]
    stroke.points.push(point)
    const context = canvasRef.current.getContext('2d')
    context.beginPath()
    context.strokeStyle = stroke.color
    context.lineWidth = stroke.width
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.moveTo(previous.x * WIDTH, previous.y * HEIGHT)
    context.lineTo(point.x * WIDTH, point.y * HEIGHT)
    context.stroke()
  }

  function finishStroke() {
    if (!draftRef.current) return
    const next = [...strokesRef.current, draftRef.current]
    draftRef.current = null
    strokesRef.current = next
    setStrokes(next)
    onChange?.({ width: WIDTH, height: HEIGHT, strokes: next })
  }

  function updateStrokes(next) {
    strokesRef.current = next
    setStrokes(next)
    onChange?.({ width: WIDTH, height: HEIGHT, strokes: next })
  }

  return (
    <div className={`canvas-frame ${readOnly ? 'canvas-readonly' : ''}`}>
      {!readOnly && (
        <div className="canvas-toolbar">
          <div className="canvas-colors" aria-label="Colores">
            {COLORS.map((swatch) => (
              <button key={swatch} type="button" className={`color-swatch ${color === swatch && !eraser ? 'swatch-active' : ''}`} style={{ '--swatch': swatch }} onClick={() => { setColor(swatch); setEraser(false) }} aria-label={`Color ${swatch}`} aria-pressed={color === swatch && !eraser} />
            ))}
          </div>
          <div className="canvas-tools">
            <div className="brush-sizes" aria-label="Grosor del pincel">
              {BRUSH_SIZES.map((size) => (
                <button key={size} type="button" className={`brush-size ${brushSize === size ? 'brush-active' : ''}`} onClick={() => setBrushSize(size)} aria-label={`Grosor ${size}`}>
                  <span style={{ width: size, height: size }} />
                </button>
              ))}
            </div>
            <button type="button" className={`tool-button ${eraser ? 'tool-active' : ''}`} onClick={() => setEraser((active) => !active)} aria-pressed={eraser} title="Borrador">⌫</button>
            <button type="button" className="tool-button" onClick={() => updateStrokes(strokesRef.current.slice(0, -1))} disabled={!strokes.length} title="Deshacer" aria-label="Deshacer último trazo">↶</button>
            <button type="button" className="tool-button clear-tool" onClick={() => updateStrokes([])} disabled={!strokes.length} title="Limpiar todo">Limpiar</button>
          </div>
        </div>
      )}
      <div className="canvas-surface-wrap">
        <canvas
          ref={canvasRef}
          className="drawing-surface"
          width={WIDTH}
          height={HEIGHT}
          onPointerDown={beginStroke}
          onPointerMove={continueStroke}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onLostPointerCapture={finishStroke}
          aria-label={readOnly ? 'Dibujo de la partida' : 'Lienzo para dibujar'}
        />
        {!readOnly && strokes.length === 0 && <span className="canvas-hint">Empieza a dibujar aquí ✎</span>}
      </div>
      {!readOnly && <div className="canvas-caption"><span>✦</span> No te preocupes por la perfección. ¡Hazlo divertido!</div>}
    </div>
  )
}

export default DrawingCanvas
