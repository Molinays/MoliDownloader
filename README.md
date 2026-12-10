<div align="center">

<img src="build/icon.png" alt="MoliDowloader icon" width="112" />

# MoliDowloader (Windows)

**UNIVERSAL DOWNLOADER, EDITOR & VIDEO COMPRESSOR**  
**ALL-IN-ONE MULTIMEDIA WORKSTATION**

The ultimate 100% local Windows suite to download from 1000+ sites, trim and edit your clips, and compress them with extreme GPU acceleration.

[![Platform](https://img.shields.io/badge/Platform-Windows_10_%7C_11_(x64)-0078D6?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Molinays/MoliDownloader/releases/latest)
[![Version](https://img.shields.io/badge/Version-v4.9.0-2563EB?style=for-the-badge)](https://github.com/Molinays/MoliDownloader/releases/latest)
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

## What's new in 4.9.0

- **Sign in inside the app.** TikTok, Instagram, Facebook, X, Reddit and Vimeo often show a video only to logged-in people, and Chrome and Edge keep their cookies locked on Windows. The error message now offers "Sign in": the site opens in an app window, the session stays on your PC and the download restarts.
- **yt-dlp stays current.** The app checks for a new yt-dlp every 12 hours, downloads it from the official release and verifies its SHA-256 checksum before using it. It can be turned off in Info.
- **Better downloads.** Vertical videos (TikTok, Shorts, Reels) now follow the chosen quality, files take the video title instead of a piece of the link, playlists keep one file per item and one unavailable item no longer fails the whole list.
- **Safer editor and compressor.** An export or compression can no longer overwrite or delete its own source file.
- **New interface.** Calmer and more readable, with clearer progress, empty and error states.

---

## Previous release notes (3.6.1)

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
- **Local and private:** Editing and compression run entirely on your PC. No cloud uploads, no size limits, no tracking. The network is used to download your links and to update the app and yt-dlp.
- **Zero configuration:** FFmpeg, ffprobe and yt-dlp are bundled. The app detects your hardware and suggests the best settings.

---

## Main features

### 1. Universal downloader
- **Full coverage:** Built-in yt-dlp for 1000+ sites (video up to 4K; audio in MP3, M4A, Opus, FLAC, WAV).
- **Login-only videos:** Sign in inside the app (or use your Firefox cookies) for videos a site shows only to logged-in accounts.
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
npm test       # resolver, download and media test suites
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
