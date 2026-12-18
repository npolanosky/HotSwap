//! A small loopback IRC endpoint. One authenticated connection joins one
//! project channel. CLI clients use the same durable room through chat.rs.
use crate::{chat, Store};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

struct Server {
    data: PathBuf,
    password: String,
    clients: Mutex<HashMap<String, String>>,
}

pub fn spawn(data: &Path) {
    match bind(data) {
        Ok((listener, server)) => {
            std::thread::spawn(move || {
                for socket in listener.incoming() {
                    let Ok(socket) = socket else {
                        std::thread::sleep(Duration::from_millis(250));
                        continue;
                    };
                    if Arc::strong_count(&server) > 32 {
                        continue;
                    }
                    let server = server.clone();
                    std::thread::spawn(move || {
                        let mut nick = String::new();
                        let _ = server.serve(socket, &mut nick);
                        if !nick.is_empty() {
                            server.clients.lock().unwrap().remove(&nick);
                        }
                    });
                }
            });
        }
        Err(e) => eprintln!("IRC unavailable ({e}). Project chat still works through the CLI."),
    }
}

fn bind(data: &Path) -> io::Result<(TcpListener, Arc<Server>)> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let password = Uuid::new_v4().to_string();
    let tmp = data.join(format!("irc-{}.tmp", Uuid::new_v4()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut out = opts.open(&tmp)?;
    serde_json::to_writer(
        &mut out,
        &serde_json::json!({
            "host":"127.0.0.1", "port":listener.local_addr()?.port(), "password":password
        }),
    )?;
    fs::rename(tmp, data.join("irc.json"))?;
    Ok((listener, Arc::new(Server { data: data.into(), password, clients: Mutex::default() })))
}

fn send(socket: &mut TcpStream, line: &str) -> io::Result<()> {
    let mut end = line.len().min(510);
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    socket.write_all(&line.as_bytes()[..end])?;
    socket.write_all(b"\r\n")
}

impl Server {
    fn serve(&self, mut socket: TcpStream, nick: &mut String) -> io::Result<()> {
        socket.set_read_timeout(Some(Duration::from_millis(250)))?;
        socket.set_write_timeout(Some(Duration::from_secs(3)))?;
        let mut line = Vec::new();
        let mut buf = [0; 1024];
        let mut channel = String::new();
        let (mut pass, mut user, mut registered) = (false, false, false);
        let mut last = 0;
        let start = Instant::now();
        let mut window = start;
        let mut count = 0;
        loop {
            if !registered && start.elapsed() > Duration::from_secs(30) {
                return Ok(());
            }
            let n = match socket.read(&mut buf) {
                Ok(0) => return Ok(()),
                Ok(n) => n,
                Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => 0,
                Err(e) => return Err(e),
            };
            for &b in &buf[..n] {
                if b != b'\n' {
                    if line.len() >= 511 {
                        return Ok(());
                    }
                    line.push(b);
                    continue;
                }
                if window.elapsed() >= Duration::from_secs(1) {
                    count = 0;
                    window = Instant::now();
                }
                count += 1;
                if count > 40 {
                    return Ok(());
                }
                let raw = String::from_utf8_lossy(&line).trim_end_matches('\r').to_string();
                line.clear();
                if raw.chars().any(char::is_control) {
                    return Ok(());
                }
                let (cmd, arg) = raw.split_once(' ').unwrap_or((&raw, ""));
                let arg = arg.trim_start();
                match cmd.to_ascii_uppercase().as_str() {
                    "QUIT" => return Ok(()),
                    "PING" => send(&mut socket, &format!(":hotswap PONG hotswap :{}", arg.trim_start_matches(':')))?,
                    "CAP" if arg.starts_with("LS") => send(&mut socket, ":hotswap CAP * LS :")?,
                    "CAP" if arg.starts_with("REQ") => send(&mut socket, ":hotswap CAP * NAK :")?,
                    "CAP" | "PONG" => (),
                    "PASS" if !registered => pass = arg.trim_start_matches(':') == self.password,
                    "USER" if !registered => user = !arg.is_empty(),
                    "NICK" if nick.is_empty() => {
                        let candidate = arg.to_ascii_lowercase();
                        if candidate.is_empty()
                            || candidate.len() > 28
                            || candidate.starts_with("a-")
                            || candidate == "hotswap"
                            || !candidate.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                        {
                            send(&mut socket, ":hotswap 432 * * :Invalid nickname")?;
                            continue;
                        }
                        let available = {
                            let mut clients = self.clients.lock().unwrap();
                            if clients.contains_key(&candidate) {
                                false
                            } else {
                                clients.insert(candidate.clone(), String::new());
                                true
                            }
                        };
                        if !available {
                            send(&mut socket, ":hotswap 433 * * :Nickname in use")?;
                            continue;
                        }
                        *nick = candidate;
                    }
                    _ if !registered => send(&mut socket, ":hotswap 451 * :Register with PASS, NICK, USER")?,
                    "JOIN" => {
                        let id = arg.trim_start_matches(':').strip_prefix('#').unwrap_or("");
                        if !channel.is_empty() || id.is_empty() || id.len() > 64 || Store::open(&self.data)?.by_id(id).is_none() {
                            send(&mut socket, &format!(":hotswap 403 {nick} * :Unknown channel or already joined"))?;
                            continue;
                        }
                        let room = chat::read(&self.data, id)?;
                        channel = id.to_owned();
                        self.clients.lock().unwrap().insert(nick.clone(), channel.clone());
                        send(&mut socket, &format!(":{nick}!local@hotswap JOIN #{channel}"))?;
                        self.names(&mut socket, nick, id)?;
                        for claim in room.claims() {
                            send(&mut socket, &format!(":hotswap NOTICE {nick} :{claim}"))?;
                        }
                        last = room.latest().saturating_sub(20);
                    }
                    "NAMES" if !channel.is_empty() => self.names(&mut socket, nick, &channel)?,
                    "PART" if !channel.is_empty() => {
                        send(&mut socket, &format!(":{nick}!local@hotswap PART #{channel}"))?;
                        channel.clear();
                        self.clients.lock().unwrap().insert(nick.clone(), String::new());
                    }
                    "PRIVMSG" => {
                        let (target, text) = arg.split_once(' ').unwrap_or(("", ""));
                        if channel.is_empty() || target.strip_prefix('#') != Some(&channel) || text.is_empty() {
                            send(&mut socket, &format!(":hotswap 404 {nick} * :Join the destination first"))?;
                        } else {
                            chat::update(&self.data, &channel, nick, "say", &[text.strip_prefix(':').unwrap_or(text).into()])?;
                        }
                    }
                    _ => send(&mut socket, &format!(":hotswap 421 {nick} * :Unsupported command"))?,
                }
                if !registered && user && !nick.is_empty() {
                    if !pass {
                        return send(&mut socket, ":hotswap 464 * :Password required");
                    }
                    registered = true;
                    send(&mut socket, &format!(":hotswap 001 {nick} :Welcome to Hot Swap project chat"))?;
                    send(&mut socket, &format!(":hotswap 422 {nick} :No MOTD"))?;
                }
            }
            if !channel.is_empty() {
                let room = chat::read(&self.data, &channel)?;
                if last + 1 < room.messages.front().map_or(0, |m| m.seq) {
                    send(&mut socket, &format!(":hotswap NOTICE {nick} :Older messages expired. Check current claims."))?;
                }
                for m in room.messages.iter().filter(|m| m.seq > last && m.nick != *nick) {
                    let prefix = format!(":{}!local@hotswap PRIVMSG #{channel} :", m.nick);
                    let mut rest = m.text.as_str();
                    while !rest.is_empty() {
                        let mut end = rest.len().min(510 - prefix.len());
                        while !rest.is_char_boundary(end) {
                            end -= 1;
                        }
                        send(&mut socket, &format!("{prefix}{}", &rest[..end]))?;
                        rest = &rest[end..];
                    }
                }
                last = room.latest();
            }
        }
    }

    fn names(&self, socket: &mut TcpStream, nick: &str, id: &str) -> io::Result<()> {
        let names: Vec<_> = self.clients.lock().unwrap().iter().filter(|(_, room)| *room == id).map(|(name, _)| name.clone()).collect();
        for group in names.chunks(10) {
            send(socket, &format!(":hotswap 353 {nick} = #{id} :{}", group.join(" ")))?;
        }
        send(socket, &format!(":hotswap 366 {nick} #{id} :End of names"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};

    #[test]
    #[ignore = "requires a loopback socket"]
    fn project_chat_round_trip() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let mut store = Store::open(&dir).unwrap();
        store.sync_projects(["one", "two"]);
        store.save().unwrap();
        let id = &store.state.projects["one"].id;
        let other = &store.state.projects["two"].id;
        let (listener, server) = bind(&dir).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(dir.join("irc.json")).unwrap().permissions().mode() & 0o077, 0);
        }
        let connect = |password: &str, nick: &str| {
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            client.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let server = server.clone();
            let socket = listener.accept().unwrap().0;
            let thread = std::thread::spawn(move || server.serve(socket, &mut String::new()));
            write!(client, "PASS {password}\r\nNICK {nick}\r\nUSER agent 0 * :Agent\r\nJOIN #{id}\r\n").unwrap();
            (BufReader::new(client), thread)
        };
        fn until(client: &mut BufReader<TcpStream>, marker: &str) -> String {
            let mut all = String::new();
            while !all.contains(marker) {
                assert!(client.read_line(&mut all).unwrap() > 0);
            }
            all
        }
        let (mut bad, stop) = connect("bad", "bad");
        until(&mut bad, "464");
        stop.join().unwrap().unwrap();
        chat::event(&dir, id, "a-agent", "before join", false);
        chat::event(&dir, other, "a-agent", "other project", false);
        let (mut a, first) = connect(&server.password, "alice");
        let (mut b, second) = connect(&server.password, "bob");
        let replay = until(&mut a, "before join");
        assert!(replay.contains("001 alice") && !replay.contains("other project"));
        until(&mut b, "before join");
        write!(a.get_mut(), "PRIVMSG #{other} :wrong room\r\nPRIVMSG #{id} :hello bob\r\n").unwrap();
        until(&mut a, "404");
        until(&mut b, "alice!local@hotswap PRIVMSG");
        assert_eq!(chat::read(&dir, id).unwrap().messages.back().unwrap().text, "hello bob");
        assert_eq!(chat::read(&dir, other).unwrap().latest(), 1);
        chat::event(&dir, id, "a-agent", "live update", false);
        until(&mut b, "live update");
        for socket in [&mut a, &mut b] {
            write!(socket.get_mut(), "QUIT\r\n").unwrap();
        }
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
}
