<webui-data data-page-title="Change Video Audio" data-page-subtitle="Volume, Loudness, and New Soundtracks" data-page-description="Make a video's sound louder or quieter, even it out to a standard loudness, or replace the soundtrack with music. The video is copied as it is."></webui-data>

<webui-quote theme="title">
Fix a video that's too quiet or too loud, bring it to the loudness YouTube and Spotify use, or replace the sound with music. The picture is copied as it is, so only the sound changes. Your video never leaves your device.
</webui-quote>

<app-video-converter tool="audio"></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a Video**: Pick or drop a video.
1. **Choose the Change**: Even out the loudness, turn it up or down, replace the soundtrack with an audio file, or remove it.
1. **Change and Download**: Listen to it in the player and save it.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **Standard Loudness**: Measured the way streaming sites measure it (EBU R128), then brought to -14, -16, or -23 LUFS, never so loud that it clips.
- **New Soundtrack**: Use an MP3, M4A, WAV, or OGG file, repeated to fill the video if it's short, and faded out at the end.
- **Picture Untouched**: The video is copied, not re-encoded, so it doesn't lose any quality.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### What is LUFS?

Loudness Units relative to Full Scale: how loud audio sounds, rather than its peaks. YouTube and Spotify play everything at about -14 LUFS, podcasts aim for -16, and broadcast TV for -23.

### Why isn't it as loud as I asked?

To keep from clipping, the sound is never raised past 1 dB below the loudest a file can hold. Very dynamic audio can reach that before the loudness you chose.

### Can I mix music with the original sound?

Not yet. The new soundtrack replaces the original.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
