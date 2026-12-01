import QRCode from 'qrcode';
import { escapeHtml } from './http.js';
import { faceSvg } from '../public/static/faces.js';

/** Build an SVG path ("M x y h1v1h-1z ...") for the QR modules, plus the size in modules. */
export function qrPath(text, margin = 4) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, d = qr.modules.data;
  let path = '';
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!d[y * n + x]) { x++; continue; }
      let run = 1;
      while (x + run < n && d[y * n + x + run]) run++;
      path += `M${x + margin} ${y + margin}h${run}v1h-${run}z`;
      x += run;
    }
  }
  return { path, size: n + margin * 2 };
}

export function qrSvg(text, { className = '', label = 'QR code' } = {}) {
  const { path, size } = qrPath(text);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeHtml(label)}" class="${className}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

export const ACCENT = '#1d5fd6';
export const displayUrl = (url) => url.replace(/^https?:\/\//, '');


const miniFaces = () => `<span class="mini" aria-hidden="true">${[1, 2, 3, 4, 5].map((n) => faceSvg(n, { size: 32 })).join('')}</span>`;
const stepsList = () => `<ol class="steps"><li><b>1</b><span>Scan with your camera</span></li><li><b>2</b><span>Tap a face</span>${miniFaces()}</li><li><b>3</b><span>Done</span></li></ol>`;
const metaLine = () => '<p class="meta"><strong>Takes 10 seconds</strong><span aria-hidden="true"> &middot; </span><strong>Anonymous</strong></p>';
export const HEADLINE = "Rate today's lunch";
export const BENEFIT = 'The kitchen reads every rating.';

function panel({ school, url, half = false }) {
  const shown = displayUrl(url);
  const qr = `<div class="qrcard">${qrSvg(url, { label: 'QR code linking to ' + shown })}</div>`;
  const urlP = `<p class="url${shown.length > 30 ? ' long' : ''}">${escapeHtml(shown)}</p>`;
  if (half) {
    return `<section class="half">
  <div class="half-text"><p class="school">${escapeHtml(school.name)}</p><h1>${HEADLINE}</h1><p class="sub">${BENEFIT}</p><span class="mini" aria-hidden="true">${[1, 2, 3, 4, 5].map((n) => faceSvg(n, { size: 34 })).join('')}</span>${metaLine()}</div>
  <div class="half-qr">${qr}<p class="scan">Scan with your phone camera</p>${urlP}</div>
</section>`;
  }
  return `<header class="field"><p class="school">${escapeHtml(school.name)}</p><h1>${HEADLINE}</h1><p class="sub">${BENEFIT}</p></header>
<section class="body"><div class="hero">${qr}</div>${urlP}${stepsList()}${metaLine()}</section>`;
}

export function flyerHtml({ school, url, size, layout = 'full' }) {
  const sz = size === 'a4' ? 'a4' : 'letter';
  const two = layout === '2up';
  const q = (l) => `?size=${sz}${l === '2up' ? '&amp;layout=2up' : ''}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flyer - ${escapeHtml(school.name)}</title>
<link rel="stylesheet" href="/static/flyer.css"><link rel="stylesheet" href="/static/flyer-${sz}.css">
<meta name="robots" content="noindex"></head>
<body>
<nav class="noprint" aria-label="Flyer options">
  <a href="?size=letter${two ? '&amp;layout=2up' : ''}"${sz === 'letter' ? ' aria-current="page"' : ''}>US Letter</a>
  <a href="?size=a4${two ? '&amp;layout=2up' : ''}"${sz === 'a4' ? ' aria-current="page"' : ''}>A4</a>
  <span class="sep" aria-hidden="true"></span>
  <a href="${q('full')}"${!two ? ' aria-current="true"' : ''}>One per page</a>
  <a href="${q('2up')}"${two ? ' aria-current="true"' : ''}>Two per page</a>
  <span class="sep" aria-hidden="true"></span>
  <a href="flyer.svg?size=${sz}&amp;download=1" download>Download SVG</a>
  <button type="button" id="print">Print</button>
</nav>
<main class="sheet${two ? ' two' : ''}">
${two ? `${panel({ school, url, half: true })}<div class="cut" aria-hidden="true"><span>Cut here</span></div>${panel({ school, url, half: true })}` : panel({ school, url })}
</main>
<script type="module" src="/static/flyer.js"></script>
</body></html>`;
}

function wrap(text, max) {
  const lines = []; let cur = '';
  for (const w of text.split(/\s+/)) {
    if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

export function flyerSvg({ school, url, size }) {
  const [W, H] = size === 'a4' ? [794, 1123] : [816, 1056];
  const extra = H - 1056;
  const { path, size: n } = qrPath(url);
  const F = 'Geist, "Helvetica Neue", Helvetica, Arial, sans-serif';
  const name = wrap(school.name, 40)[0];
  const q = 384, pad = 16, card = q + pad * 2, cardX = (W - card) / 2, cardY = 372;
  const bandH = cardY + 144;
  const shown = displayUrl(url);
  const urlSize = Math.min(36, Math.floor((W - 80) / (shown.length * 0.58)));
  const urlY = cardY + card + 54 + extra * 0.25, stepsY = urlY + 54 + extra * 0.2, metaY = stepsY + 128 + extra * 0.3;
  const labels = ['Scan with your camera', 'Tap a face', 'Done'];
  const stepsSvg = labels.map((l, i) => {
    const x = W / 2 + (i - 1) * 250;
    return `<circle cx="${x}" cy="${stepsY}" r="16" fill="none" stroke="#0b0d10" stroke-width="2"/><text x="${x}" y="${stepsY + 6}" font-size="17" font-weight="500" text-anchor="middle" fill="#0b0d10">${i + 1}</text><text x="${x}" y="${stepsY + 46}" font-size="19" text-anchor="middle" fill="#0b0d10">${l}</text>`;
  }).join('');
  const mini = [1, 2, 3, 4, 5].map((lv, i) => `<g transform="translate(${W / 2 - 85 + i * 36} ${stepsY + 58})">${faceSvg(lv, { size: 32 })}</g>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family='${F}'>
<title>${escapeHtml(school.name)} lunch feedback flyer: Rate today's lunch</title>
<rect width="${W}" height="${H}" fill="#fff"/>
<rect width="${W}" height="${bandH}" fill="${ACCENT}"/>
<text x="${W / 2}" y="76" font-size="21" font-weight="500" text-anchor="middle" fill="#fff">${escapeHtml(name)}</text>
<text x="${W / 2}" y="190" font-size="100" letter-spacing="-4" text-anchor="middle" fill="#fff">Rate today's</text>
<text x="${W / 2}" y="288" font-size="100" letter-spacing="-4" text-anchor="middle" fill="#fff">lunch</text>
<text x="${W / 2}" y="338" font-size="26" text-anchor="middle" fill="#fff">${BENEFIT}</text>
<rect x="${cardX}" y="${cardY}" width="${card}" height="${card}" rx="26" fill="#fff" stroke="#0b0d10" stroke-width="2"/>
<g transform="translate(${cardX + pad} ${cardY + pad}) scale(${q / n})"><rect width="${n}" height="${n}" fill="#fff"/><path d="${path}" fill="#000" shape-rendering="crispEdges"/></g>
<text x="${W / 2}" y="${urlY}" font-size="${urlSize}" font-weight="500" text-anchor="middle" fill="#0b0d10">${escapeHtml(shown)}</text>
${stepsSvg}${mini}
<text x="${W / 2}" y="${metaY}" font-size="19" font-weight="500" text-anchor="middle" fill="#0b0d10">Takes 10 seconds · Anonymous</text>
</svg>
`;
}
