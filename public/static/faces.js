// Rating faces 1-5 as inline SVG strings. Shared by the student page, the flyer and the landing page.
// Colours pass 3:1 on white. Faces differ by mouth shape too, so they still read in black and white.
export const RATING_COLORS = ['#c62828', '#d1520b', '#8a6100', '#4d7c0f', '#15803d'];
export const RATING_LABELS = ['Yuck', 'Meh', 'OK', 'Good', 'Great'];
const MOUTH = ['M15 35 Q24 25 33 35', 'M16 34 Q24 29 32 34', 'M16 32 H32', 'M16 29 Q24 35 32 29', 'M14 28 Q24 40 34 28'];

/** level 1-5. filled: solid colour disc with white features (selected state). */
export function faceSvg(level, { filled = false, size = 48, className = '' } = {}) {
  const c = RATING_COLORS[level - 1];
  const ink = filled ? '#fff' : c;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="${size}" height="${size}" color="${c}" class="${className}" aria-hidden="true" focusable="false">`
    + `<circle cx="24" cy="24" r="21" fill="${filled ? c : '#fff'}" stroke="${c}" stroke-width="3"/>`
    + `<circle cx="17" cy="19" r="2.7" fill="${ink}"/><circle cx="31" cy="19" r="2.7" fill="${ink}"/>`
    + `<path d="${MOUTH[level - 1]}" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/></svg>`;
}
