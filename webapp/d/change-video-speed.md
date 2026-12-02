<webui-data data-page-title="Change Video Speed" data-page-subtitle="Speed Up, Slow Down, and Reverse Videos" data-page-description="Speed up videos, make smooth slow motion and time-lapses, or play them backwards, keeping the voice's pitch. Free and private."></webui-data>

<webui-quote theme="title">
Speed up a long video, make smooth slow motion or a time-lapse, or play a video backwards. Voices keep their pitch, and slow motion gets new in-between frames so it stays smooth. Your video never leaves your device.
</webui-quote>

<app-video-converter tool="speed"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a Video**: Pick or drop a video.
1. **Pick a Speed**: From 0.25× slow motion to 16× time-lapse, and play it backwards if you like.
1. **Change and Download**: Check it in the player and save it.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **Natural Voices**: Sped-up and slowed speech keeps its pitch, rather than sounding like a cartoon or a giant.
- **Smooth Slow Motion**: New frames are made between the old ones by motion interpolation, so slow motion doesn't stutter.
- **Reverse**: Play the video, and its sound, backwards.
- **Time-lapse**: 8× and 16× turn long videos into short ones; the sound is left out, as it wouldn't be useful.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### How smooth is the slow motion?

At 0.5×, a 30 fps video still plays at 30 frames a second, as every other frame is made by motion interpolation. Fast, chaotic motion can show small warped spots.

### What happens to the sound?

From 0.25× to 4× it is sped up or slowed to match, keeping its pitch unless you turn that off. Faster than 4×, it is removed.

### Can I reverse a long video?

Yes, though it takes longer: the video is decoded a few frames at a time from the end.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
