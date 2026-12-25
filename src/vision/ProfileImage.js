/** Finds the player name in the game's profile window. Works on RGBA pixels and has no dependencies. */
export const panelWidth = 950;

const isPanel = (data, i) => (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240)
  || (Math.abs(data[i] - 68) < 16 && Math.abs(data[i + 1] - 74) < 16 && Math.abs(data[i + 2] - 96) < 18);

/** The window's left margin is the longest uninterrupted light or slate column. */
export function locatePanel({ data, width, height }) {
  const panelAt = (x, y) => isPanel(data, (y * width + x) * 4);
  let best = { length: 0 };
  for (let percent = 1; percent <= 50; percent++) {
    const x = Math.round(width * percent / 100);
    let start = -1;
    for (let y = 0; y <= height; y++) {
      const inside = y < height && panelAt(x, y);
      if (inside && start < 0) start = y;
      if (!inside && start >= 0) {
        if (y - start > best.length) best = { x, top: start, length: y - start };
        start = -1;
      }
    }
  }
  if (!best.length) return null;
  const row = best.top + Math.max(2, Math.round(best.length * 0.008));
  if (row >= height || !panelAt(best.x, row)) return null;
  let left = best.x;
  let right = best.x;
  while (left > 0 && panelAt(left - 1, row)) left--;
  while (right < width - 1 && panelAt(right + 1, row)) right++;
  const size = right - left + 1;
  if (size < width * 0.3 || size < 200 || best.length < size * 0.6) return null;
  return { left, top: best.top, width: size, height: best.length };
}

/** A strip of grass closes the battle scene in every profile; other light windows do not have it. */
export function hasBattleScene({ data, width, height }, panel) {
  // A cropped window is narrower than the real one, which moves the strip relative to its width.
  for (let share = 0.5; share <= 0.62; share += 0.01) {
    const y = Math.round(panel.top + panel.width * share);
    if (y >= height) return false;
    let green = 0;
    let total = 0;
    for (let x = Math.round(panel.left + panel.width * 0.1); x < panel.left + panel.width * 0.9; x += 2, total++) {
      const i = (y * width + x) * 4;
      if (data[i + 1] > 130 && data[i + 1] > data[i] + 30 && data[i + 1] > data[i + 2] + 40) green++;
    }
    if (green > total * 0.6) return true;
  }
  return false;
}

export const nameArea = panel => ({
  left: panel.left + panel.width * 0.203, top: panel.top + panel.width * 0.038,
  width: panel.width * 0.5, height: panel.width * 0.062,
});

/** Keeps the white letters only: drops the background and everything from the first coloured badge. */
export function nameLetters({ data, width, height }) {
  const size = width * height;
  const near = i => Math.abs(data[i * 4] - data[0]) < 28 && Math.abs(data[i * 4 + 1] - data[1]) < 28 && Math.abs(data[i * 4 + 2] - data[2]) < 28;
  const white = i => Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) > 165;
  const background = new Uint8Array(size);
  const queue = [];
  for (let x = 0; x < width; x++) queue.push(x, size - width + x);
  for (let y = 0; y < height; y++) queue.push(y * width, y * width + width - 1);
  const neighbours = i => [i % width ? i - 1 : -1, (i + 1) % width ? i + 1 : -1, i - width, i + width < size ? i + width : -1];
  while (queue.length) {
    const i = queue.pop();
    if (background[i] || !near(i)) continue;
    background[i] = 1;
    for (const next of neighbours(i)) if (next >= 0) queue.push(next);
  }
  let cut = width;
  for (let x = 0; x < width && cut === width; x++) {
    let coloured = 0;
    for (let y = 0; y < height; y++) {
      const i = y * width + x;
      const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
      if (!background[i] && !near(i) && Math.max(r, g, b) - Math.min(r, g, b) > 50) coloured++;
    }
    if (coloured >= 2) cut = x;
  }
  const letters = new Uint8Array(size).fill(255);
  const seen = new Uint8Array(size);
  let found = false;
  for (let first = 0; first < size; first++) {
    if (seen[first] || background[first] || !white(first)) continue;
    const shape = [first];
    seen[first] = 1;
    let right = 0;
    for (const i of shape) {
      right = Math.max(right, i % width);
      for (const next of neighbours(i)) {
        if (next >= 0 && !seen[next] && !background[next] && white(next)) { seen[next] = 1; shape.push(next); }
      }
    }
    // Hairlines between outlines have no interior; the row below the name can show at the bottom edge.
    const members = new Set(shape);
    const interior = shape.filter(i => neighbours(i).every(next => members.has(next))).length;
    if (right >= cut - 2 || shape.length <= 12 || interior < shape.length * 0.25 || first >= width * Math.floor(height * 0.8)) continue;
    found = true;
    for (const i of shape) letters[i] = 0;
  }
  return found ? { data: letters, width, height, cut } : null;
}

/** Binary PGM with a white margin, a format the OCR engine opens without a decoder of ours. */
export function letterImage({ data, width, height, cut }, margin = 20) {
  const outWidth = cut + margin * 2;
  const outHeight = height + margin * 2;
  const pixels = Buffer.alloc(outWidth * outHeight, 255);
  for (let y = 0; y < height; y++) pixels.set(data.subarray(y * width, y * width + cut), (y + margin) * outWidth + margin);
  return Buffer.concat([Buffer.from(`P5\n${outWidth} ${outHeight}\n255\n`), pixels]);
}
