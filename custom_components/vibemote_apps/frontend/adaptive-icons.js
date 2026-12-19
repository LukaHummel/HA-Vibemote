// Sample an opaque, nearly uniform perimeter before looking for the same
// background in the enclosed spaces of lettering (counters).
function perimeter(width, height) {
  const edge = [];
  for (let x = 0; x < width; x++) edge.push(x, width * (height - 1) + x);
  for (let y = 1; y < height - 1; y++) edge.push(y * width, (y + 1) * width - 1);
  return edge;
}

function clearBackground({ data, width, height }, edge) {
  const size = width * height;
  // Existing transparency may itself form the logo (a cutout).
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return false;
  }
  const median = channel => {
    const values = edge.map(pixel => data[pixel * 4 + channel]);
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  };
  const red = median(0), green = median(1), blue = median(2);
  function matches(pixel, tolerance = 10) {
    const i = pixel * 4;
    return Math.abs(data[i] - red) <= tolerance &&
      Math.abs(data[i + 1] - green) <= tolerance && Math.abs(data[i + 2] - blue) <= tolerance;
  }
  if (edge.filter(pixel => matches(pixel)).length < edge.length * 0.95) return false;

  // Keep the accepted regions in the queue for the antialiasing pass.
  const queue = new Uint32Array(size);
  const visited = new Uint8Array(size);
  let count = 0;
  function flood(visit, start = 0) {
    for (let i = start; i < count; i++) {
      const pixel = queue[i];
      if (pixel % width !== 0) visit(pixel - 1);
      if (pixel % width !== width - 1) visit(pixel + 1);
      if (pixel >= width) visit(pixel - width);
      if (pixel < size - width) visit(pixel + width);
    }
  }
  function collect(pixel) {
    if (visited[pixel] || !matches(pixel)) return;
    visited[pixel] = 1;
    queue[count++] = pixel;
  }
  edge.forEach(collect);
  flood(collect);
  // Reject narrow frames and blank or nearly blank results.
  if (count < size * 0.12 || count > size * 0.98) return false;

  // Require a close color match inside each counter. Limit each region
  // relative to the logo footprint so extra banner padding doesn't cause
  // large, intentional details to disappear.
  const maxCounterArea = (size - count) * 0.1;
  for (let pixel = 0; pixel < size; pixel++) {
    if (visited[pixel] || !matches(pixel, 2)) continue;
    const start = count;
    collect(pixel);
    flood(collect, start);
    if (count - start > maxCounterArea) count = start;
  }
  for (let i = 0; i < count; i++) data[queue[i] * 4 + 3] = 0;

  // Continue only through antialiased pixels, including narrow corners
  // several pixels deep. Solid strokes still protect enclosed details.
  flood(pixel => {
    if (data[pixel * 4 + 3] !== 255 || matches(pixel)) return;
    if (restoreEdgeAlpha(data, pixel, width, height, red, green, blue)) {
      queue[count++] = pixel;
    }
  });
  // Lossy TV artwork can leave a fringe of almost-background pixels.
  // Contrast correction would amplify them into bright speckles.
  let visible = 0, fringe = 0;
  for (let pixel = 0; pixel < size; pixel++) {
    if (!data[pixel * 4 + 3]) continue;
    visible++;
    if (matches(pixel, 50) && !matches(pixel)) fringe++;
  }
  if (fringe <= visible * 0.01) return true;
  return recoverCompressedLogo(data, red, green, blue);
}

// Chroma subsampling smears color beyond the actual outline. For simple
// two-tone art the brightness channel still describes coverage. Keep the
// original bitmap if the colors don't support a single foreground ink.
function recoverCompressedLogo(data, red, green, blue) {
  const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const base = luma(red, green, blue);
  const delta = i => luma(data[i], data[i + 1], data[i + 2]) - base;
  let peak = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] && Math.abs(delta(i)) > Math.abs(peak)) peak = delta(i);
  }
  if (Math.abs(peak) < 80) return false;
  let r = 0, g = 0, b = 0, samples = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3] || delta(i) / peak < 0.84) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    samples++;
  }
  if (samples < data.length / 400) return false;
  r /= samples;
  g /= samples;
  b /= samples;
  const range = luma(r, g, b) - base;
  let inconsistent = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const alpha = Math.min(1, Math.max(0, delta(i) / range));
    if (Math.abs(data[i] - red - alpha * (r - red)) > 65 ||
        Math.abs(data[i + 1] - green - alpha * (g - green)) > 65 ||
        Math.abs(data[i + 2] - blue - alpha * (b - blue)) > 65) inconsistent++;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] *= alpha < 0.08 ? 0 : alpha;
  }
  return inconsistent < samples * 0.1;
}

// An antialiased pixel is a blend of the old background and the logo.
// Estimate its opacity by projecting its color onto the line between the
// background and a nearby foreground color. Require agreement in all channels.
function restoreEdgeAlpha(data, pixel, width, height, red, green, blue) {
  const x = pixel % width, y = Math.floor(pixel / width);
  const i = pixel * 4;
  const r = data[i] - red, g = data[i + 1] - green, b = data[i + 2] - blue;
  let bestContrast = 0;
  for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
    for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
      const j = (row * width + col) * 4;
      if (i === j || !data[j + 3]) continue;
      const dr = data[j] - red, dg = data[j + 1] - green, db = data[j + 2] - blue;
      const contrast = dr * dr + dg * dg + db * db;
      if (contrast <= bestContrast) continue;
      const alpha = (r * dr + g * dg + b * db) / contrast;
      if (alpha <= 0 || alpha >= 0.98 || Math.abs(r - alpha * dr) > 4 ||
          Math.abs(g - alpha * dg) > 4 || Math.abs(b - alpha * db) > 4) continue;
      bestContrast = contrast;
      data[i] = data[j];
      data[i + 1] = data[j + 1];
      data[i + 2] = data[j + 2];
      data[i + 3] = 255 * alpha;
    }
  }
  return bestContrast > 0;
}

const linear = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function luminance(r, g, b) {
  return 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b];
}

export function remoteLuminance(button) {
  const remote = button?.closest('.remote-body, .shield-remote-body, .roku-remote-body, .chromecast-remote-body, .apple-remote-body');
  if (!remote) return;
  const style = getComputedStyle(remote);
  // Approximate the built-in gradient skins by their average stop luminance.
  const background = style.backgroundImage === 'none' ? style.backgroundColor : style.backgroundImage;
  const stops = [...background.matchAll(/rgb\((\d+), (\d+), (\d+)\)/g)];
  if (!stops.length) return;
  return stops.reduce((sum, [, r, g, b]) => sum + luminance(r, g, b), 0) / stops.length;
}

function improveContrast({ data }, background) {
  const colors = new Map();
  const light = (background + 0.05) * 3 - 0.05;
  const dark = (background + 0.05) / 3 - 0.05;
  // Mix toward the more contrasting extreme, retaining as much color as possible.
  const brighten = 1.05 / (background + 0.05) > (background + 0.05) / 0.05;
  let changed = false;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const value = luminance(r, g, b);
    if (value >= light || value <= dark) continue;
    const key = (r << 16) | (g << 8) | b;
    if (!colors.has(key)) {
      // Increase brightness at the original hue and saturation first.
      // Mix in white only once the strongest channel is fully bright.
      const peak = Math.max(r, g, b);
      let low = 0, high = brighten ? 512 : 256;
      function mix(c, amount) {
        if (!brighten) return Math.round(c * (1 - amount / 256));
        const full = peak ? c * 255 / peak : 0;
        return Math.round(amount <= 256 ? c + (full - c) * amount / 256
          : full + (255 - full) * (amount - 256) / 256);
      }
      while (high - low > 1) {
        const mid = (low + high) / 2;
        const result = luminance(mix(r, mid), mix(g, mid), mix(b, mid));
        if (result >= light || result <= dark) high = mid;
        else low = mid;
      }
      colors.set(key, [mix(r, high), mix(g, high), mix(b, high)]);
    }
    data.set(colors.get(key), i);
    changed = true;
  }
  return changed;
}

export function drawAdaptiveIcon(image, canvas, background) {
  // Bound both the pixel work and backing store for large TV banners.
  const scale = Math.min(1, 384 / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.round(image.naturalWidth * scale);
  const height = Math.round(image.naturalHeight * scale);
  if (width < 3 || height < 3) return false;
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    const edge = perimeter(width, height);
    const transparent = edge.every(pixel => pixels.data[pixel * 4 + 3] === 0);
    const cleared = clearBackground(pixels, edge);
    // An already transparent perimeter also exposes the skin. A cutout
    // inside an opaque banner doesn't, so leave that artwork alone.
    if (!cleared && (background === undefined || !transparent)) return false;
    if (background !== undefined && !improveContrast(pixels, background) && !cleared) return false;
    context.putImageData(pixels, 0, 0);
    return true;
  } catch {
    // Cross-origin artwork may display normally but forbid pixel access.
    return false;
  }
}
