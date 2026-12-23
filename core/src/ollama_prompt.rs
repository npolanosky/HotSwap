//! Small reliability wrapper for local Ollama coding runs.

/// Keep local models focused and stop unproductive repetition without trimming the user's task.
pub fn optimize(prompt: &str) -> String {
    format!(
        "{prompt}\n\nFor this local-model run, inspect only context relevant to the task and avoid rereading or summarizing large unrelated files. Work in small verified steps. If a command or approach fails twice, stop repeating it and choose another path or report the blocker. Never repeat an earlier reply, call or plan word for word; if you notice you are going in circles, say what is blocking you in one sentence and change approach. Never ask the user for permission in your reply: call the tool, and the harness asks if it must. If a call is declined, take another route or report it with `hotswap ask`. Do not repeat the same explanation or code; keep the final handoff concise. Preserve all requested behavior and do not omit requirements to save tokens."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_task_and_adds_bounded_execution_guidance() {
        let task = "Fix the parser without changing its public API.";
        let result = optimize(task);
        assert!(result.starts_with(task));
        assert!(result.contains("avoid rereading or summarizing large unrelated files"));
        assert!(result.contains("fails twice, stop repeating it"));
        assert!(result.contains("do not omit requirements to save tokens"));
    }
}
