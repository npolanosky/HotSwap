// The phone layout (D24): a list of groups and projects instead of the 3D board. Tapping a
// project opens its kanban board (the project modal), which gets the whole screen; the console
// is a sheet behind a button. Everything else is the normal app, restyled by `body.mobile`.
//
// Used when the screen is narrow, or forced with `?m=1` (off: `?m=0`; remembered).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const base = (name) => name.split('/').pop();
const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());

/** Phone layout on? `?m=1` / `?m=0` decide (and stick); else the screen width. */
export function wantMobile() {
  const q = new URLSearchParams(location.search).get('m');
  if (q === '1' || q === '0') { try { localStorage.setItem('hotswap.mobile', q); } catch { /* private mode */ } }
  const forced = q ?? (() => { try { return localStorage.getItem('hotswap.mobile'); } catch { return null; } })();
  if (forced === '1') return true;
  if (forced === '0') return false;
  return matchMedia('(max-width: 820px)').matches;
}

const collapsed = () => { try { return new Set(JSON.parse(localStorage.getItem('hotswap.mcollapsed') ?? '[]')); } catch { return new Set(); } };
const saveCollapsed = (s) => { try { localStorage.setItem('hotswap.mcollapsed', JSON.stringify([...s])); } catch { /* private mode */ } };

function row(c, selectedId, color) {
  const bits = [];
  if (c.case) bits.push('Sandbox · tap to open');
  else {
    if (c.active_phase) bits.push(esc(c.active_phase));
    if (c.open_items) bits.push(`${c.open_items} open`);
    if (c.git?.dirty && !c.git.plan_only) bits.push('uncommitted');
  }
  return `<button class="mrow${c.id === selectedId ? ' on' : ''}" data-id="${esc(c.id)}">
    <i class="mchip" style="background:${color(c)}"></i>
    <span class="mname">${esc(base(c.name))}</span>
    <span class="mmeta">${bits.join(' · ')}</span>
    ${c.next_step ? `<span class="mnext">${esc(c.next_step)}</span>` : ''}</button>`;
}

/** Fill `#mlist`. `onOpen(card)` is a tap on a project (null: back from the sandbox); `color(card)` a CSS colour. */
export function renderMobileList(el, opts) {
  const { cards, sandbox, query, selectedId, onOpen, color, within } = opts;
  const q = (query ?? '').trim().toLowerCase();
  const all = [...cards.values()].filter((c) => !c.hidden);
  const inSandbox = (c) => c.group === sandbox;
  const projects = all.filter((c) => !c.is_group && (sandbox ? inSandbox(c) : !c.group));
  const groups = sandbox ? [] : all.filter((c) => c.is_group);
  const fresh = (c) => !within || (c.last_active ?? 0) >= Date.now() / 1000 - within;
  const match = (c) => fresh(c) && (!q || c.name.toLowerCase().includes(q) || (c.next_step ?? '').toLowerCase().includes(q));
  const shut = collapsed();

  const branch = (g, depth) => {
    const kids = groups.filter((x) => x.parent === g.name).sort(byName);
    const mine = projects.filter((c) => c.parent === g.name).sort(byName);
    const inner = kids.map((k) => branch(k, depth + 1)).join('') + mine.filter(match).map((c) => row(c, selectedId, color)).join('');
    if (!inner && (q || within)) return '';
    const open = q || !shut.has(g.name);
    return `<section class="mgroup d${depth}"><button class="mghead" data-group="${esc(g.name)}" aria-expanded="${open}">
      <i class="mchip" style="background:${color(g)}"></i><span>${esc(base(g.name))}</span><span class="mcount">${mine.length + kids.length}</span><b>${open ? '▾' : '▸'}</b></button>
      ${open ? `<div class="mbody">${inner || '<div class="dim small mempty">Empty</div>'}</div>` : ''}</section>`;
  };

  const top = groups.filter((g) => !g.parent).sort(byName).map((g) => branch(g, 0)).join('');
  const loose = projects.filter((c) => !c.parent).filter(match).sort(byName).map((c) => row(c, selectedId, color)).join('');
  el.innerHTML = `${sandbox ? `<button class="mrow mback" data-back>← All projects</button>` : ''}${top}${loose ? `<section class="mgroup d0"><div class="mghead plain"><span>Projects</span></div><div class="mbody">${loose}</div></section>` : ''}
    ${!top && !loose ? '<div class="dim mempty">Nothing here.</div>' : ''}`;

  el.querySelectorAll('.mrow[data-id]').forEach((b) => { b.onclick = () => onOpen(cards.get(b.dataset.id)); });
  el.querySelectorAll('[data-group]').forEach((b) => {
    b.onclick = () => {
      const s = collapsed();
      s.has(b.dataset.group) ? s.delete(b.dataset.group) : s.add(b.dataset.group);
      saveCollapsed(s);
      renderMobileList(el, opts);
    };
  });
  el.querySelector('[data-back]')?.addEventListener('click', () => onOpen(null));
}
