// Burner: music CDs from a Spotify playlist, and pictures burned onto the data side of CDs/DVDs.
// The shell tools do the real work (yt-dlp, ffmpeg, wodim, cdrdao, the two burn scripts). This file runs them.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};

const DEV: &str = "/dev/sr0";

#[derive(Default)]
struct St {
    player: Mutex<Option<Child>>,
    burning: Mutex<bool>,
    last_burn: Mutex<Option<Instant>>,
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default())
}
fn pp() -> PathBuf {
    home().join("Desktop/personalProj")
}
fn music_root() -> PathBuf {
    home().join("Music/burner")
}

/// Run a command, return stdout. Err carries stderr too.
fn run(cmd: &mut Command) -> Result<String, String> {
    let o = cmd.output().map_err(|e| e.to_string())?;
    let so = String::from_utf8_lossy(&o.stdout).to_string();
    if o.status.success() {
        Ok(so)
    } else {
        Err(format!("{}{}", so, String::from_utf8_lossy(&o.stderr)).trim().to_string())
    }
}

/// File/folder names: keep letters, digits, space, - _ . ( ) only.
fn safe(s: &str) -> String {
    let t: String = s
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' })
        .collect();
    t.trim().trim_start_matches('.').chars().take(80).collect()
}

fn pct(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{:02X}", b) })
        .collect()
}

// ---------- Spotify ----------

/// A direct YouTube video with chapters becomes one already-matched song per chapter.
fn yt_video(url: &str) -> Result<Option<Value>, String> {
    if !["youtube.com/watch", "youtu.be/", "youtube.com/shorts/"].iter().any(|s| url.contains(s)) {
        return Ok(None);
    }
    let out = run(Command::new("yt-dlp").args([
        "--no-update", "--no-warnings", "--no-playlist", "--dump-json", url,
    ]))?;
    let d: Value = serde_json::from_str(out.trim()).map_err(|e| e.to_string())?;
    let artists = d["channel"].as_str().or(d["uploader"].as_str()).unwrap_or("");
    let video_url = d["webpage_url"].as_str().unwrap_or(url);
    let mut tracks: Vec<Value> = d["chapters"].as_array().into_iter().flatten().filter_map(|c| {
        let start = c["start_time"].as_f64()?;
        let end = c["end_time"].as_f64()?;
        if end <= start { return None; }
        Some(json!({
            "title": c["title"],
            "artists": artists,
            "ms": (end - start) * 1000.0,
            "url": video_url,
            "video": d["title"],
            "chapter": {"start": start, "end": end},
        }))
    }).collect();
    if tracks.is_empty() {
        tracks.push(json!({
            "title": d["title"],
            "artists": artists,
            "ms": d["duration"].as_f64().map(|s| s * 1000.0),
            "url": video_url,
        }));
    }
    Ok(Some(json!({"name": d["title"], "tracks": tracks})))
}

/// YouTube playlist: every video becomes a song that is already matched (url set).
fn yt_playlist(url: &str) -> Result<Value, String> {
    let out = run(Command::new("yt-dlp").args(["--no-update", "--no-warnings", "--flat-playlist", "--dump-json", url]))?;
    let mut name = Value::Null;
    let tracks: Vec<Value> = out
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .map(|d| {
            name = d["playlist_title"].clone();
            json!({
                "title": d["title"],
                "artists": d["channel"].as_str().or(d["uploader"].as_str()).unwrap_or(""),
                "ms": d["duration"].as_f64().map(|s| s * 1000.0),
                "url": d["url"].as_str().or(d["webpage_url"].as_str()),
            })
        })
        .collect();
    if tracks.is_empty() {
        return Err("No videos in that playlist (private?)".into());
    }
    Ok(json!({"name": name, "tracks": tracks}))
}

/// Spotify: public embed page has the track list as JSON. Caps at 100 songs (tested 2026-12-14);
/// an artist link gives their top 10. YouTube/SoundCloud playlist links go through yt-dlp.
#[tauri::command(async)]
fn playlist(url: String) -> Result<Value, String> {
    if let Some(video) = yt_video(url.trim())? {
        return Ok(video);
    }
    if !url.contains("open.spotify.com") {
        return yt_playlist(url.trim());
    }
    let kind = ["playlist", "album", "artist"]
        .into_iter()
        .find(|k| url.contains(&format!("/{k}/")))
        .ok_or("Not a Spotify playlist, album or artist link.")?;
    let id: String = url
        .split(&format!("/{kind}/"))
        .nth(1)
        .unwrap_or("")
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric())
        .collect();
    let html = run(Command::new("curl").args([
        "-sL",
        "--max-time",
        "30",
        "-A",
        "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0",
        &format!("https://open.spotify.com/embed/{kind}/{id}"),
    ]))?;
    let start = html.find("<script id=\"__NEXT_DATA__\"").ok_or("Spotify page changed: no song data found.")?;
    let body = &html[start..];
    let body = &body[body.find('>').ok_or("bad page")? + 1..];
    let body = &body[..body.find("</script>").ok_or("bad page")?];
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let e = &v["props"]["pageProps"]["state"]["data"]["entity"];
    let tracks: Vec<Value> = e["trackList"]
        .as_array()
        .ok_or("No songs in that link (private playlist?)")?
        .iter()
        .map(|t| json!({"title": t["title"], "artists": t["subtitle"], "ms": t["duration"]}))
        .collect();
    Ok(json!({"name": e["name"], "tracks": tracks}))
}

// ---------- finding songs ----------

/// Up to 6 hits from one source: yt (YouTube), ytm (YouTube Music), sc (SoundCloud).
#[tauri::command(async)]
fn search(q: String, src: String) -> Result<Vec<Value>, String> {
    let (target, flat) = match src.as_str() {
        "yt" => (format!("ytsearch6:{q}"), true),
        // ytm flat results have no length, so extract fully (slower; only a fallback)
        "ytm" => (format!("https://music.youtube.com/search?q={}#songs", pct(&q)), false),
        "sc" => (format!("scsearch6:{q}"), true),
        _ => return Err("unknown source".into()),
    };
    let mut c = Command::new("yt-dlp");
    c.args(["--no-update", "--dump-json", "--playlist-end", "6", "--no-warnings"]);
    if flat {
        c.arg("--flat-playlist");
    }
    let out = run(c.arg(&target))?;
    Ok(out
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .map(|d| {
            let url = d["webpage_url"].as_str().or(d["url"].as_str()).unwrap_or("").to_string();
            json!({
                "url": url,
                "title": d["title"],
                "by": d["channel"].as_str().or(d["uploader"].as_str()).or(d["artist"].as_str()),
                "secs": d["duration"],
                "src": src,
            })
        })
        .filter(|h| !h["url"].as_str().unwrap_or("").is_empty())
        .collect())
}

fn download(src: &str, raw: &PathBuf, name: &str) -> Result<PathBuf, String> {
    if !src.starts_with("http") {
        let p = PathBuf::from(src.trim().trim_start_matches("file://"));
        if !p.exists() {
            return Err(format!("No file at {}", p.display()));
        }
        return Ok(p);
    }
    // --print alone skips the download; --no-simulate makes it download (gotcha from 2026-12-07)
    let mut last = String::new();
    for _ in 0..2 {
        // odd 403s go away on a second try
        match run(Command::new("yt-dlp").args([
            "--no-update",
            "--no-warnings",
            "--no-playlist",
            "-f",
            "bestaudio/best",
            "-o",
            &raw.join(format!("{name}.%(ext)s")).to_string_lossy(),
            "--print",
            "after_move:filepath",
            "--no-simulate",
            src,
        ])) {
            Ok(p) => {
                last = p.trim().lines().last().unwrap_or("").to_string();
                break;
            }
            Err(e) => last = format!("ERR {e}"),
        }
    }
    if last.starts_with("ERR") || last.is_empty() {
        return Err(last);
    }
    Ok(PathBuf::from(last))
}

fn make_wav(input: &PathBuf, out: &PathBuf, start: Option<f64>, end: Option<f64>) -> Result<Value, String> {
    let mut c = Command::new("ffmpeg");
    c.args(["-y", "-v", "error"]);
    if let Some(start) = start {
        c.args(["-ss", &start.to_string()]);
    }
    c.arg("-i").arg(input);
    if let (Some(start), Some(end)) = (start, end) {
        c.args(["-t", &(end - start).to_string()]);
    }
    // -bitexact + no metadata keeps a plain 44-byte WAV header, so length = (size-44)/176400
    run(c.args([
        "-vn",
        "-af",
        "loudnorm=I=-14:TP=-1.5:LRA=11",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-sample_fmt",
        "s16",
        "-map_metadata",
        "-1",
        "-bitexact",
    ]).arg(out))?;
    let bytes = std::fs::metadata(out).map_err(|e| e.to_string())?.len().saturating_sub(44);
    Ok(json!({"wav": out, "secs": bytes as f64 / 176400.0}))
}

/// Download (or take a local file) and make a CD-ready WAV: 44100 Hz, stereo, 16 bit, even loudness.
/// Returns the WAV path and its exact length in seconds.
#[tauri::command(async)]
fn fetch_song(project: String, src: String, name: String) -> Result<Value, String> {
    let dir = music_root().join(safe(&project));
    let raw = dir.join("downloads");
    let wav = dir.join("wav");
    std::fs::create_dir_all(&raw).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&wav).map_err(|e| e.to_string())?;
    let name = safe(&name);
    let input = download(&src, &raw, &name)?;
    let out = wav.join(format!("{name}.wav"));
    make_wav(&input, &out, None, None)
}

#[derive(Deserialize)]
struct Chapter {
    name: String,
    start: f64,
    end: f64,
}

/// Download one video and cut its chapters into separate CD-ready WAVs.
#[tauri::command(async)]
fn fetch_chapters(project: String, src: String, name: String, tracks: Vec<Chapter>) -> Result<Vec<Value>, String> {
    if tracks.is_empty() || tracks.iter().any(|t| !t.start.is_finite() || !t.end.is_finite() || t.start < 0.0 || t.end <= t.start) {
        return Err("Invalid chapter times.".into());
    }
    let dir = music_root().join(safe(&project));
    let raw = dir.join("downloads");
    let wav = dir.join("wav");
    std::fs::create_dir_all(&raw).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&wav).map_err(|e| e.to_string())?;
    let input = download(&src, &raw, &safe(&name))?;
    tracks.iter().enumerate().map(|(i, t)| {
        let out = wav.join(format!("{:02} - {}.wav", i + 1, safe(&t.name)));
        make_wav(&input, &out, Some(t.start), Some(t.end))
    }).collect()
}

#[tauri::command]
fn play(st: State<St>, src: String, start: Option<f64>, end: Option<f64>) -> Result<(), String> {
    stop(st.clone());
    let mut cmd = Command::new("mpv");
    cmd.args(["--no-video", "--really-quiet", "--ytdl-format=bestaudio"]);
    if let Some(start) = start {
        cmd.arg(format!("--start={start}"));
    }
    if let Some(end) = end {
        cmd.arg(format!("--end={end}"));
    }
    let child = cmd
        .arg(&src)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    *st.player.lock().unwrap() = Some(child);
    Ok(())
}

#[tauri::command]
fn stop(st: State<St>) {
    if let Some(mut c) = st.player.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

// ---------- projects ----------

#[tauri::command(async)]
fn list_projects() -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(music_root())
        .map(|d| {
            d.filter_map(|e| e.ok())
                .filter(|e| e.path().join("project.json").exists())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

#[tauri::command(async)]
fn save_project(name: String, data: Value) -> Result<String, String> {
    let dir = music_root().join(safe(&name));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join("project.json");
    std::fs::write(&p, serde_json::to_string_pretty(&data).unwrap()).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into())
}

#[tauri::command(async)]
fn load_project(name: String) -> Result<Value, String> {
    let s = std::fs::read_to_string(music_root().join(safe(&name)).join("project.json")).map_err(|e| e.to_string())?;
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

// ---------- pictures ----------

fn art_dir() -> PathBuf {
    pp().join("disc-art/burner")
}

/// Save a PNG sent as base64 (no data: prefix needed). Returns its path.
#[tauri::command(async)]
fn save_png(name: String, b64: String) -> Result<String, String> {
    let b64 = b64.split(',').last().unwrap_or("");
    let bytes = B64.decode(b64).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(art_dir()).map_err(|e| e.to_string())?;
    let p = art_dir().join(format!("{}.png", safe(&name)));
    std::fs::write(&p, bytes).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into())
}

/// Mist fill on a 2400 px grey picture (disc-art/poster/fill_mist.py). Returns the grey result as a data URL.
#[tauri::command(async)]
fn mist(path: String, seed: u32) -> Result<String, String> {
    let prefix = path.trim_end_matches(".png").to_string() + "_mist";
    run(Command::new("python3")
        .arg(pp().join("disc-art/poster/fill_mist.py"))
        .args([&path, &prefix, &seed.to_string()]))?;
    let bytes = std::fs::read(format!("{prefix}_disc_grey.png")).map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", B64.encode(bytes)))
}

// ---------- drive ----------

fn flat(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// What is in the drive. kind: none | cd | dvd | other. blank: true/false. mid: DVD media ID.
#[tauri::command(async)]
fn disc_info() -> Value {
    if !std::path::Path::new(DEV).exists() {
        return json!({"kind": "nodrive", "blank": false, "mid": "", "note": "Drive not plugged in."});
    }
    let d = Command::new("timeout").args(["30", "dvd+rw-mediainfo", DEV]).output();
    let d = d.map(|o| format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))).unwrap_or_default();
    if d.contains("Mounted Media:") && d.contains("DVD") {
        let line = |k: &str| d.lines().find(|l| l.trim_start().starts_with(k)).map(|l| flat(l.split_once(':').map(|x| x.1).unwrap_or(""))).unwrap_or_default();
        return json!({
            "kind": "dvd",
            "media": line("Mounted Media"),
            "mid": line("Media ID"),
            "blank": line("Disc status") == "blank",
            "note": format!("{} · {} · {}", line("Mounted Media"), line("Media ID"), line("Disc status")),
        });
    }
    let c = Command::new("timeout").args(["40", "cdrdao", "disk-info", "--device", DEV]).output();
    let c = c.map(|o| format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))).unwrap_or_default();
    let f = flat(&c);
    if f.contains("CD-R empty : yes") {
        let rw = f.contains("CD-RW : yes");
        return json!({"kind": "cd", "blank": true, "mid": "", "rw": rw, "note": if rw {"blank CD-RW"} else {"blank CD-R"}});
    }
    if f.contains("CD-R empty : no") {
        return json!({"kind": "cd", "blank": false, "mid": "", "note": "CD already written"});
    }
    if f.contains("Unit not ready") || d.contains("no media") || d.contains("not ready") {
        return json!({"kind": "none", "blank": false, "mid": "", "note": "No disc in the drive."});
    }
    json!({"kind": "other", "blank": false, "mid": "", "note": "Could not read the disc."})
}

/// Seconds since the last burn ended (null if none this session). The drive fails when hot.
#[tauri::command]
fn rest_secs(st: State<St>) -> Option<u64> {
    st.last_burn.lock().unwrap().map(|t| t.elapsed().as_secs())
}

/// Run a burn with sleep and lid-close blocked, stream every line to the page as "log" events.
/// Fails if the tool exits non-zero OR prints a failure line (growisofs can exit 0 after a failed write).
fn burn(app: &AppHandle, st: &St, args: Vec<String>) -> Result<(), String> {
    {
        let mut b = st.burning.lock().unwrap();
        if *b {
            return Err("A burn is already running.".into());
        }
        *b = true;
    }
    let res = (|| {
        let mut child = Command::new("systemd-inhibit")
            .args(["--what=sleep:idle:handle-lid-switch", "--why=burning a disc", "sh", "-c", "\"$@\" 2>&1", "sh"])
            .args(&args)
            .stdout(Stdio::piped())
            .stdin(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut out = child.stdout.take().unwrap();
        let (mut buf, mut line, mut all) = ([0u8; 4096], Vec::new(), String::new());
        loop {
            let n = out.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            for &b in &buf[..n] {
                // wodim/growisofs redraw progress with \r
                if b == b'\n' || b == b'\r' {
                    if !line.is_empty() {
                        let s = String::from_utf8_lossy(&line).to_string();
                        let _ = app.emit("log", &s);
                        all.push_str(&s);
                        all.push('\n');
                        line.clear();
                    }
                } else {
                    line.push(b);
                }
            }
        }
        let ok = child.wait().map(|s| s.success()).unwrap_or(false);
        let low = all.to_lowercase();
        let bad = ["write failed", ":-(", "fatal error", "burn failed", "opc failed", "input/output error"];
        if !ok || bad.iter().any(|b| low.contains(b)) {
            return Err("Burn failed. Read the log. Do not try to resume this disc.".into());
        }
        Ok(())
    })();
    *st.last_burn.lock().unwrap() = Some(Instant::now());
    *st.burning.lock().unwrap() = false;
    res
}

#[derive(Deserialize)]
struct Track {
    wav: String,
    title: String,
    artists: String,
}

/// Audio CD. Writes a cdda2wav-style .inf next to each WAV when CD-Text is on (wodim -text -useinfo).
#[tauri::command(async)]
fn burn_audio(app: AppHandle, st: State<St>, tracks: Vec<Track>, album: String, cdtext: bool) -> Result<String, String> {
    if tracks.is_empty() {
        return Err("No songs.".into());
    }
    let mut args: Vec<String> = ["wodim", "-v", &format!("dev={DEV}"), "speed=16", "-dao", "-audio", "-pad"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    if cdtext {
        args.push("-text".into());
        args.push("-useinfo".into());
        let q = |s: &str| s.replace('\'', "");
        let mut start = 0u64;
        for (i, t) in tracks.iter().enumerate() {
            let len = std::fs::metadata(&t.wav).map_err(|e| format!("{}: {e}", t.wav))?.len().saturating_sub(44);
            let secs = len.div_ceil(2352);
            let inf = format!(
                "Albumperformer= 'Various'\nPerformer= '{}'\nAlbumtitle= '{}'\nTracktitle= '{}'\nTracknumber= {}\nTrackstart= {}\nTracklength= {}, 0\nPre-emphasis= no\nChannels= 2\nCopy_permitted= once\nEndianess= little\nIndex= 0\n",
                q(&t.artists), q(&album), q(&t.title), i + 1, start, secs
            );
            start += secs + 150;
            std::fs::write(PathBuf::from(&t.wav).with_extension("inf"), inf).map_err(|e| e.to_string())?;
        }
    }
    args.extend(tracks.iter().map(|t| t.wav.clone()));
    burn(&app, &st, args)?;
    // Closed disc = "Appendable : no" (recipe step 7)
    let info = run(Command::new("timeout").args(["60", "cdrdao", "disk-info", "--device", DEV])).unwrap_or_else(|e| e);
    Ok(if flat(&info).contains("Appendable : no") { "Written and closed. Ready to play.".into() } else { format!("Burn ended, but the disc check did not say closed:\n{info}") })
}

/// Picture burn. media: cd (cdimage, Verbatim CD-R CMC) or dvd (DiscImageStudio, Verbatim DVD-R MCC 03RG20).
#[tauri::command(async)]
fn burn_picture(app: AppHandle, st: State<St>, path: String, media: String) -> Result<String, String> {
    let script = match media.as_str() {
        "cd" => pp().join("cdimage/burn-picture.sh"),
        "dvd" => pp().join("dis-cli/burn-dvd.sh"),
        _ => return Err("media must be cd or dvd".into()),
    };
    burn(&app, &st, vec![script.to_string_lossy().into(), path])?;
    Ok("Written. Look at it in a dark room with a phone torch held low to the side.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names() {
        assert_eq!(safe("a/b:c?.wav"), "a_b_c_.wav");
        assert_eq!(safe("../x"), "_x");
        assert_eq!(pct("a b&c"), "a%20b%26c");
    }
    #[test]
    #[ignore]
    fn chaptered_youtube() {
        let p = playlist("https://www.youtube.com/watch?v=FOMWgFlmo-8".into()).unwrap();
        let source = p["tracks"].as_array().unwrap();
        assert_eq!(source.len(), 10);
        let tracks: Vec<Chapter> = source.iter().map(|t| Chapter {
            name: t["title"].as_str().unwrap().into(),
            start: t["chapter"]["start"].as_f64().unwrap(),
            end: t["chapter"]["end"].as_f64().unwrap(),
        }).collect();
        let r = fetch_chapters(
            "_chaptertest".into(),
            source[0]["url"].as_str().unwrap().into(),
            p["name"].as_str().unwrap().into(),
            tracks,
        ).unwrap();
        assert_eq!(r.len(), source.len());
        for (t, r) in source.iter().zip(&r) {
            let expected = t["chapter"]["end"].as_f64().unwrap() - t["chapter"]["start"].as_f64().unwrap();
            assert!((r["secs"].as_f64().unwrap() - expected).abs() < 0.2);
        }
    }

    // network + disk: cargo test -- --ignored --nocapture
    #[test]
    #[ignore]
    fn pipeline() {
        let p = playlist("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x".into()).unwrap();
        let t = &p["tracks"][3];
        println!("{t}");
        let q = format!("{} {}", t["artists"].as_str().unwrap().split(',').next().unwrap(), t["title"].as_str().unwrap());
        let hits = search(q.clone(), "yt".into()).unwrap();
        assert!(!hits.is_empty());
        println!("{:?}", hits.iter().map(|h| (&h["title"], &h["secs"])).collect::<Vec<_>>());
        let r = fetch_song("_selftest".into(), hits[0]["url"].as_str().unwrap().into(), "test song".into()).unwrap();
        println!("{r}");
        assert!(r["secs"].as_f64().unwrap() > 60.0);
    }
}

fn main() {
    tauri::Builder::default()
        .manage(St::default())
        .invoke_handler(tauri::generate_handler![
            playlist, search, fetch_song, fetch_chapters, play, stop, list_projects, save_project, load_project, save_png, mist, disc_info,
            rest_secs, burn_audio, burn_picture
        ])
        .run(tauri::generate_context!())
        .expect("burner failed to start");
}
