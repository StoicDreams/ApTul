<webui-data data-page-title="Compress Video" data-page-subtitle="Make Videos Fit a Size Limit" data-page-description="Compress videos to fit a size limit, such as 10 MB for Discord or 25 MB for email, with the best resolution that fits. Runs in your browser."></webui-data>

<webui-quote theme="title">
Shrink a video to fit a size limit, such as Discord's 10 MB, WhatsApp's 16 MB, or 25 MB for email. The tool works out the sharpest resolution and frame rate that fit, and makes the file again if it comes out too large. Your video never leaves your device.
</webui-quote>

<app-video-converter tool="compress"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a Video**: Pick or drop a video.
1. **Pick a Size**: Choose a limit, or another size in MB.
1. **Compress and Download**: The tool says the resolution and bitrate it will use, then makes the video to fit.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **Fits the Limit**: The bitrate is worked out from the video's length, and the file is made again, smaller, if it comes out over.
- **Best Picture That Fits**: The resolution and frame rate are lowered only as far as the size needs.
- **Private**: Your video is compressed on your device.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### Why is the picture softer?

Fitting a long video into a few megabytes leaves few bits for each frame, so the tool lowers the resolution to keep it from turning blocky. A shorter video, or a larger limit, keeps more detail. Trim the video first to keep only what matters.

### Why does it say the video is too long?

Below about 40 kbit/s, video becomes unwatchable. The tool says how many megabytes the video needs at least.

### Which format is smallest?

WebM (VP9) is usually smaller than MP4 (H.264) at the same quality, but plays in fewer apps.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
