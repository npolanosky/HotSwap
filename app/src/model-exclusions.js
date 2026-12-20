import { AGENT_LABELS, AGENTS } from './hierarchy.js';

export function modelExclusionsHtml(models, exclusions, esc) {
  return `<details class="more" id="modelExclusions"><summary>Models for automatic routing</summary>
    <p class="dim small">Uncheck a model to skip it when auto-routing tasks. To use it on a specific card, select it in Description &amp; agent.</p>
    ${AGENTS.map(agent => {
      const excluded = exclusions?.[agent] ?? [];
      const list = new Map((models?.[agent] ?? []).map(m => [m.id, m.label]));
      for (const id of excluded) if (!list.has(id)) list.set(id, id);
      return `<fieldset><legend>${AGENT_LABELS[agent]}</legend>
        ${[...list].map(([id, label]) => `<div><label class="small"><input type="checkbox" data-auto-agent="${agent}"
          data-auto-model="${esc(id)}" title="${esc(id)}" ${excluded.includes(id) ? '' : 'checked'}> ${esc(label)}</label></div>`).join('') ||
          '<div class="dim small">No models available.</div>'}</fieldset>`;
    }).join('')}</details>`;
}
