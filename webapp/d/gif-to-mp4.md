<webui-data data-page-title="GIF to MP4" data-page-subtitle="Turn Animated GIFs into Videos" data-page-description="Convert animated GIFs to MP4 or WebM videos, which are much smaller and play everywhere, with each frame shown for its own time."></webui-data>

<webui-quote theme="title">
Turn an animated GIF into a video, often a tenth of its size, for sites and apps that take videos, or to play it more than once. Your GIF never leaves your device.
</webui-quote>

<app-video-converter tool="gif-to-video"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a GIF**: Pick or drop an animated GIF.
1. **Choose the Video**: MP4 (H.264) plays everywhere; WebM (VP9) is smaller. Play the GIF once or several times.
1. **Make and Download**: Watch the video, then save it.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **Much Smaller**: Video compression is far better than GIF's, especially for photos and long animations.
- **Timing Kept**: Each frame is shown for as long as the GIF says, as browsers show it.
- **Transparency**: See-through parts are shown on white or black, since videos can't be see-through.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### Why is the video so much smaller?

GIF stores each frame with at most 256 colors and simple compression. Video codecs predict each frame from the ones before, which takes far less space.

### Why is the video a pixel bigger or smaller?

Videos need even widths and heights, so an odd-sized GIF is stretched by a pixel.

### Can the video loop?

Videos don't loop by themselves, but sites that play GIF-like videos loop them. You can also play the GIF several times in the video.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
