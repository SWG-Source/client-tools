import { bindViewControls } from './mesh-view.mjs';

const clamp = (x, low, high) => Math.min(high, Math.max(low, x));

// The two sources share a scale, size and camera. Keep the files intact.
// The divider only changes which side of each image is visible.
export async function createComparison(canvas, item, { load, signal, onReset }) {
  const controller = new AbortController();
  const active = controller.signal;
  const images = [];
  let observer, pending = 0, scale = 1, dx = 0, dy = 0, split = .5;
  function dispose() {
    if (active.aborted) return;
    controller.abort();
    signal.removeEventListener('abort', dispose);
    observer?.disconnect();
    cancelAnimationFrame(pending);
    for (const image of images) image?.close();
    images.length = 0;
    canvas.width = canvas.height = 1;
  }
  signal.throwIfAborted();
  signal.addEventListener('abort', dispose, { once: true });

  async function decode(file, index) {
    const bytes = await load(file, active);
    active.throwIfAborted();
    const image = await createImageBitmap(new Blob([bytes], {
      type: item.kind === 'scene' ? 'image/jpeg' : 'image/webp'
    }));
    if (active.aborted) { image.close(); active.throwIfAborted(); }
    images[index] = image;
  }

  try {
    await Promise.all([decode(item.original, 0), decode(item.hd, 1)]);
    active.throwIfAborted();
    const [base, hd] = images;
    const [x, y, w, h] = item.frame || [0, 0, hd.width, hd.height];
    let aligned = true;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw Error('This device cannot show the comparison.');
    function draw() {
      pending = 0;
      if (active.aborted || !canvas.clientWidth || !canvas.clientHeight) return;
      const dpr = Math.min(devicePixelRatio || 1, 2, Math.sqrt(4_500_000 / (canvas.clientWidth * canvas.clientHeight)));
      const width = Math.round(canvas.clientWidth * dpr), height = Math.round(canvas.clientHeight * dpr);
      if (width !== canvas.width || height !== canvas.height) {
        canvas.width = width;
        canvas.height = height;
      }
      const fit = Math.min(width / w, height / h) * scale;
      const ww = w * fit, hh = h * fit;
      const mx = Math.max(0, (ww - width) / 2), my = Math.max(0, (hh - height) / 2);
      dx = clamp(dx, -mx / width, mx / width);
      dy = clamp(dy, -my / height, my / height);
      const a = (width - ww) / 2 + dx * width, b = (height - hh) / 2 + dy * height;
      const edge = Math.round(width * split);
      ctx.fillStyle = '#080705';
      ctx.fillRect(0, 0, width, height);
      const paint = (image, start, span) => {
        if (!span) return;
        const rel = image.width / hd.width;
        ctx.save();
        ctx.beginPath();
        ctx.rect(start, 0, span, height);
        ctx.clip();
        const offset = aligned && image === hd ? item.hdOffsetY || 0 : 0;
        ctx.drawImage(image, x * rel, y * rel + offset, w * rel, h * rel, a, b, ww, hh);
        ctx.restore();
      };
      paint(base, 0, edge);
      paint(hd, edge, width - edge);
    }
    function refresh() {
      if (!active.aborted && !pending) pending = requestAnimationFrame(draw);
    }
    function pan(a, b) {
      if (canvas.clientWidth && canvas.clientHeight) {
        dx += a / canvas.clientWidth;
        dy += b / canvas.clientHeight;
        refresh();
      }
    }
    function zoom(factor, px = 0, py = 0) {
      const next = clamp(scale * factor, 1, 8), ratio = next / scale;
      dx = dx * ratio + px / 2 * (1 - ratio);
      dy = dy * ratio - py / 2 * (1 - ratio);
      scale = next;
      refresh();
    }
    function reset() {
      dx = dy = 0;
      scale = 1;
      onReset();
      refresh();
    }
    observer = new ResizeObserver(refresh);
    observer.observe(canvas);
    bindViewControls(canvas, active, { pan, rotate: pan, zoom, reset });
    refresh();
    return {
      dispose, zoom, reset,
      setAligned(value) { aligned = value; refresh(); },
      setSplit(value) { split = clamp(value, 0, 1); refresh(); },
      sizes: [base, hd].map(image => ({ width: image.width, height: image.height }))
    };
  } catch (e) {
    dispose();
    throw e;
  }
}
