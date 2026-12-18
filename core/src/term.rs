//! A live view of the tmux window an agent runs in (D38), for a terminal front end (xterm.js
//! in the app). A PTY runs a tmux client attached to a throwaway viewer session grouped with
//! the agent's session: it shares the windows but has its own current window, so it never
//! switches what your terminal shows, and it goes away with the client (`destroy-unattached`).
//! It's a proper client: the front end sizes it to fit (and zoom), and under tmux's default
//! `window-size latest` the window follows whichever client you used last, this one included.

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
    let text = body.trim_end().lines().map(str::trim_end).collect::<Vec<_>>().join("\n");
    Ok(Snapshot { identity: identity.into(), text })
}

#[cfg(test)]
mod tests {
    #[test]
    fn capture_only_accepts_exact_pane_ids() {
        assert!(super::validate_pane("%12").is_ok());
        for bad in ["", "%", "0.1", "%1.2", "session:1", "%2;display", "-a"] {
            assert_eq!(super::capture(bad).err().unwrap().kind(), std::io::ErrorKind::InvalidInput);
        }
    }
}

/// (session, window id) of a pane (`%12`).
fn locate(pane_id: &str) -> io::Result<(String, String)> {
    validate_pane(pane_id)?;
    let out = Command::new("tmux").args(["display-message", "-p", "-t", pane_id, "#{session_name}\t#{window_id}"]).env_remove("TMUX").output()?;
    let t = String::from_utf8_lossy(&out.stdout).trim().to_string();
    match t.split_once('\t') {
        Some((s, w)) if out.status.success() && !s.is_empty() => Ok((s.to_string(), w.to_string())),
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
    #[rustfmt::skip]
    cmd.args([
        "new-session", "-t", &session, "-s", &view, ";",
        "set-option", "-t", &view, "destroy-unattached", "on", ";",
        "set-option", "-t", &view, "status", "off", ";",
        "select-window", "-t", &window, ";",
        "select-pane", "-t", pane_id,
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
}

impl Drop for Term {
    /// The client exits, and its viewer session with it.
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
