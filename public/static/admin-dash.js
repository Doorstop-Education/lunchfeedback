import { api, h, fmtDate } from './common.js';

export async function dashboardView(me, days = 28) {
  const [data, cov] = await Promise.all([api(`/api/stats?days=${days}`), api('/api/menu/coverage')]);
  const root = h('div');
  const rerender = async (d) => { const fresh = await dashboardView(me, d); root.replaceWith(fresh); };
  const s = data.summary;
  const sel = h('select', { id: 'days', onchange: (e) => rerender(Number(e.target.value)) },
    [14, 28, 60, 90, 180].map((d) => h('option', { value: d, selected: d === days }, `Last ${d} days`)));
  const detail = h('div', { 'aria-live': 'polite' });
  // Gentle heads-up when students would find nothing to rate soon (or today).
  let noticeText = null;
  if (cov.todayIsSchoolDay && !cov.todayHasMenu) noticeText = 'No menu is posted for today, so students have nothing to rate.';
  else if (cov.daysLeft < 3 && cov.lastDate) noticeText = `The menu runs out on ${fmtDate(cov.lastDate, { weekday: 'long', month: 'short', day: 'numeric' })}: ${cov.daysLeft} school day${cov.daysLeft === 1 ? '' : 's'} left.`;
  else if (!cov.lastDate && !cov.todayIsSchoolDay && cov.daysLeft === 0) noticeText = 'There is no upcoming menu.';
  const notice = noticeText ? h('p', { class: 'notice', role: 'status' }, noticeText, ' ', h('a', { href: '#/menu' }, 'Upload the next menu')) : '';

  root.append(
    h('h1', {}, 'Dashboard'),
    notice,
    h('div', { class: 'row' }, h('label', { for: 'days', class: 'sr' }, 'Date range'), sel,
      h('a', { class: 'btn', href: `/api/export.csv?days=${days}`, download: '' }, 'Export CSV')),
    h('div', { class: 'tiles' },
      tile('Average rating', s.avg === null ? '-' : `${s.avg} / 5`), tile('Ratings', s.ratings), tile("Didn't eat it", s.didnt_eat), tile('Comments', s.comments)),
    data.summary.ratings === 0 ? h('p', { class: 'notice' }, 'No feedback yet in this range. Share the flyer with students.') : '',
    h('h2', {}, 'Weekly trend'),
    data.weeks.length ? h('table', {}, h('caption', { class: 'sr' }, 'Average rating by week'),
      h('thead', {}, h('tr', {}, h('th', {}, 'Week of'), h('th', {}, 'Avg'), h('th', {}, 'Ratings'), h('th', {}, ''))),
      h('tbody', {}, data.weeks.map((w) => h('tr', {}, h('td', {}, fmtDate(w.week)), h('td', {}, w.avg ?? '-'), h('td', {}, w.ratings),
        h('td', {}, w.avg === null ? '' : h('meter', { min: 0, max: 5, value: w.avg, 'aria-label': `Average ${w.avg} out of 5` })))))) : h('p', {}, 'No menus in this range.'),
    h('div', { class: 'cols' },
      h('section', {}, h('h2', {}, 'Most liked'), list(data.items.top, data.items.minRatings)),
      h('section', {}, h('h2', {}, 'Least liked'), list(data.items.bottom, data.items.minRatings))),
    h('h2', {}, 'By day'),
    h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Day', 'Items', 'Ratings', 'Avg', "Didn't eat", ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, [...data.days].reverse().map((d) => h('tr', {}, h('td', {}, fmtDate(d.date)), h('td', {}, d.items), h('td', {}, d.ratings), h('td', {}, d.avg ?? '-'), h('td', {}, d.didnt_eat),
        h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => showDay(d.date, detail) }, 'Items'))))))),
    detail,
    h('h2', {}, 'Recent comments'),
    ...(data.comments.length ? data.comments.map(commentView) : [h('p', {}, 'No comments yet.')]),
    h('p', { class: 'small' }, 'Comments are never shown to other students. Use Hide to remove a comment from this list and from exports. You can unhide it later.'));
  return root;
}

const tile = (label, value) => h('div', { class: 'tile' }, h('span', { class: 'small' }, label), h('b', {}, String(value)));

function list(items, min) {
  if (!items.length) return h('p', { class: 'small' }, `Needs at least ${min} ratings per item.`);
  return h('ol', {}, items.map((i) => h('li', {}, `${i.name} - ${i.avg} (${i.ratings} ratings)`)));
}

async function showDay(date, box) {
  const d = await api(`/api/stats/day?date=${date}`);
  box.replaceChildren(h('h2', {}, `Items on ${fmtDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}`),
    h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Meal', 'Item', 'Avg', 'Ratings', '1-5 split', "Didn't eat"].map((x) => h('th', {}, x)))),
      h('tbody', {}, d.items.map((i) => h('tr', {}, h('td', {}, i.meal), h('td', {}, i.name), h('td', {}, i.avg ?? '-'), h('td', {}, i.ratings), h('td', {}, i.dist.join(' / ')), h('td', {}, i.didnt_eat)))))));
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function commentView(c) {
  const btn = h('button', { class: 'btn small', type: 'button', onclick: async () => {
    await api(`/api/comments/${c.id}/hide`, { method: 'POST', json: { hidden: !c.hidden } });
    c.hidden = c.hidden ? 0 : 1; row.classList.toggle('hidden', !!c.hidden); btn.textContent = c.hidden ? 'Unhide' : 'Hide';
  } }, c.hidden ? 'Unhide' : 'Hide');
  const row = h('div', { class: 'comment' + (c.hidden ? ' hidden' : '') },
    h('p', { class: 'small' }, `${fmtDate(c.date)} - `, c.general ? h('span', { class: 'tag' }, 'General') : c.item, c.didnt_eat ? " (didn't eat)" : c.rating ? ` - ${c.rating}/5` : ''),
    h('p', {}, c.comment), btn);
  return row;
}
