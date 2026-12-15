/**
 * Touch-friendly HTML5 Canvas Scratchpad for solving math, drawing diagrams,
 * and optionally saving a visual memory note ("recuerdo de dibujo") onto a flashcard.
 */

export class SketchPad {
  constructor(canvasEl) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.color = '#84cc16';
    this.lineWidth = 3;
    this.drawing = false;
    this.history = [];
    this.bound = false;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
  }

  bind() {
    if (this.bound) return;
    this.bound = true;

    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      this.saveSnapshot();
      this.drawing = true;
      const { x, y } = getPos(e);
      this.ctx.strokeStyle = this.color;
      this.ctx.lineWidth = this.lineWidth;
      this.ctx.beginPath();
      this.ctx.moveTo(x, y);
      this.ctx.lineTo(x + 0.01, y + 0.01);
      this.ctx.stroke();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.drawing) return;
      const { x, y } = getPos(e);
      this.ctx.lineTo(x, y);
      this.ctx.stroke();
    });

    const stop = () => {
      if (!this.drawing) return;
      this.drawing = false;
      this.ctx.closePath();
    };

    this.canvas.addEventListener('pointerup', stop);
    this.canvas.addEventListener('pointercancel', stop);
  }

  setColor(hex) {
    this.color = hex;
  }

  saveSnapshot() {
    if (this.history.length > 20) this.history.shift();
    this.history.push(this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height));
  }

  undo() {
    if (this.history.length === 0) return;
    const img = this.history.pop();
    this.ctx.putImageData(img, 0, 0);
  }

  clear() {
    this.saveSnapshot();
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.restore();
    this.ctx.beginPath();
  }

  isEmpty() {
    const data = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 0) return false;
    }
    return true;
  }

  loadDataUrl(dataUrl) {
    this.clear();
    this.history = [];
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => {
      const rect = this.canvas.getBoundingClientRect();
      this.ctx.drawImage(img, 0, 0, rect.width, rect.height);
    };
    img.src = dataUrl;
  }

  toDataUrl() {
    if (this.isEmpty()) return '';
    return this.canvas.toDataURL('image/png');
  }
}
