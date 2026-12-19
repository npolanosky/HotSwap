// Linked cards (D87): pure graph helpers over the `get_links` list ({ project_id, child, parent }).
// A child follows its parent. Several children of one parent are branches of the tree.

const mine = (links, pid) => (links ?? []).filter((l) => l.project_id === pid);

/** The cards `key` follows (parents) and the ones that follow it (children). */
export function neighbours(links, pid, key) {
  const ls = mine(links, pid);
  return {
    parents: ls.filter((l) => l.child === key).map((l) => l.parent),
    children: ls.filter((l) => l.parent === key).map((l) => l.child),
  };
}

/** Every card connected to `key` by links, `key` included. */
export function component(links, pid, key) {
  const ls = mine(links, pid);
  const seen = new Set([key]);
  const todo = [key];
  while (todo.length) {
    const k = todo.pop();
    for (const l of ls) {
      const other = l.child === k ? l.parent : l.parent === k ? l.child : null;
      if (other != null && !seen.has(other)) { seen.add(other); todo.push(other); }
    }
  }
  return seen;
}

/** The connected cards as a forest for the flowchart: roots follow nothing in the group. A card
 *  with two parents sits under the first one linked; `also` names the others. Links come oldest
 *  first, so branches read in the order they split off. */
export function tree(links, pid, key) {
  const keys = component(links, pid, key);
  const ls = mine(links, pid).filter((l) => keys.has(l.child) && keys.has(l.parent));
  const placed = new Set();
  const node = (k) => {
    placed.add(k);
    const parents = ls.filter((l) => l.child === k).map((l) => l.parent);
    const children = ls.filter((l) => l.parent === k && !placed.has(l.child) && ls.find((x) => x.child === l.child)?.parent === k)
      .map((l) => l.child);
    return { key: k, also: parents.slice(1), children: children.filter((c) => !placed.has(c)).map(node) };
  };
  const roots = [...keys].filter((k) => !ls.some((l) => l.child === k));
  // A loop has no root: start from the card asked about.
  const out = (roots.length ? roots : [key]).map(node);
  for (const k of keys) if (!placed.has(k)) out.push(node(k));
  return out;
}
