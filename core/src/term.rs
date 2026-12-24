//! A live view of the tmux window an agent runs in (D38), for a terminal front end (xterm.js
//! in the app). A PTY runs a tmux client attached to a throwaway viewer session grouped with
//! the agent's session: it shares the windows but has its own current window, so it never
//! switches what your terminal shows, and it goes away with the client (destroy-unattached).
//! Windows with inherited latest/largest sizing are set to smallest when opened here so a
//! wider client can't crop the view. Explicit window options take precedence.

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::io::{self, Read, Write};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

/// Viewer sessions are named with this prefix; pane listings skip them.
pub const VIEW_PREFIX: &str = "hotswap-view-";

/// What the view gets, on a reader thread.
pub enum Event<'a> {
    /// Output to draw.
    Data(&'a [u8]),
    /// The client exited (the window or the tmux server went away).
    End,
}

pub struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pan {
    Left,
    Right,
    Follow,
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 }
}

fn validate_pane(pane_id: &str) -> io::Result<()> {
    let ok = pane_id.len() > 1 && pane_id.starts_with('%') && pane_id[1..].chars().all(|c| c.is_ascii_digit());
    if !ok {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a tmux pane id"));
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Snapshot {
    pub identity: String,
    pub text: String,
}

/// A grouped tmux client shares the entire window and its active pane. A
/// capture reads just this split, without changing focus, zoom or geometry.
pub fn capture(pane_id: &str) -> io::Result<Snapshot> {
    validate_pane(pane_id)?;
    let out = Command::new("tmux")
        .args(["display-message", "-p", "-t", pane_id, "#{pid}:#{pane_pid}:#{pane_id}", ";",
               "capture-pane", "-p", "-J", "-S", "-500", "-t", pane_id])
        .env_remove("TMUX").output()?;
    let raw = String::from_utf8_lossy(&out.stdout);
    let (identity, body) = raw.split_once('\n')
        .filter(|(id, _)| out.status.success() && id.rsplit(':').next() == Some(pane_id))
        .ok_or_else(|| io::Error::other(format!("Pane {pane_id} is no longer available")))?;
    let text = tidy(body);
    Ok(Snapshot { identity: identity.into(), text })
}

/// Explicit user close. Check the server and pane process in the same tmux command
/// so a recycled %N after a server restart cannot close a different split.
pub fn close_pane(pane: &str, identity: &str) -> io::Result<()> {
    validate_pane(pane)?;
    let mut parts = identity.split(':');
    if !(0..2).all(|_| parts.next().is_some_and(|p| p.parse::<u32>().is_ok()))
        || parts.next() != Some(pane) || parts.next().is_some()
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Invalid pane identity"));
    }
    let check = format!("#{{==:#{{pid}}:#{{pane_pid}}:#{{pane_id}},{identity}}}");
    let out = Command::new("tmux")
        .args(["if-shell", "-F", "-t", pane, &check, &format!("kill-pane -t {pane}"), "display-message -p changed"])
        .env_remove("TMUX").output()?;
    if !out.status.success() || !out.stdout.is_empty() {
        return Err(io::Error::other("Could not close pane. It may have changed or ended."));
    }
    Ok(())
}

fn is_rule(l: &str) -> bool {
    let t = l.trim_start();
    t.starts_with("──") && t.chars().filter(|&c| c == '─').count() * 2 >= t.chars().count()
}

/// An agent TUI (Claude Code) repaints its input box and status footer whenever the pane is
/// resized, and each repaint leaves a stale copy in scrollback (dozens of them in a split,
/// shared window). Keep the last box (the live one) and drop earlier ones: rule, prompt lines,
/// rule, then the indented status lines under it. Also squeezes runs of blank lines.
fn tidy(raw: &str) -> String {
    let lines: Vec<&str> = raw.trim_end().lines().map(str::trim_end).collect();
    let mut boxes = Vec::new(); // (start, end) line ranges, end exclusive
    let mut i = 0;
    while i < lines.len() {
        if is_rule(lines[i]) {
            let mut j = i + 1;
            while j < lines.len() && !is_rule(lines[j]) && j - i <= 6 && !lines[j].is_empty() { j += 1; }
            if j < lines.len() && is_rule(lines[j]) && j > i + 1 && lines[i + 1].trim_start().starts_with('❯') {
                let mut e = j + 1;
                while e < lines.len() && e - j <= 3 && lines[e].starts_with("  ") && !lines[e].trim().is_empty() { e += 1; }
                boxes.push((i, e));
                i = e;
                continue;
            }
        }
        i += 1;
    }
    boxes.pop(); // the live one stays
    let mut out: Vec<&str> = Vec::with_capacity(lines.len());
    let mut skip = boxes.into_iter().peekable();
    let mut i = 0;
    while i < lines.len() {
        if let Some(&(s, e)) = skip.peek() {
            if i == s { i = e; skip.next(); continue; }
        }
        if lines[i].is_empty() && out.last().is_some_and(|l| l.is_empty()) { i += 1; continue; }
        out.push(lines[i]);
        i += 1;
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    #[test]
    fn tidy_drops_stale_input_boxes() {
        let bx = "────────\n❯ \n────────\n  Sonnet · 5h 71%\n  ⏵⏵ auto mode";
        let raw = format!("hello\n\n{bx}\n\n\nworld\n{bx}\n  later\n{bx}");
        let t = super::tidy(&raw);
        assert_eq!(t.matches("Sonnet").count(), 1);
        assert!(t.starts_with("hello\n\nworld") && t.ends_with("auto mode"));
    }

    #[test]
    fn close_rejects_mismatched_or_malformed_identity() {
        for bad in ["", "1:2:%13", "1:2:%12:3", "1:bad:%12", "1}:2:%12"] {
            assert_eq!(super::close_pane("%12", bad).unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
        }
    }

    #[test]
    fn capture_only_accepts_exact_pane_ids() {
        assert!(super::validate_pane("%12").is_ok());
        for bad in ["", "%", "0.1", "%1.2", "session:1", "%2;display", "-a"] {
            assert_eq!(super::capture(bad).err().unwrap().kind(), std::io::ErrorKind::InvalidInput);
        }
    }
}

/// (session, window id) of a pane (%12).
fn locate(pane_id: &str) -> io::Result<(String, String)> {
    validate_pane(pane_id)?;
    let out = Command::new("tmux").args(["display-message", "-p", "-t", pane_id, "#{session_name}\t#{window_id}"]).env_remove("TMUX").output()?;
    let target = String::from_utf8_lossy(&out.stdout);
    match target.trim_end().split_once('\t') {
        Some((s, w)) if out.status.success() && !s.is_empty()
            && w.strip_prefix('@').is_some_and(|id| id.parse::<u32>().is_ok()) => {
            Ok((s.to_string(), w.to_string()))
        }
        _ => Err(io::Error::other(format!("tmux has no pane {pane_id}"))),
    }
}

/// Attach to the window `pane_id` is in, that pane selected, at `cols`×`rows`. `on_event` gets
/// output as it comes.
pub fn open(pane_id: &str, cols: u16, rows: u16, mut on_event: impl FnMut(Event) + Send + 'static) -> io::Result<Term> {
    static N: AtomicU32 = AtomicU32::new(0);
    let (session, window) = locate(pane_id)?;
    let view = format!("{VIEW_PREFIX}{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed));
    let pair = native_pty_system().openpty(pty_size(cols, rows)).map_err(io::Error::other)?;
    let mut cmd = CommandBuilder::new("tmux");
    // The narrowest attached client sets the window size. -o preserves a window-local choice,
    // and this policy can grow back to the remaining client's size when a smaller one detaches.
    let automatic = "#{||:#{==:#{window-size},latest},#{==:#{window-size},largest}}";
    let smallest = format!("set-option -woq -t {window} window-size smallest");
    #[rustfmt::skip]
    cmd.args([
        "new-session", "-t", &session, "-s", &view, ";",
        "set-option", "-t", &view, "destroy-unattached", "on", ";",
        "set-option", "-t", &view, "status", "off", ";",
        "select-window", "-t", &window, ";",
        "select-pane", "-t", pane_id, ";",
        "if-shell", "-F", "-t", &window, automatic, &smallest,
    ]);
    cmd.env("TERM", "xterm-256color");
    cmd.env_remove("TMUX"); // started from inside tmux, it would refuse to nest
    if let Some(home) = std::env::var_os("HOME") {
        cmd.cwd(home);
    }
    let child = pair.slave.spawn_command(cmd).map_err(io::Error::other)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(io::Error::other)?;
    let writer = pair.master.take_writer().map_err(io::Error::other)?;
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => on_event(Event::Data(&buf[..n])),
            }
        }
        on_event(Event::End);
    });
    Ok(Term { master: pair.master, writer, child })
}

impl Term {
    /// Keys typed in the view, as the terminal encodes them.
    pub fn write(&mut self, data: &[u8]) -> io::Result<()> {
        self.writer.write_all(data)?;
        self.writer.flush()
    }

    /// The view's size changed (panel resized, zoom): tmux redraws the window to fit.
    pub fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        self.master.resize(pty_size(cols, rows)).map_err(io::Error::other)
    }

    /// Move the browser's tmux crop without resizing the shared window or sending pane input.
    #[cfg(unix)]
    pub fn pan(&self, direction: Pan) -> io::Result<()> {
        let tty = self.master.tty_name().ok_or_else(|| io::Error::other("No terminal for this tmux viewer"))?;
        let mut cmd = Command::new("tmux");
        cmd.args(["refresh-client", "-t"]).arg(tty).env_remove("TMUX");
        match direction {
            Pan::Follow => { cmd.arg("-c"); }
            Pan::Left | Pan::Right => {
                let step = self.master.get_size().map_err(io::Error::other)?.cols / 2;
                let flag = if matches!(direction, Pan::Left) { "-L" } else { "-R" };
                cmd.args([flag, &step.max(1).to_string()]);
            }
        }
        let out = cmd.output()?;
        if !out.status.success() {
            return Err(io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_owned()));
        }
        Ok(())
    }

    #[cfg(not(unix))]
    pub fn pan(&self, _direction: Pan) -> io::Result<()> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "tmux panning requires a Unix terminal"))
    }
}

impl Drop for Term {
    /// The client exits, and its viewer session with it.
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
