// Sideways scrolling: fingers use the browser's own; this adds dragging with a mouse and a fade where more is hidden.
export const boxes = '.sheet,.map,.preview,.picker,.chips,nav';
export function hint() { for (const el of document.querySelectorAll(boxes)) el.classList.toggle('morex', el.scrollWidth - el.clientWidth - el.scrollLeft > 2); }
let drag = null, moved = false;
addEventListener('pointerdown', e => { moved = false; const el = e.pointerType === 'mouse' && e.button === 0 && e.target.closest?.(boxes); drag = el && el.scrollWidth > el.clientWidth + 2 && !e.target.closest('input,select,textarea') ? { el, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop } : null; });
addEventListener('pointermove', e => { if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (!moved && Math.hypot(dx, dy) < 6) return; moved = true; drag.el.scrollLeft = drag.left - dx; drag.el.scrollTop = drag.top - dy; e.preventDefault(); });
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { drag = null; });
// A drag must not end as a click on the row under the pointer.
addEventListener('click', e => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
addEventListener('dragstart', e => { if (drag) e.preventDefault(); });
addEventListener('scroll', hint, true); addEventListener('resize', hint);
new MutationObserver(hint).observe(document.body, { childList: true, subtree: true });
