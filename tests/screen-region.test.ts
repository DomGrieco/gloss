import assert from 'node:assert/strict'
import test from 'node:test'
import { dragRegion, pointRegion, type Frame, type Rect } from '../src/core/screen-region'

function blank(width: number, height: number): Frame {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) }
}

function paint(frame: Frame, rect: Rect, color: number[]) {
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) frame.data.set(color, (y * frame.width + x) * 4)
  }
}

test('hover finds the whole calendar item even on dark title strokes', () => {
  for (const scale of [1, 1.5, 2]) {
    const frame = blank(640 * scale, 400 * scale)
    const card = { x: 80 * scale, y: 60 * scale, width: 214 * scale, height: 54 * scale }
    paint(frame, card, [220, 201, 255])
    for (let x = 90; x < 180; x += 6) {
      paint(frame, { x: x * scale, y: 70 * scale, width: 2 * scale, height: 12 * scale }, [30, 20, 50])
    }
    for (const x of [90, 93, 240]) {
      assert.deepEqual(pointRegion(frame, { x: x * scale, y: 76 * scale }, scale), card)
    }
  }
})

test('hover stops at thin cell dividers on a white table', () => {
  const frame = blank(600, 400)
  paint(frame, { x: 49, y: 49, width: 102, height: 34 }, [210, 210, 210])
  const cell = { x: 50, y: 50, width: 100, height: 32 }
  paint(frame, cell, [255, 255, 255])
  assert.deepEqual(pointRegion(frame, { x: 55, y: 65 }, 1), cell)
})

test('flat, oversized and textured areas use a small preview kept inside the frame', () => {
  const frame = blank(800, 500)
  assert.deepEqual(pointRegion(frame, { x: 799.8, y: 0 }, 1.25), { x: 575, y: 0, width: 225, height: 90 })
  paint(frame, { x: 10, y: 10, width: 780, height: 480 }, [50, 50, 50])
  const expected = { x: 310, y: 214, width: 180, height: 72 }
  assert.deepEqual(pointRegion(frame, { x: 400, y: 250 }, 1), expected)
  for (let i = 0; i < frame.data.length; i += 4) frame.data[i] = (i * 31 + Math.floor(i / 17)) % 251
  assert.deepEqual(pointRegion(frame, { x: 400, y: 250 }, 1), expected)
})

test('drag clamps, rounds inward and permits empty selections in either direction', () => {
  const size = { width: 200, height: 100 }
  const a = { x: -5, y: 80.8 }
  const b = { x: 170.9, y: 3.1 }
  const expected = { x: 0, y: 4, width: 170, height: 76 }
  assert.deepEqual(dragRegion(a, b, size), expected)
  assert.deepEqual(dragRegion(b, a, size), expected)
  assert.deepEqual(dragRegion(b, { x: 170.3, y: 110 }, size), { x: 171, y: 4, width: 0, height: 96 })
})

function line(frame: Frame, x: number, y: number, length: number, scale = 1) {
  for (let i = 0; i < length; i += 6) {
    paint(frame, { x: (x + i) * scale, y: y * scale, width: 2 * scale, height: 10 * scale }, [20, 20, 20])
  }
}

test('plain paragraphs include ragged lines but stop at separate paragraphs and columns', () => {
  for (const scale of [1, 2]) {
    const frame = blank(800 * scale, 400 * scale)
    for (const [y, length] of [
      [48, 150],
      [80, 240],
      [98, 300],
      [116, 96],
      [150, 180],
    ]) {
      line(frame, 50, y, length, scale)
      line(frame, 380, y, 120, scale)
    }
    for (const [x, y] of [
      [327, 101],
      [55, 120],
      [120, 94],
    ]) {
      assert.deepEqual(pointRegion(frame, { x: x * scale, y: y * scale }, scale), {
        x: 46 * scale,
        y: 76 * scale,
        width: 304 * scale,
        height: 54 * scale,
      })
    }
  }
})

test('author and message stay together while a separate single heading stands alone', () => {
  const frame = blank(800, 400)
  line(frame, 60, 50, 60)
  line(frame, 60, 68, 198)
  line(frame, 60, 108, 48)
  assert.deepEqual(pointRegion(frame, { x: 239, y: 73 }, 1), { x: 56, y: 46, width: 202, height: 36 })
  assert.deepEqual(pointRegion(frame, { x: 74, y: 112 }, 1), { x: 56, y: 104, width: 52, height: 18 })
  assert.deepEqual(pointRegion(frame, { x: 200, y: 90 }, 1), { x: 110, y: 54, width: 180, height: 72 })
})
