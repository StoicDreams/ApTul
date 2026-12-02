<webui-data data-page-title="Join Videos" data-page-subtitle="Merge Clips into One Video" data-page-description="Join videos end to end into one file, without re-encoding when the clips match. Reorder the clips first. Free, and nothing is uploaded."></webui-data>

<webui-quote theme="title">
Put several clips together into one video. Clips from the same phone or camera are joined without re-encoding, so it takes seconds and loses nothing; clips that differ are re-encoded to match the first. Your videos never leave your device.
</webui-quote>

<app-video-converter tool="merge"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Add Videos**: Choose or drop two or more videos, all at once or a few at a time.
1. **Put Them in Order**: Move clips up or down, or take one out, with the buttons beside each.
1. **Join and Download**: The tool says whether it can copy the clips or must re-encode them, and why.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **No Quality Loss**: Clips with the same codec and settings, such as from one phone, are joined exactly as they are.
- **Mixed Clips Too**: Clips of different sizes or formats are re-encoded to the first clip's size, with black bars around clips of another shape.
- **Sound Kept in Step**: A clip with no sound gets silence, so later clips stay in sync.
- **Clean Seams**: Each clip starts on a key frame, so the joined video seeks smoothly.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### Why were my clips re-encoded?

Copying needs every clip to have the same codec, picture size, and codec settings. Clips from different phones, apps, or settings usually differ, so they are re-encoded to match the first.

### Can I add a transition between clips?

Not yet. Clips are joined directly, one after another.

### Is there a limit to how many clips?

No set limit. Very long videos take longer when they need re-encoding.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
