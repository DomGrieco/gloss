// Read mono frames without sending microphone audio to the speakers.
class GlossInput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buf = new Float32Array(2048)
    this.index = 0
    this.closed = false
    this.port.onmessage = () => {
      if (this.index) this.port.postMessage(this.buf.slice(0, this.index))
      this.closed = true
      this.port.postMessage(null)
    }
  }
  process(inputs) {
    if (this.closed) return false
    const input = inputs[0]?.[0]
    if (input) {
      for (let i = 0; i < input.length; i++) {
        this.buf[this.index++] = input[i]
        if (this.index === this.buf.length) {
          this.port.postMessage(this.buf, [this.buf.buffer])
          this.buf = new Float32Array(2048)
          this.index = 0
        }
      }
    }
    return true
  }
}
registerProcessor('gloss-input', GlossInput)
