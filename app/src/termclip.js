// Clipboard provider for xterm's ClipboardAddon (OSC 52). tmux sends its copies with an empty
// selection parameter (`ESC]52;;<base64>`), and the addon's default provider only writes when the
// parameter is exactly "c", so every tmux drag-copy was dropped (J8). An empty parameter means
// the clipboard by the OSC 52 rules, so it's treated as "c" here. If the async clipboard API
// refuses (no focus, no permission), a hidden textarea and execCommand('copy') still work during
// the mouse gesture that started the copy.

/** Copy `text` to the clipboard; resolves true if it went. `doc` and `clip` are injectable for tests. */
export async function copyText(text, { clip = globalThis.navigator?.clipboard, doc = globalThis.document } = {}) {
  try {
    await clip.writeText(text);
    return true;
  } catch {
    if (!doc?.body) return false;
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    doc.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = doc.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/** Provider for `new ClipboardAddon(undefined, clipboardProvider())`. Only the clipboard ("c" or
 *  empty) is handled; other OSC 52 selections (primary, cut buffers) are ignored, as before. */
export function clipboardProvider(deps) {
  const clipboard = (sel) => sel === '' || sel === 'c';
  return {
    readText(sel) {
      if (!clipboard(sel)) return Promise.resolve('');
      return (deps?.clip ?? globalThis.navigator?.clipboard).readText();
    },
    writeText(sel, text) {
      if (!clipboard(sel)) return Promise.resolve();
      return copyText(text, deps).then(() => undefined);
    },
  };
}
