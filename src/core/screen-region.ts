export type Point = { x: number; y: number }
type Size = { width: number; height: number }
export type Rect = Point & Size
export type Frame = Size & { data: Uint8ClampedArray }

const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n))

// Only include pixels entirely inside the drag, regardless of drag direction.
export function dragRegion(a: Point, b: Point, size: Size): Rect {
  const x = clamp(Math.ceil(Math.min(a.x, b.x)), size.width)
  const y = clamp(Math.ceil(Math.min(a.y, b.y)), size.height)
  return {
    x,
    y,
    width: Math.max(0, Math.min(size.width, Math.floor(Math.max(a.x, b.x))) - x),
    height: Math.max(0, Math.min(size.height, Math.floor(Math.max(a.y, b.y))) - y),
  }
}

// Look for the same color transition across parallel scan lines. A single
// glyph or a textured photo rarely has a long, uniform edge.
function edge(frame: Frame, start: number, step: number, offsets: number[], limit: number, votes: number) {
  const { data } = frame
  function similar(a: number, b: number) {
    return (
      Math.abs(data[a] - data[b]) <= 12 &&
      Math.abs(data[a + 1] - data[b + 1]) <= 12 &&
      Math.abs(data[a + 2] - data[b + 2]) <= 12
    )
  }
  for (let distance = 1; distance <= limit; distance++, start += step) {
    let candidate = 0
    let balance = 0
    for (const offset of offsets) {
      const p = start + offset
      if (similar(p, p + step)) continue
      if (!balance) candidate = p
      balance += similar(candidate, p) && similar(candidate + step, p + step) ? 1 : -1
    }
    if (!balance) continue
    let count = 0
    for (const offset of offsets) {
      const p = start + offset
      if (similar(candidate, p) && similar(candidate + step, p + step) && !similar(p, p + step)) count++
    }
    if (count >= votes) return distance
  }
  return null
}

export function pointRegion(frame: Frame, point: Point, scale: number): Rect {
  const { width, height } = frame
  const x = clamp(Math.floor(point.x), width - 1)
  const y = clamp(Math.floor(point.y), height - 1)
  const pixels = (n: number) => Math.round(n * scale)
  const w = Math.min(width, pixels(180))
  const h = Math.min(height, pixels(72))
  const fallback = {
    x: clamp(x - Math.floor(w / 2), width - w),
    y: clamp(y - Math.floor(h / 2), height - h),
    width: w,
    height: h,
  }
  return boxRegion(frame, x, y, pixels) ?? textRegion(frame, x, y, pixels) ?? fallback
}

type Pixels = (logical: number) => number

function boxRegion(frame: Frame, x: number, y: number, pixels: Pixels) {
  const { width, height } = frame
  const start = 4 * (y * width + x)
  const rows = []
  for (let i = -16; i <= 16; i++) {
    const row = y + pixels(i)
    if (row >= 0 && row < height) rows.push((row - y) * width * 4)
  }
  const maxWidth = pixels(480)
  const left = edge(frame, start, -4, rows, Math.min(x, maxWidth), 16)
  const right = edge(frame, start, 4, rows, Math.min(width - x - 1, maxWidth), 16)
  if (!left || !right) return null
  const span = left + right - 1
  if (span < pixels(18) || span > maxWidth) return null

  // Sample across the whole candidate to see past the title under the pointer.
  const columns = Array.from({ length: 21 }, (_, i) => 4 * (Math.floor(((i + 0.5) * span) / 21) + 1 - left))
  const maxHeight = pixels(280)
  const top = edge(frame, start, -4 * width, columns, Math.min(y, maxHeight), 14)
  const bottom = edge(frame, start, 4 * width, columns, Math.min(height - y - 1, maxHeight), 14)
  if (!top || !bottom) return null
  const depth = top + bottom - 1
  if (depth < pixels(16) || depth > maxHeight) return null
  return { x: x - left + 1, y: y - top + 1, width: span, height: depth }
}

// On a flat page, join nearby marks across word and line gaps. Require a
// local background majority so textured areas keep the fixed preview.
function textRegion({ data, width, height }: Frame, x: number, y: number, pixels: Pixels) {
  const samples = new Map<number, number>()
  let background = 0,
    majority = 0
  let total = 0
  for (let j = -14; j <= 14; j += 2) {
    for (let i = -14; i <= 14; i += 2) {
      const col = x + pixels(i)
      const row = y + pixels(j)
      if (col < 0 || col >= width || row < 0 || row >= height) continue
      const p = (row * width + col) * 4
      const rgb = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2]
      const count = (samples.get(rgb) ?? 0) + 1
      samples.set(rgb, count)
      if (count > majority) {
        majority = count
        background = rgb
      }
      total++
    }
  }
  if (majority <= total / 2) return null

  function ink(col: number, row: number) {
    const p = (row * width + col) * 4
    return (
      Math.abs(data[p] - (background >> 16)) > 48 ||
      Math.abs(data[p + 1] - ((background >> 8) & 255)) > 48 ||
      Math.abs(data[p + 2] - (background & 255)) > 48
    )
  }

  // Start close to the pointer. Do not seek a distant block across whitespace.
  const near = pixels(4)
  let left = width,
    right = -1,
    top = height,
    bottom = -1
  for (let row = Math.max(0, y - near); row <= Math.min(height - 1, y + near); row++) {
    for (let col = Math.max(0, x - near); col <= Math.min(width - 1, x + near); col++) {
      if (!ink(col, row)) continue
      left = Math.min(left, col)
      right = Math.max(right, col)
      top = Math.min(top, row)
      bottom = Math.max(bottom, row)
    }
  }
  if (right < 0) return null

  function extend(
    start: number,
    step: number,
    limit: number,
    max: number,
    gap: number,
    occupied: (n: number) => boolean
  ) {
    let end = start
    for (let n = start + step; n >= 0 && n < limit && Math.abs(n - end) <= gap; n += step) {
      if (occupied(n)) end = n
      if (Math.abs(end - start) > max) break
    }
    return end
  }
  function columnHasInk(col: number) {
    for (let row = top; row <= bottom; row++) if (ink(col, row)) return true
    return false
  }
  function rowHasInk(row: number) {
    for (let col = left; col <= right; col++) if (ink(col, row)) return true
    return false
  }

  // Alternate axes so a click near the end of a long line also picks up
  // shorter lines aligned at its far side.
  const wordGap = pixels(14),
    lineGap = pixels(10)
  const maxWidth = pixels(680),
    maxHeight = pixels(180)
  for (let pass = 0; pass < 5; pass++) {
    const previous = right - left + bottom - top
    left = extend(left, -1, width, maxWidth, wordGap, columnHasInk)
    right = extend(right, 1, width, maxWidth, wordGap, columnHasInk)
    if (right - left > maxWidth) return null
    top = extend(top, -1, height, maxHeight, lineGap, rowHasInk)
    bottom = extend(bottom, 1, height, maxHeight, lineGap, rowHasInk)
    if (bottom - top > maxHeight) return null
    if (right - left + bottom - top === previous) break
  }
  if (right - left < pixels(8) || bottom - top < pixels(5)) return null
  const pad = pixels(4)
  return dragRegion(
    { x: left - pad, y: top - pad },
    { x: right + 1 + pad, y: bottom + 1 + pad },
    { width, height }
  )
}
