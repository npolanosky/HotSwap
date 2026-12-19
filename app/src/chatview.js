// D79: read-only viewer of a project's agent chat (the IRC room agents coordinate in).
// `load(projectId)` resolves { messages: [{seq, at, nick, text}], claims: [string] }.
export function chatView({ button, project, load, escape }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'chatView';
  dialog.setAttribute('aria-labelledby', 'chatTitle');
  dialog.innerHTML = `<header><h3 id="chatTitle">Agent chat</h3>
    <form method="dialog"><button autofocus>Close</button></form></header>
    <p class="dim" data-claims></p><div class="chatLog" tabindex="0" role="log"></div>`;
  const log = dialog.querySelector('.chatLog');
  const claims = dialog.querySelector('[data-claims]');
  let timer = 0, shown = null;

  async function render() {
    const id = project();
    dialog.querySelector('h3').textContent = id ? 'Agent chat · ' + id.name : 'Agent chat';
    if (!id) { log.textContent = 'Select a project to read its chat.'; claims.textContent = ''; return; }
    let room;
    try { room = await load(id.id); } catch (e) { log.textContent = 'Could not read the chat: ' + e; return; }
    const html = room.messages.map(m => `<div class="${m.nick === 'hotswap' ? 'sys' : ''}"><time class="dim">${escape(m.at.slice(11, 19))}</time> <b>${escape(m.nick)}</b> ${escape(m.text)}</div>`).join('')
      || '<p class="dim">No messages yet.</p>';
    if (shown === html) return;
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40 || shown === null;
    shown = html;
    log.innerHTML = html;
    claims.textContent = room.claims.length ? 'Claims: ' + room.claims.join(' · ') : 'No active file claims.';
    if (stick) log.scrollTop = log.scrollHeight;
  }

  dialog.onkeydown = e => e.stopPropagation();
  dialog.addEventListener('close', () => { clearInterval(timer); timer = 0; shown = null; });
  document.body.append(dialog);
  button.onclick = () => {
    if (!dialog.open) dialog.showModal();
    render();
    if (!timer) timer = setInterval(render, 3000);
  };
  return { render };
}
