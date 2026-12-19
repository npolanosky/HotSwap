const key = 'hotswap.cardIdentity';

export function cardIdentity() {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); }
  catch { return null; }
}
export const saveCardIdentity = (creator) => {
  if (creator) localStorage.setItem(key, JSON.stringify(creator));
  else localStorage.removeItem(key);
};

export function creatorLabel(creator) {
  return creator ? [creator.name, creator.github && `@${creator.github}`].filter(Boolean).join(' · ') : '';
}

export function editIdentity({ title, creator, save, profile = false }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  dlg.innerHTML = `<form>
    <h3></h3>
    ${profile ? '<p class="small dim">New cards use this identity. Use separate browser profiles or devices when working at the same time.</p>' : ''}
    <label class="small">Creator name <input name="name" required maxlength="80" autocomplete="off"></label>
    <label class="small">GitHub username <input name="github" maxlength="40" autocomplete="off"></label>
    <label class="small">GitHub commit email <input name="email" type="email" maxlength="254" autocomplete="off"></label>
    <p class="small dim">Use your GitHub-provided noreply address or an email linked to your account for commit credit. The address appears in co-authored commits.</p>
    ${!profile && creator?.github && creator?.email ? '<label class="small">Co-author trailer <textarea name="trailer" readonly rows="2"></textarea></label>' : ''}
    <p class="small bad" role="alert" hidden></p>
    <div class="row"><button class="primary">Save</button><button type="button" data-cancel>Cancel</button>${creator ? '<button type="button" data-clear>Clear</button>' : ''}</div>
  </form>`;
  const form = dlg.querySelector('form');
  const { name, github, email, trailer } = form.elements;
  form.querySelector('h3').textContent = title;
  name.value = creator?.name ?? '';
  github.value = creator?.github ?? '';
  email.value = creator?.email ?? '';
  if (trailer) {
    trailer.value = `Co-authored-by: ${creator.github} <${creator.email}>`;
    trailer.onfocus = () => trailer.select();
  }
  const error = form.querySelector('[role="alert"]');
  async function submit(next) {
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((button) => { button.disabled = true; });
    error.hidden = true;
    try {
      await save(next);
      dlg.close();
    } catch (e) {
      error.textContent = String(e);
      error.hidden = false;
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    const next = { name: name.value.trim(), github: github.value.trim().replace(/^@/, '') || null, email: email.value.trim() || null };
    if (!next.name || /[\u0000-\u001f\u007f-\u009f]/.test(next.name)) {
      error.textContent = 'Enter a creator name.';
      error.hidden = false;
      return;
    }
    if ((github.value.trim() && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(next.github ?? '')) ||
      (next.github?.length > 39) || (next.email && (!next.github || !/^[a-z0-9.+_-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(next.email)))) {
      error.textContent = 'Enter a valid GitHub username and commit email, or leave the email blank.';
      error.hidden = false;
      return;
    }
    submit(next);
  };
  form.querySelector('[data-cancel]').onclick = () => dlg.close();
  form.querySelector('[data-clear]')?.addEventListener('click', () => submit(null));
  dlg.oncancel = (event) => { if (form.querySelector('button').disabled) event.preventDefault(); };
  dlg.onclose = () => dlg.remove();
  document.body.append(dlg);
  dlg.showModal();
}
