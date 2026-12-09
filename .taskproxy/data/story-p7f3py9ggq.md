---
id: "p7f3py9ggq"
type: "story"
name: "Ap Tul can't join videos, work with subtitles, or record the screen"
tags:
  - "problem:ap-tul-can-t-join-videos-work-with-subtitles-or-record-the-screen"
order: "3j"
created: "2026-12-09T23:30:00Z"
updated: "2026-12-09T23:30:00Z"
problem: "ed57ybpgzc"
solutions: ["x7h4m51b25"]
---

## Problem

### Summary

Video tools planned for Ap Tul, built on the shared video engine (`webapp/wc/video-engine.js`) as tool modes of `app-video-converter`.

### Who

Ap Tul visitors editing video in their browser.

## Implemented

### Join Videos, the subtitle tools and Screen Recorder

#### Summary

- **Merge videos** (2026-12-01): Join Videos (`/merge-videos`). Clips that share codecs and settings are copied; others are re-encoded to the first clip's size, with black bars around clips of another shape and silence where a clip has no sound.
- **Subtitles** (2026-12-01): Subtitle Converter (`/subtitle-converter`: SRT and WebVTT both ways, ASS and SSA in, timing shift), Extract Subtitles (`/extract-subtitles`: MKV and WebM text tracks, MP4 timed text and WebVTT), and Burn In Subtitles (`/burn-subtitles`: from a file or the video's own track).
- **Screen recorder** (2026-12-01): Screen Recorder (`/screen-recorder`), saved as MP4 or WebM. Browsers choose the color range themselves: Chrome records full range, correctly tagged as BT.709, which Chrome, VLC, mpv, and phones play correctly. There is no way to ask a browser for limited range, so the earlier goal of limited range can't be met in the browser.
