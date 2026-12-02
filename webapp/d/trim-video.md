<webui-data data-page-title="Trim Video" data-page-subtitle="Cut a Part of a Video, Without Quality Loss" data-page-description="Trim videos to the part you want, instantly and without quality loss, or exactly to the frame. Works with MP4, MOV, WebM, and MKV, in your browser."></webui-data>

<webui-quote theme="title">
Keep only the part of a video you want. A fast cut copies the video as it is, so it takes seconds and loses nothing, and an exact cut starts on the very frame you choose. Your video never leaves your device.
</webui-quote>

<app-video-converter tool="trim"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a Video**: Pick or drop an MP4, MOV, WebM, MKV, or MPEG-TS video.
1. **Pick the Part**: Play it and press Start at the player's time and End at the player's time, or type the times, such as 1:05.5.
1. **Choose the Cut**: Fast copies the video without re-encoding. Exact re-encodes it, so it starts on the exact frame in every format.
1. **Trim and Download**: Check the result in the player and save it.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **No Quality Loss**: A fast cut copies the video and sound exactly.
- **Exact Starts in MP4**: MP4 and MOV start playing exactly at your start time, even with a fast cut.
- **Audio Only**: Save just the sound of the part as M4A, WebM audio, or WAV.
- **Metadata Removed**: Location and phone details are left out.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### What is the difference between Fast and Exact?

A video is stored as key frames, with the frames between them saved as changes. A fast cut copies whole runs from the key frame before your start. MP4 and MOV then start playing at your exact time; WebM and MKV can only start at that key frame, usually a second or two earlier. An exact cut re-encodes the video, so it starts on your frame in every format, but it takes longer.

### Why can't I see the video in the player?

Some formats, such as MKV and MPEG-TS, don't play in browsers. Type the times instead; the trim still works.

### Can I cut out a part in the middle?

Not yet. Trim keeps one part. To remove a middle part, trim the two parts you want to keep.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
