# burner

A small Linux desktop app (Tauri) for making CDs and DVDs.

## Music CD
- Paste a Spotify playlist/album/artist link, a YouTube playlist, or one YouTube video.
- A YouTube video with chapters becomes one track per chapter.
- It finds each song on YouTube, downloads it, and makes CD-ready WAVs (44.1 kHz, 16-bit, even loudness).
- Splits into more than one disc if the songs don't fit.
- Burns an audio CD, with CD-Text if you want it.

Projects are saved in `~/Music/burner/`.

## Picture disc
Design a square picture and burn it to a CD or DVD. This uses two outside scripts:
`~/Desktop/personalProj/cdimage/burn-picture.sh` and `~/Desktop/personalProj/dis-cli/burn-dvd.sh`.

## Needs
`yt-dlp`, `ffmpeg`, `mpv`, `wodim`, `cdrdao`, `curl`, `python3`. The burner drive is `/dev/sr0`.

## Run
```sh
cd src-tauri
cargo run --release
```

Tests: `cargo test`. Network tests: `cargo test -- --ignored`.
