<div align="center">

<img src="build/icon.png" alt="MoliDowloader icon" width="112" />

# MoliDowloader (Windows)

**UNIVERSAL DOWNLOADER, EDITOR & VIDEO COMPRESSOR**  
**ALL-IN-ONE MULTIMEDIA WORKSTATION**

The ultimate 100% local Windows suite to download from 1000+ sites, trim and edit your clips, and compress them with extreme GPU acceleration.

[![Platform](https://img.shields.io/badge/Platform-Windows_10_%7C_11_(x64)-0078D6?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Molinays/MoliDownloader/releases/latest)
[![Version](https://img.shields.io/badge/Version-v5.1.0-2563EB?style=for-the-badge)](https://github.com/Molinays/MoliDownloader/releases/latest)
[![Engine](https://img.shields.io/badge/yt--dlp_%2B_FFmpeg-Native-1E293B?style=for-the-badge)](https://ffmpeg.org)
[![License](https://img.shields.io/badge/License-MIT-10B981?style=for-the-badge)](LICENSE)

<br />

### Download MoliDowloader

[![Download Setup](https://img.shields.io/badge/Download_Installer-MoliDowloader_Setup-2563EB?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Molinays/MoliDownloader/releases/latest)  
[![Download Portable](https://img.shields.io/badge/Download_Portable-MoliDowloader_Portable-64748B?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Molinays/MoliDownloader/releases/latest)

| Package | Format | Architecture | Direct Link |
| :--- | :--- | :--- | :--- |
| **Windows Installer** | NSIS Setup `.exe` | Windows 10 / 11 (x64) | [Go to Releases](https://github.com/Molinays/MoliDownloader/releases/latest) |
| **Standalone Portable** | Portable `.exe` | Windows 10 / 11 (x64) | [Go to Releases](https://github.com/Molinays/MoliDownloader/releases/latest) |

*No installation required for the portable build. The installer includes the built-in auto-updater, which downloads new versions automatically.*

</div>

---

## What's new in 5.1

- **Your videos stay where they are.** Downloading the audio of a title you already had as a video used to delete that video. It no longer does.
- **Complete playlists.** With long playlist or album names, every track now gets its own file.
- **Cancel all.** One button stops a whole playlist or Spotify album, and cancelling a search frees its slot right away.
- **More careful compression.** The app asks before replacing a file, keeps vertical videos at full size and accepts 10-bit sources with NVIDIA H.264.
- **Safer.** Pop-ups and permissions are blocked while the app looks for a video, outside yt-dlp configuration files are ignored, and FFmpeg is checked against its published checksum.
- **Twitch recordings** follow the quality you choose.

---

## What was new in 5.0

- **TikTok works again.** TikTok now asks for a login even for public videos. The app finds a closed browser where you are signed in and uses that session by itself. Open browsers, whose cookies Windows keeps locked, are skipped instead of retried. If no browser has a session, press "Accedi a TikTok" once: the site opens in an app window and the download restarts by itself.
- **Faster downloads.** The bundled yt-dlp is now the folder build, which starts in about 0.5 s instead of 1.6 s, and every link succeeds on the first try. Measured on real links: YouTube 8.4 s → 4.5 s, TikTok 15 s → 5.5 s, SoundCloud 6.4 s → 1.7 s.
- **Clear errors right away.** A video blocked in your country is recognized in a few seconds, instead of after 8 attempts and two minutes.
- **Same interface, darker.** Deeper blacks, square corners, the same blue accent.
- **Italian interface.** Every screen, message and the guide are now in Italian.

---

## What was new in 4.9.0

- **New interface.**
- **Download fixes.**
- **Sign in to sites from inside the app.**
- **yt-dlp updates itself**, with checksum verification.
- **Safer editor:** exporting no longer deletes the source video when the output has the same name.

---

## What was new in 3.6.1

- **New minimal icon.** A flat blue tile with a single download glyph: sharp at 16 px in the taskbar and clean at 512 px on the desktop.
- **English documentation and website.** README, site pages and the store copy now use one language throughout.
- **Cleaner repository.** One-off development scripts and stale build artifacts were removed, so the project is smaller and easier to follow.

---

## What was new in 3.6.0

- **Public TikTok without login.** The app reads TikTok's official public player data and downloads the best MP4 directly, without a watermark and without signing in. Private or restricted videos still use cookies.
- **Cookies from every browser and profile.** Chrome, Edge, Brave, Vivaldi, Chromium, Opera and Firefox are detected together with their real profiles; each profile is tried with the matching User-Agent, so TikTok and other sites no longer reject the session. A protected or locked profile does not stop the others.
- **yt-dlp 2026.11.23 bundled**, and the newest binary is picked automatically between the packaged one and the one downloaded by the app.
- **Better paths and messages**: emoji and accented filenames are kept intact, and the app explains clearly when an open browser is locking its cookies.

---

## Why MoliDowloader?

- **All in one:** You do not need 10 different programs. Download, trim, edit and compress from the same window.
- **Universal download:** Over 1000 sites (YouTube, TikTok, Instagram, X, Twitch and more) up to 4K and many audio formats, with playlists, subtitles and SponsorBlock.
- **Real hardware acceleration:** Real scans and tests of your GPUs (NVENC, QSV, AMF, VideoToolbox), using the graphics card for compressions up to 4x faster.
- **100% local and private:** Everything runs offline on your PC. No cloud uploads, no size limits, no tracking.
- **Zero configuration:** FFmpeg, ffprobe and yt-dlp are bundled. The app detects your hardware and suggests the best settings.

---

## Main features

### 1. Universal downloader
- **Full coverage:** Built-in yt-dlp for 1000+ sites (video up to 4K; audio in MP3, M4A, Opus, FLAC, WAV).
- **Protected sites:** Built-in resolution for protected players such as StreamingCommunity and VixCloud, with automatic HLS stream extraction.
- **Advanced options:** Playlists, subtitles, metadata and thumbnail embedding, SponsorBlock, geo-bypass, proxy, cookies from every browser and profile (with a matching User-Agent), and speed limiting.

### 2. Video and audio editor
- **Full timeline:** Trim, split, drag-and-drop reordering, speed (0.5x - 2x), volume (0-200%), fade in/out and background music.
- **Preview and shortcuts:** Preview the whole edit, keyboard shortcuts (Space, S to split, Ctrl+Z to undo) and an interactive waveform.
- **Flexible export:** MP4, MKV, M4A. Original resolution, 1080p, 720p or vertical formats (9:16 for Reels and TikTok).

### 3. HandBrake-style compressor
- **Multiple encoders:** x264, x265, VP9, AV1 and hardware acceleration (NVENC, QSV, AMF).
- **Full control:** CRF, variable/constant bitrate, two passes, auto crop, deinterlace, noise reduction, volume normalization and subtitle burn-in.
- **Estimate and target:** Live final-size estimate and a "Target size" mode (for example to keep a video inside Discord or other social limits).

---

## System requirements

| Component | Requirement |
| :--- | :--- |
| **Operating system** | Windows 10 / 11 (64-bit) |
| **Dependencies** | None (FFmpeg, yt-dlp and ffprobe are bundled with the app) |
| **Hardware** | A dedicated GPU (NVIDIA, AMD or Intel) is recommended for accelerated compression |

---

## Build from source

```bash
npm install
npm start      # run the app
npm test       # resolver test suite
npm run dist   # build installer and portable exe into release/
```

Requirements: Node.js 22+ and npm. The Windows build targets x64 and produces `release/MoliDowloader-Setup-<version>.exe` plus `release/MoliDowloader-<version>.exe`.

---

## License and terms

MoliDowloader is distributed under the **MIT** license.

- **Personal and commercial use:** You are free to use the application for your own projects.
- **Source code:** This public repository distributes **only the executables**. The source code is not public.
- Full legal details are in the [LICENSE](LICENSE) document.

---

<div align="center">
  
**Copyright © 2026 Molinays. All rights reserved.**
  
*Third-party dependencies (yt-dlp, FFmpeg, Electron) keep their respective licenses.*

</div>
