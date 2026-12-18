# 0003: Groups are marked folders, keyed like the Sandbox case

Date: 2026-12-18

A top-level folder can be marked a group (`ProjectMeta.group`); its subfolders become projects
keyed `<group>/<sub>`, so `root.join(key)` paths, ids and runs work unchanged. A group's direct
subfolder can be a subgroup: `<group>/<sub>/<project>`. No deeper (`scan::can_be_group`).
Group folders stay entries (`Card.is_group`); projects carry `Card.parent`. `card.group` keeps
its old meaning (Sandbox mini). `scan::key_for` maps paths to project keys for sessions and the
CLI, using a process-wide group set that `Store::open` / `set_group` publish.

Why: explicit marking, because some folders with subfolders are projects themselves (e.g.
home-automation is one git repo). Reusing the Sandbox keying kept the change small and upstreamable.
