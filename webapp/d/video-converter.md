<webui-data data-page-title="Video Converter" data-page-subtitle="Resize, Convert, and Clean Videos" data-page-description="Convert MP4, MOV, WebM, MKV, and MPEG-TS videos, upscale to 4K, double the frame rate, extract audio, and strip location metadata, in your browser."></webui-data>

<webui-quote theme="title">
Change a video's resolution, frame rate, audio, or file type, upscale it to 1440p or 4K, or just remove its metadata. Your video is converted in your browser and never uploaded. Every converted video has its unnecessary metadata removed, such as where it was filmed and the phone or camera used.
</webui-quote>

<app-video-converter></app-video-converter>

## How It Works

<webui-page-segment elevation="10">
1. **Choose a Video**: Pick or drop an MP4, MOV, M4V, WebM, MKV, or MPEG-TS (.ts, .mts, .m2ts) file. The tool lists the metadata it found, such as GPS location, camera details, dates, chapters, and attached files.
1. **Choose What to Change**: Pick MP4, MOV, WebM, or MKV, or save the audio alone as M4A, WebM audio, or WAV. Choose a smaller resolution or upscale to 1440p or 4K, lower or double the frame rate, and choose mono or stereo audio, or no audio. Change nothing to remove only the metadata.
1. **Convert**: Removing metadata only takes a moment, because the video and audio are copied as they are. Changing the resolution or audio re-encodes that part, which takes longer for long videos.
1. **Download**: Check the result in the player, name the file, and download it.
</webui-page-segment>

### Key Features

<webui-page-segment elevation="10">
- **Metadata Removed**: Location, camera and phone make and model, software, creation dates, titles, comments, and data other apps add are removed from every video. The rotation and everything playback needs are kept.
- **No Quality Loss When Cleaning**: When nothing else changes, the video and audio are copied exactly, so the picture and sound are untouched.
- **Only What Changes Is Re-encoded**: Change the audio to mono, and the video is still copied untouched, and the other way around. Changing the format copies the video and audio too, whenever the new format can hold them.
- **Private**: Your video is read and converted on your device, using your browser's own video tools. Nothing is uploaded, so even large or personal videos stay private.
- **Upscale to 1440p or 4K**: Videos are enlarged with sharp resampling on your device's graphics chip, keeping edges crisp without halos.
- **Double the Frame Rate**: Turn 30 fps into 60 fps, or 24 into 48, with new frames made by motion interpolation, so motion looks smoother.
- **Audio Only**: Save just the soundtrack as M4A or WebM audio, copied without loss when it can be, or as uncompressed WAV.
- **Camcorder and Streaming Files**: Reads MPEG-TS files from camcorders and recorders (.ts, .mts, .m2ts) and fragmented MP4s from streaming tools, and saves them as normal files that play and seek everywhere.
- **Large Files**: Videos are read a part at a time, not loaded into memory whole.
</webui-page-segment>

<app-ad-slot name="content"></app-ad-slot>

## Frequently Asked Questions

<webui-page-segment elevation="10">

### Is my video uploaded?

No. The video is read and converted by your browser on your device, and the new file is made there too.

### What metadata is removed?

Everything that isn't needed to play the video: GPS location, the make and model of the phone or camera, its software version, creation and change dates, titles, comments, keywords, and data that editing apps and cameras add, such as XMP. Tracks that only hold metadata, like location over time or timecode, are removed too. The rotation, the video and audio, and their timing are kept.

### Does the converted video say anything about Ap Tul?

Yes. The file's encoder field says ApTul - aptul.com, and its comment says Edited with ApTul - aptul.com. They are the only metadata added.

### Which video formats can I use?

MP4, MOV, and M4V videos from phones, cameras, and editing apps, WebM and MKV videos, including screen and browser recordings, and MPEG-TS files (.ts, .mts, .m2ts) with H.264 video and AAC or MP3 audio, such as those from camcorders. Older formats such as AVI, WMV, and FLV aren't supported, because browsers can't decode them. Changing the resolution or audio needs your browser to decode the video: current versions of Chrome, Edge, Firefox, and Safari handle H.264, VP9, and AV1. Removing metadata works without decoding, so it works for HEVC videos from iPhones too.

### How does upscaling work?

The tool enlarges each frame with Lanczos resampling, which keeps edges sharper than ordinary scaling, then sharpens it, but never past the brightest or darkest pixel nearby, so no halos appear around edges. It runs on your device's graphics chip, so it is quick. It can't add detail the original never recorded: a blurry 480p video becomes a cleaner, larger blurry video, not a true 4K one.

### How does doubling the frame rate work?

For each pair of frames, the tool works out how each part of the picture moved, then draws a new frame with everything halfway along, a method called motion interpolation. Moving things stay solid rather than showing two faded copies, and a cut to a new scene repeats the last frame rather than mixing the two. Fast or chaotic motion, such as spray, confetti, or things passing in front of each other, can show small warped spots. Only frame rates of 60 fps or less can be doubled.

### Why is my video re-encoded when I only changed the format?

Each format holds only some kinds of video and audio. WebM holds VP8, VP9, and AV1 video with Opus or Vorbis audio, so an H.264 video becomes VP9 and AAC audio becomes Opus. MP4 and MOV hold H.264, HEVC, and AV1 video with AAC or Opus audio, so a VP9 video becomes H.264. MKV holds all of these, so converting to MKV never re-encodes. The tool says what it will re-encode, and why, before you convert.

### Why was my audio saved as Opus?

Some browsers, such as Chrome on Linux, can't encode AAC audio. When you change the audio in one of them, it is saved as Opus, which current players handle. On Windows or a Mac, Chrome and Edge save AAC, as does Safari. When you keep the original audio, it is copied as it is.

### How do I get just the audio from a video?

Choose M4A, WebM audio, or WAV under Audio only. M4A copies AAC audio exactly, and WebM audio copies Opus. WAV is uncompressed, so it is much larger, but every audio app opens it.

### What does lowering the frame rate do?

It keeps evenly spaced frames and drops the rest, so 60 fps becomes 30 by keeping every other frame. Motion looks less smooth, but the file is smaller. The video is re-encoded to do this.

### Why is the converted video larger than the original?

Re-encoding at the same or a similar resolution can make a larger file than the original, especially from a phone, which compresses video very efficiently. Upscaling and doubling the frame rate make much larger files, since there are more pixels and more frames to store. Removing metadata only, or choosing a lower resolution, usually makes it smaller.

</webui-page-segment>

<app-ad-slot name="footer"></app-ad-slot>

<app-related-tools></app-related-tools>
