import { escapeHtml } from './http.js';

// Minimal Markdown (headings, bullets, paragraphs, bold, code) for PRIVACY.md. Single-asterisk emphasis is dropped: the brand has no italics.
const inline = (t) => escapeHtml(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>').replace(/\*(.+?)\*/g, '$1');

export function privacyHtml(md) {
  const out = [];
  let list = false;
  const close = () => { if (list) { out.push('</ul>'); list = false; } };
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { close(); continue; }
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) { close(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if ((m = /^[-*]\s+(.*)$/.exec(line))) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    close(); out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacy - Lunch Feedback</title><meta name="description" content="What Lunch Feedback stores and what it does not."><link rel="stylesheet" href="/static/app.css"></head>
<body><main class="wrap prose"><p><a class="brand-link" href="/">Lunch Feedback</a></p>${out.join('\n')}</main>${'<footer class="site-foot">Maintained by <a href="https://doorstopeducation.com">Doorstop Education</a></footer>'}</body></html>`;
}
