// The profit curve, drawn as SVG markup. The dashboard imports this in the
// browser and the public record page imports it on the server, so both draw
// the same chart. Only numbers reach the markup, plus a label that is escaped.

const W = 1000;
const MINUS = '\u2212';
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ESC[char]);
const num = (n) => String(Math.round(n * 10) / 10);
const pct = (n) => `${(Math.round(n * 100) / 100).toFixed(2)}%`;

/** "+54.42U", "−3.10U", and shorter once the numbers are large. */
export function unitsLabel(n, { exact = false } = {}) {
  const size = Math.abs(n);
  const digits = exact ? 2 : size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${n > 0 ? '+' : n < 0 ? MINUS : ''}${size.toFixed(digits)}U`;
}

/** A gridline's value with as many decimals as its spacing needs: "+20U", "+2.5U". */
function tickLabel(value, step) {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return `${value > 0 ? '+' : value < 0 ? MINUS : ''}${Math.abs(value).toFixed(digits)}U`;
}

/** A round gridline spacing: 1, 2 or 5 times a power of ten. */
function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

/**
 * @param {{ value: number }[]} points cumulative profit, oldest first, starting at 0
 * @param {object} [options]
 * @param {string} [options.id]    prefix for the SVG ids, unique on the page
 * @param {number} [options.height] drawing height in viewBox units
 * @param {number} [options.ticks] about how many gridlines
 * @param {string} [options.label] what the chart shows, for screen readers
 * @returns {string} markup for a `.curve-plot`, or '' with fewer than two points
 */
export function curveSvg(points, { id = 'curve', height = 260, ticks = 4, label = 'Profit over time' } = {}) {
  const values = (points ?? []).map((point) => Number(point?.value)).filter(Number.isFinite);
  if (values.length < 2) return '';
  const key = String(id).replace(/[^\w-]/g, '');

  const top = Math.max(...values);
  const bottom = Math.min(...values);
  let max = Math.max(0, top);
  let min = Math.min(0, bottom);
  const pad = (max - min || 1) * 0.1;
  if (max > 0) max += pad;
  if (min < 0) min -= pad;
  if (max === min) max = min + 1;

  const H = height;
  const x = (i) => (i / (values.length - 1)) * W;
  const y = (v) => ((max - v) / (max - min)) * H;
  const zero = y(0);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${num(x(i))} ${num(y(v))}`).join('');
  const area = `${line}L${W} ${num(zero)}L0 ${num(zero)}Z`;

  const step = niceStep(max - min, ticks);
  const grid = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) {
    if (Math.abs(v) > step / 1000) grid.push(Math.round(v * 1000) / 1000);
  }

  const last = values.length - 1;
  const end = values[last];
  const tone = end > 0 ? 'up' : end < 0 ? 'down' : 'flat';
  const peakAt = values.indexOf(top);
  const lowAt = values.indexOf(bottom);
  // A marker right beside the end dot only clutters it.
  const apart = (i) => (last - i) / last > 0.06;
  const at = (i, v) => `left:${pct((x(i) / W) * 100)};top:${pct((y(v) / H) * 100)}`;

  const summary = [`ends at ${unitsLabel(end, { exact: true })}`];
  if (top > 0) summary.push(`peak ${unitsLabel(top, { exact: true })}`);
  if (bottom < 0) summary.push(`low ${unitsLabel(bottom, { exact: true })}`);
  summary.push(`over ${last} graded ${last === 1 ? 'pick' : 'picks'}`);

  const gradient = (name, color, from, to) => `<linearGradient id="${key}-${name}" gradientUnits="userSpaceOnUse" x1="0" y1="${num(from)}" x2="0" y2="${num(to)}">`
    + `<stop offset="0" stop-color="${color}" stop-opacity=".34"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>`;
  const layer = (name, clipY, clipH) => `<g clip-path="url(#${key}-clip-${name})"><path d="${area}" fill="url(#${key}-fill-${name})"/>`
    + `<path class="curve-line ${name}" d="${line}" vector-effect="non-scaling-stroke"/></g>`
    + `<clipPath id="${key}-clip-${name}"><rect x="-10" y="${num(clipY)}" width="${W + 20}" height="${num(Math.max(0, clipH))}"/></clipPath>`;

  const layers = [];
  if (top > 0) layers.push(layer('up', -10, zero + 10));
  if (bottom < 0) layers.push(layer('down', zero, H - zero + 10));
  if (!layers.length) layers.push(`<path class="curve-line flat" d="${line}" vector-effect="non-scaling-stroke"/>`);

  const marks = [];
  if (top > 0 && peakAt !== last && apart(peakAt)) marks.push(`<span class="curve-mark peak" style="${at(peakAt, top)}"><b>Peak ${unitsLabel(top)}</b></span>`);
  if (bottom < 0 && lowAt !== last && apart(lowAt)) marks.push(`<span class="curve-mark low" style="${at(lowAt, bottom)}"><b>Low ${unitsLabel(bottom)}</b></span>`);
  marks.push(`<span class="curve-mark end ${tone}" style="${at(last, end)}"></span>`);

  return `<div class="curve-plot" role="img" aria-label="${esc(`${label}: ${summary.join(', ')}`)}">`
    + `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true" focusable="false">`
    + `<defs>${gradient('fill-up', '#3ddc84', 0, zero)}${gradient('fill-down', '#ff5a5f', H, zero)}</defs>`
    + grid.map((v) => `<line class="curve-grid" x1="0" x2="${W}" y1="${num(y(v))}" y2="${num(y(v))}" vector-effect="non-scaling-stroke"/>`).join('')
    + `<line class="curve-zero" x1="0" x2="${W}" y1="${num(zero)}" y2="${num(zero)}" vector-effect="non-scaling-stroke"/>`
    + layers.join('')
    + '</svg>'
    + grid.map((v) => `<span class="curve-tick" style="top:${pct((y(v) / H) * 100)}">${tickLabel(v, step)}</span>`).join('')
    + `<span class="curve-tick zero" style="top:${pct((zero / H) * 100)}">0</span>`
    + marks.join('')
    + '</div>';
}
