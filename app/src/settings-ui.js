// Settings markup (D124): one card per section, label | control rows, long help folded under
// "More". style.css styles the classes; the helpers only keep every tab's markup the same.

/** A section card. `head`: chips/buttons beside the title; `hid`: an id for the h3 (scroll target). */
export const sec = (id, title, body, { head = '', lead = '', hid = '' } = {}) =>
  `<section class="sec" id="${id}"><header class="sec-head"><h3${hid ? ` id="${hid}"` : ''}>${title}</h3>${head}</header>`
  + `${lead ? `<div class="sec-lead">${lead}</div>` : ''}${body}</section>`;

/** A caption between cards ("You", "Setup"). */
export const group = (title) => `<h4 class="sec-group">${title}</h4>`;

/** Label | control, help under the control. `forId` makes the label a real <label>. */
export const row = (label, ctl, help = '', forId = '') =>
  `<div class="set-row">${forId ? `<label class="set-label" for="${forId}">${label}</label>` : `<span class="set-label">${label}</span>`}`
  + `<div class="set-ctl">${ctl}</div>${help ? `<div class="set-help">${help}</div>` : ''}</div>`;

/** A checkbox (or a lone button) row: the control carries its own text, so no label column. */
export const check = (ctl, help = '') =>
  `<div class="set-row check"><div class="set-ctl">${ctl}</div>${help ? `<div class="set-help">${help}</div>` : ''}</div>`;

export const wide = (html) => `<div class="set-wide">${html}</div>`;

/** Folded detail; the id lets keepOpen() keep it open across re-renders. */
export const more = (id, html) => ` <details class="more" id="${id}"><summary>More</summary>${html}</details>`;

const attr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A status chip. `text` is HTML; `tip` is plain text (escaped here). */
export const chip = (kind, text, tip = '') => `<span class="chip ${kind}"${tip ? ` data-tip="${attr(tip)}"` : ''}>${text}</span>`;

/** Redraw `el` with `draw()`, reopening the <details> that were open: Settings re-renders
 *  several times right after it opens (each status check), which would snap them shut. */
export function keepOpen(el, draw) {
  const open = [...el.querySelectorAll('details[id][open]')].map((d) => d.id);
  draw();
  for (const id of open) el.querySelector(`#${CSS.escape(id)}`)?.setAttribute('open', '');
}

/** Redraw `el`, keeping `.sbody`'s scroll when `key` (the tab) is unchanged: the status checks
 *  that land after Settings opens would otherwise throw the reader (or editHierarchy) back to the top. */
export function keepScroll(el, key, draw) {
  const top = el.dataset.scrollKey === key ? el.querySelector('.sbody')?.scrollTop ?? 0 : 0;
  draw();
  el.dataset.scrollKey = key;
  const body = el.querySelector('.sbody');
  if (body && top) body.scrollTop = top;
}
