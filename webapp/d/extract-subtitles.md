<webui-data data-page-title="Extract Subtitles" data-page-subtitle="Save Subtitle Tracks from MKV and MP4 Videos" data-page-description="Save the subtitle tracks in MKV, WebM, and MP4 videos as SRT or WebVTT files, without changing the video. Runs in your browser."></webui-data>

<webui-quote theme="title">
Pull the subtitles out of a video and save them as an SRT or WebVTT file, to edit, translate, or use with another copy of the video. Your video never leaves your device.
</webui-quote>

<app-video-converter tool="extract-subtitles"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a Video**: Pick or drop an MKV, WebM, or MP4 video. Its subtitle tracks are listed.
1. **Pick a Track and Format**: Choose the language, and SRT or WebVTT.
1. **Extract and Download**: Check the subtitles shown, then save them.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **Text Subtitles**: SRT, WebVTT, ASS, and SSA tracks in MKV and WebM, and timed text (tx3g) and WebVTT in MP4.
- **Any Track**: Videos with several languages list each one.
- **Video Untouched**: Only the subtitles are read; the video isn't changed.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### Why does it say the subtitles are pictures?

DVD and Blu-ray subtitles (VobSub and PGS) are stored as pictures of the words, so they can't be saved as text without reading the pictures.

### Why doesn't it find subtitles I can see?

Subtitles drawn into the picture are part of the video, not a track, so they can't be taken out.

### Are ASS styles kept?

No. ASS tracks are saved as plain text with their times.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
