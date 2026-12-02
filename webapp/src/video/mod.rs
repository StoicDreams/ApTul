//! Video files, read and written in the worker for the Video Converter. Decoding and encoding are done by the
//! browser (WebCodecs); this module only reads and writes the files around the video and audio.

pub mod gif;
pub mod h264;
pub mod mkv;
pub mod mp4;
pub mod ts;

use crate::prelude::*;
use mp4::{Edit, Kind, OutTrack, Sample};
use serde_json::{json, Value as Json};

/// The number of values per sample in the sample arrays passed to and from the page:
/// offset, size, decode time, composition offset, duration, and sync (1 or 0).
const SAMPLE_FIELDS: usize = 6;

/// An MP4 packed language code as its three letters, such as eng, or und when it isn't one.
fn language(packed: u16) -> String {
    let letters: String = [(packed >> 10) & 31, (packed >> 5) & 31, packed & 31].iter().map(|&c| (c as u8 + 0x60) as char).collect();
    if letters.chars().all(|c| c.is_ascii_lowercase()) { letters } else { "und".into() }
}

fn rotation(matrix: &[i32; 9]) -> i32 {
    let degrees = (matrix[1] as f64).atan2(matrix[0] as f64).to_degrees().round() as i32;
    (degrees + 360) % 360
}

/// The colours an H.264 stream says it uses, from the first sequence parameter set in its avcC description, as JSON
/// with ITU-T H.273 codes, or an empty string when the description has none.
/// ```javascript,ignore
/// const colors = await webui.worker.h264_colors(description); // {"fullRange":true,"primaries":1,"transfer":1,"matrix":1}
/// ```
#[wasm_bindgen]
pub fn h264_colors(description: &[u8]) -> String {
    h264::avcc_sets(description)
        .and_then(|(sps, _)| h264::sps(sps[0]))
        .map(|s| json!({ "fullRange": s.full_range, "primaries": s.primaries, "transfer": s.transfer, "matrix": s.matrix }).to_string())
        .unwrap_or_default()
}

/// A valid avcC description for an H.264 encoder's output, rebuilt from the parameter sets in its first key frame when
/// the encoder's own is malformed, as Firefox's is.
/// ```javascript,ignore
/// description = await webui.worker.h264_repair_avcc(description, firstKeyFrame);
/// ```
#[wasm_bindgen]
pub fn h264_repair_avcc(description: &[u8], key_frame: &[u8]) -> Vec<u8> {
    h264::repair_avcc(description, key_frame)
}

/// Describe an MP4 or MOV movie from its moov box: its tracks and the metadata it carries, as JSON.
/// ```javascript,ignore
/// const movie = JSON.parse(await webui.worker.mp4_read(moovBytes, false));
/// ```
#[wasm_bindgen]
pub fn mp4_read(moov: &[u8], quicktime: bool) -> Result<String, String> {
    let movie = mp4::read_moov(moov, quicktime)?;
    let tracks: Vec<Json> = movie
        .tracks
        .iter()
        .enumerate()
        .map(|(index, t)| {
            let seconds = t.duration as f64 / t.timescale.max(1) as f64;
            // How long it plays: its edit list's length when it has one, which can trim a codec's start-up delay.
            let play_seconds = if t.edits.is_empty() { seconds } else { t.edits.iter().map(|e| e.segment_duration).sum::<u64>() as f64 / movie.timescale.max(1) as f64 };
            json!({
                "index": index,
                "kind": match &t.kind { Kind::Video => "video".to_string(), Kind::Audio => "audio".to_string(), Kind::Other(k) => k.clone() },
                "codec": t.codec,
                "codecString": t.codec_string,
                "description": t.description,
                "codedWidth": t.coded_width,
                "codedHeight": t.coded_height,
                "width": t.width >> 16,
                "height": t.height >> 16,
                "rotation": rotation(&t.matrix),
                "channels": t.channels,
                "sampleRate": t.sample_rate,
                "timescale": t.timescale,
                "seconds": seconds,
                "playSeconds": play_seconds,
                "sampleCount": t.samples.len(),
                "bytes": t.samples.iter().map(|s| s.size as u64).sum::<u64>(),
                "language": language(t.language),
            })
        })
        .collect();
    let seconds = movie.duration as f64 / movie.timescale.max(1) as f64;
    Ok(json!({
        "quicktime": movie.quicktime,
        "fragmented": movie.fragmented,
        "seconds": seconds,
        "metadata": movie.metadata,
        "tracks": tracks,
    })
    .to_string())
}

/// A track's samples, six numbers each: offset, size, decode time, composition offset, duration, and sync.
#[wasm_bindgen]
pub fn mp4_samples(moov: &[u8], quicktime: bool, track: u32) -> Result<Vec<f64>, String> {
    let movie = mp4::read_moov(moov, quicktime)?;
    let track = movie.tracks.get(track as usize).ok_or("There is no such track.")?;
    let mut out = Vec::with_capacity(track.samples.len() * SAMPLE_FIELDS);
    for s in &track.samples {
        out.extend_from_slice(&[s.offset as f64, s.size as f64, s.dts as f64, s.cts as f64, s.duration as f64, if s.sync { 1.0 } else { 0.0 }]);
    }
    Ok(out)
}

/// A sample description for newly encoded video or audio, from the codec and description WebCodecs gives.
#[wasm_bindgen]
pub fn mp4_sample_entry(codec: &str, description: &[u8], width: u16, height: u16, channels: u16, sample_rate: u32) -> Result<Vec<u8>, String> {
    mp4::sample_entry(codec, description, width, height, channels, sample_rate)
}

/// The samples of one track of a fragmented MP4, six numbers each like mp4_samples. `moofs` holds the file's moof
/// boxes one after another, and `offsets` where each starts in the file.
#[wasm_bindgen]
pub fn mp4_fragment_samples(moov: &[u8], quicktime: bool, moofs: &[u8], offsets: Vec<f64>, track: u32) -> Result<Vec<f64>, String> {
    let mut movie = mp4::read_moov(moov, quicktime)?;
    let mut list = Vec::new();
    let mut at = 0usize;
    for offset in offsets {
        if at + 8 > moofs.len() {
            break;
        }
        let size = u32::from_be_bytes(moofs[at..at + 4].try_into().unwrap()) as usize;
        let end = (at + size).min(moofs.len());
        list.push((offset as u64, &moofs[at..end]));
        at = end;
    }
    mp4::read_fragments(&mut movie, moov, &list)?;
    let track = movie.tracks.get(track as usize).ok_or("There is no such track.")?;
    let mut out = Vec::with_capacity(track.samples.len() * SAMPLE_FIELDS);
    for s in &track.samples {
        out.extend_from_slice(&[s.offset as f64, s.size as f64, s.dts as f64, s.cts as f64, s.duration as f64, if s.sync { 1.0 } else { 0.0 }]);
    }
    Ok(out)
}

/// The original sample description of a track, to copy it unchanged.
#[wasm_bindgen]
pub fn mp4_track_entry(moov: &[u8], quicktime: bool, track: u32) -> Result<Vec<u8>, String> {
    let movie = mp4::read_moov(moov, quicktime)?;
    Ok(movie.tracks.get(track as usize).ok_or("There is no such track.")?.sample_entry.clone())
}

/// Write the header of a new MP4 or MOV file.
///
/// `spec` is JSON: `{ quicktime, tracks: [{ video, timescale, language, matrix, width, height, entryLength,
/// sampleCount, edits: [[segmentDuration, mediaTime, rate]], editTimescale }] }`. `entries` holds each track's
/// sample description, one after another, and `samples` each track's samples in decode order, six numbers each
/// (the offset is ignored). Returns the header's length as 4 bytes, the header, then the order to write the
/// samples in, as runs of three 32-bit numbers: track, first sample, and count.
#[wasm_bindgen]
pub fn mp4_header(spec: &str, entries: &[u8], samples: &[f64]) -> Result<Vec<u8>, String> {
    let spec: Json = serde_json::from_str(spec).map_err(|e| format!("Bad header settings: {e}"))?;
    let quicktime = spec["quicktime"].as_bool().unwrap_or(false);
    let brand = spec["brand"].as_str().unwrap_or(if quicktime { "mov" } else { "mp4" }).to_string();
    let list = spec["tracks"].as_array().ok_or("Bad header settings: no tracks.")?;
    let mut tracks = Vec::new();
    let mut entry_at = 0usize;
    let mut sample_at = 0usize;
    for t in list {
        let entry_length = t["entryLength"].as_u64().unwrap_or(0) as usize;
        let count = t["sampleCount"].as_u64().unwrap_or(0) as usize;
        if entry_at + entry_length > entries.len() || (sample_at + count) * SAMPLE_FIELDS > samples.len() {
            return Err("Bad header settings: the tracks don't match the data given.".into());
        }
        let mut matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
        if let Some(values) = t["matrix"].as_array() {
            for (i, v) in values.iter().take(9).enumerate() {
                matrix[i] = v.as_i64().unwrap_or(0) as i32;
            }
        }
        let edits = t["edits"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|e| Some(Edit { segment_duration: e[0].as_u64()?, media_time: e[1].as_i64()?, rate: e[2].as_i64().unwrap_or(0x10000) as i32 }))
                    .collect()
            })
            .unwrap_or_default();
        let samples = (sample_at..sample_at + count)
            .map(|i| {
                let v = &samples[i * SAMPLE_FIELDS..(i + 1) * SAMPLE_FIELDS];
                Sample { offset: 0, size: v[1] as u32, dts: v[2] as u64, cts: v[3] as i64, duration: v[4] as u32, sync: v[5] != 0.0 }
            })
            .collect();
        tracks.push(OutTrack {
            video: t["video"].as_bool().unwrap_or(false),
            timescale: t["timescale"].as_u64().unwrap_or(1000) as u32,
            language: t["language"].as_u64().unwrap_or(0x55c4) as u16,
            matrix,
            width: t["width"].as_u64().unwrap_or(0) as u32,
            height: t["height"].as_u64().unwrap_or(0) as u32,
            sample_entry: entries[entry_at..entry_at + entry_length].to_vec(),
            samples,
            edits,
            edit_timescale: t["editTimescale"].as_u64().unwrap_or(1000) as u32,
        });
        entry_at += entry_length;
        sample_at += count;
    }
    let (header, runs) = mp4::write_header(&tracks, &brand);
    let mut out = Vec::with_capacity(4 + header.len() + runs.len() * 12);
    out.extend_from_slice(&(header.len() as u32).to_be_bytes());
    out.extend_from_slice(&header);
    for run in runs {
        out.extend_from_slice(&run.track.to_be_bytes());
        out.extend_from_slice(&run.first.to_be_bytes());
        out.extend_from_slice(&run.count.to_be_bytes());
    }
    Ok(out)
}

/// The settings a kept track needs for mp4_header: its language, matrix, size, and edit list, as JSON.
#[wasm_bindgen]
pub fn mp4_track_settings(moov: &[u8], quicktime: bool, track: u32) -> Result<String, String> {
    let movie = mp4::read_moov(moov, quicktime)?;
    let t = movie.tracks.get(track as usize).ok_or("There is no such track.")?;
    Ok(json!({
        "video": t.kind == Kind::Video,
        "timescale": t.timescale,
        "language": t.language,
        "matrix": t.matrix,
        "width": t.width,
        "height": t.height,
        "edits": t.edits.iter().map(|e| json!([e.segment_duration, e.media_time, e.rate])).collect::<Vec<_>>(),
        "editTimescale": movie.timescale,
    })
    .to_string())
}

// ---------------------------------------------------------------- WebM and MKV

thread_local! {
    /// The WebM or MKV file being read. The page feeds it the file a chunk at a time, so it lives between calls.
    static MKV: std::cell::RefCell<mkv::Reader> = std::cell::RefCell::new(mkv::Reader::default());
}

/// Start reading a new WebM or MKV file.
#[wasm_bindgen]
pub fn mkv_begin() {
    MKV.with(|r| *r.borrow_mut() = mkv::Reader::default());
}

/// Read a chunk of the file that starts at `offset`. Returns where to read next and how many bytes that read needs
/// at least, or -1 when the file has been read to its end.
#[wasm_bindgen]
pub fn mkv_feed(chunk: &[u8], offset: f64) -> Result<Vec<f64>, String> {
    MKV.with(|r| match r.borrow_mut().feed(chunk, offset as u64)? {
        Some((next, need)) => Ok(vec![next as f64, need as f64]),
        None => Ok(vec![-1.0, 0.0]),
    })
}

/// Finish reading, and describe the file: its tracks and the metadata it carries, as JSON.
#[wasm_bindgen]
pub fn mkv_finish() -> String {
    MKV.with(|r| {
        let mut r = r.borrow_mut();
        r.finish();
        let scale = r.timestamp_scale as f64 / 1e9;
        let tracks: Vec<Json> = r
            .tracks
            .iter()
            .enumerate()
            .map(|(index, t)| {
                let (codec_string, description) = mkv::Reader::codec(t);
                let end = t.frames.iter().map(|f| f.pts + f.duration as i64).max().unwrap_or(0);
                let start = t.frames.iter().map(|f| f.pts).min().unwrap_or(0);
                let seconds = (end - start).max(0) as f64 * scale;
                let rotation = ((-(t.roll.round() as i32)) % 360 + 360) % 360;
                json!({
                    "index": index,
                    "kind": match t.kind { 1 => "video".to_string(), 2 => "audio".to_string(), k => format!("type {k}") },
                    "codec": t.codec_id,
                    "codecString": codec_string,
                    "description": description,
                    "codedWidth": t.width,
                    "codedHeight": t.height,
                    "width": if t.display_width > 0 { t.display_width } else { t.width },
                    "height": if t.display_height > 0 { t.display_height } else { t.height },
                    "rotation": rotation,
                    "channels": t.channels,
                    "sampleRate": t.sample_rate,
                    "codecDelayUs": t.codec_delay as f64 / 1000.0,
                    "seekPreRollUs": t.seek_pre_roll as f64 / 1000.0,
                    "language": t.language,
                    "seconds": seconds,
                    "playSeconds": seconds,
                    "sampleCount": t.frames.len(),
                    "bytes": t.frames.iter().map(|f| f.size as u64).sum::<u64>(),
                })
            })
            .collect();
        let seconds = if r.duration > 0.0 { r.duration * scale } else { tracks.iter().map(|t| t["seconds"].as_f64().unwrap_or(0.0)).fold(0.0, f64::max) };
        json!({ "docType": r.doc_type, "seconds": seconds, "metadata": r.metadata, "tracks": tracks }).to_string()
    })
}

/// A track's frames from the file just read, six numbers each: offset, size, presentation time in microseconds,
/// 0, duration in microseconds (0 when the file doesn't say), and key frame (1 or 0).
#[wasm_bindgen]
pub fn mkv_samples(track: u32) -> Result<Vec<f64>, String> {
    MKV.with(|r| {
        let r = r.borrow();
        let t = r.tracks.get(track as usize).ok_or("There is no such track.")?;
        let us = r.timestamp_scale as f64 / 1000.0;
        let mut out = Vec::with_capacity(t.frames.len() * SAMPLE_FIELDS);
        for f in &t.frames {
            out.extend_from_slice(&[f.offset as f64, f.size as f64, (f.pts as f64 * us).round(), 0.0, (f.duration as f64 * us).round(), if f.key { 1.0 } else { 0.0 }]);
        }
        Ok(out)
    })
}

/// Lay out a new WebM or MKV file.
///
/// `spec` is JSON: `{ webm, tracks: [{ video, codec, privateLength, language, width, height, displayWidth,
/// displayHeight, rotation, sampleRate, channels, codecDelayNs, seekPreRollNs, sampleCount }] }`, where `codec` is a
/// WebCodecs codec string. `privates` holds each track's codec private data, one after another, and `samples` each
/// track's frames in decode order, six numbers each (offset ignored, size, presentation time in microseconds, 0,
/// duration in microseconds, key). Returns the file as parts: 0, a 32-bit length, and bytes to write; or 1, then a
/// 32-bit track and frame index to put that frame's data in.
#[wasm_bindgen]
pub fn mkv_write(spec: &str, privates: &[u8], samples: &[f64]) -> Result<Vec<u8>, String> {
    let spec: Json = serde_json::from_str(spec).map_err(|e| format!("Bad file settings: {e}"))?;
    let webm = spec["webm"].as_bool().unwrap_or(false);
    let list = spec["tracks"].as_array().ok_or("Bad file settings: no tracks.")?;
    let mut tracks = Vec::new();
    let mut private_at = 0usize;
    let mut sample_at = 0usize;
    for t in list {
        let codec = t["codec"].as_str().unwrap_or("");
        let codec_id = mkv::codec_id(codec).ok_or_else(|| format!("{codec} can't be written to WebM or MKV."))?;
        if webm && !matches!(codec_id, "V_VP8" | "V_VP9" | "V_AV1" | "A_OPUS" | "A_VORBIS") {
            return Err(format!("WebM can't hold {codec}."));
        }
        let private_length = t["privateLength"].as_u64().unwrap_or(0) as usize;
        let count = t["sampleCount"].as_u64().unwrap_or(0) as usize;
        if private_at + private_length > privates.len() || (sample_at + count) * SAMPLE_FIELDS > samples.len() {
            return Err("Bad file settings: the tracks don't match the data given.".into());
        }
        let frames = (sample_at..sample_at + count)
            .map(|i| {
                let v = &samples[i * SAMPLE_FIELDS..(i + 1) * SAMPLE_FIELDS];
                (v[1] as u32, v[2] as i64, v[4] as i64, v[5] != 0.0)
            })
            .collect();
        tracks.push(mkv::OutTrack {
            video: t["video"].as_bool().unwrap_or(false),
            codec_id: codec_id.to_string(),
            private: privates[private_at..private_at + private_length].to_vec(),
            language: t["language"].as_str().unwrap_or("und").to_string(),
            width: t["width"].as_u64().unwrap_or(0),
            height: t["height"].as_u64().unwrap_or(0),
            display_width: t["displayWidth"].as_u64().unwrap_or(0),
            display_height: t["displayHeight"].as_u64().unwrap_or(0),
            rotation: t["rotation"].as_i64().unwrap_or(0) as i32,
            sample_rate: t["sampleRate"].as_f64().unwrap_or(48000.0),
            channels: t["channels"].as_u64().unwrap_or(0),
            codec_delay: t["codecDelayNs"].as_u64().unwrap_or(0),
            seek_pre_roll: t["seekPreRollNs"].as_u64().unwrap_or(0),
            default_duration: 0,
            frames,
        });
        private_at += private_length;
        sample_at += count;
    }
    let mut out = Vec::new();
    for part in mkv::write(&tracks, webm) {
        match part {
            mkv::Part::Bytes(b) => {
                out.push(0);
                out.extend_from_slice(&(b.len() as u32).to_be_bytes());
                out.extend_from_slice(&b);
            }
            mkv::Part::Frame(t, i) => {
                out.push(1);
                out.extend_from_slice(&t.to_be_bytes());
                out.extend_from_slice(&i.to_be_bytes());
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- MPEG transport streams

thread_local! {
    /// The transport stream being read, fed a chunk at a time like WebM and MKV.
    static TS: std::cell::RefCell<ts::Reader> = std::cell::RefCell::new(ts::Reader::default());
}

/// Start reading a new MPEG transport stream.
#[wasm_bindgen]
pub fn ts_begin() {
    TS.with(|r| *r.borrow_mut() = ts::Reader::default());
}

/// Read a chunk of the file that starts at `offset`. Returns where to read next, as 8 bytes (a little-endian
/// float), then the frames finished in this chunk, each as: track (1 byte), key (1 byte), presentation time,
/// decode time, and duration in microseconds (little-endian floats), size (4 bytes, little-endian), and its bytes.
#[wasm_bindgen]
pub fn ts_feed(chunk: &[u8], offset: f64) -> Result<Vec<u8>, String> {
    TS.with(|r| {
        let mut r = r.borrow_mut();
        let next = r.feed(chunk, offset as u64)?;
        let mut out = (next as f64).to_le_bytes().to_vec();
        out.extend(r.take_frames());
        Ok(out)
    })
}

/// Finish reading: the last frames, in the same form as ts_feed (without the next offset).
#[wasm_bindgen]
pub fn ts_finish() -> Vec<u8> {
    TS.with(|r| {
        let mut r = r.borrow_mut();
        r.finish();
        r.take_frames()
    })
}

/// Describe the transport stream just read: its usable tracks (by their index in the frames), the metadata it
/// carries, and the tracks left out, as JSON.
#[wasm_bindgen]
pub fn ts_info() -> String {
    TS.with(|r| {
        let r = r.borrow();
        let tracks: Vec<Json> = r
            .usable()
            .into_iter()
            .map(|index| {
                let t = &r.tracks[index];
                let start = t.frames.iter().map(|f| f.1).min().unwrap_or(0);
                let end = t.frames.iter().map(|f| f.1 + f.3).max().unwrap_or(0);
                let video = t.stream_type == 0x1b;
                let seconds = if video {
                    // Video frames carry no duration, so use the frame spacing.
                    let n = t.frames.len() as f64;
                    let span = (end - start) as f64 / 1e6;
                    if n > 1.0 { span * n / (n - 1.0) } else { span }
                } else {
                    (end - start) as f64 / 1e6
                };
                json!({
                    "index": index,
                    "kind": if video { "video" } else { "audio" },
                    "codec": t.codec_string,
                    "codecString": t.codec_string,
                    "description": t.description,
                    "codedWidth": t.width,
                    "codedHeight": t.height,
                    "width": t.width,
                    "height": t.height,
                    "rotation": 0,
                    "channels": t.channels,
                    "sampleRate": t.sample_rate,
                    "language": "und",
                    "seconds": seconds,
                    "playSeconds": seconds,
                    "sampleCount": t.frames.len(),
                    "bytes": t.frames.iter().map(|f| f.0 as u64).sum::<u64>(),
                })
            })
            .collect();
        json!({ "tracks": tracks, "metadata": r.metadata, "skipped": r.skipped }).to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_MP4: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.mp4");

    fn moov(file: &[u8]) -> &[u8] {
        let mut pos = 0;
        while pos + 8 <= file.len() {
            let size = u32::from_be_bytes(file[pos..pos + 4].try_into().unwrap()) as usize;
            if &file[pos + 4..pos + 8] == b"moov" {
                return &file[pos..pos + size];
            }
            pos += size;
        }
        panic!("no moov");
    }

    #[test]
    fn the_page_can_remux_through_the_worker_functions() {
        // The same calls the page makes: read, then a header from each track's settings, entry, and samples.
        let m = moov(SAMPLE_MP4);
        let movie: Json = serde_json::from_str(&mp4_read(m, false).unwrap()).unwrap();
        assert_eq!(movie["tracks"].as_array().unwrap().len(), 2);
        assert_eq!(movie["tracks"][0]["rotation"], 0);
        let mut tracks = Vec::new();
        let mut entries = Vec::new();
        let mut samples = Vec::new();
        for i in 0..2u32 {
            let mut settings: Json = serde_json::from_str(&mp4_track_settings(m, false, i).unwrap()).unwrap();
            let entry = mp4_track_entry(m, false, i).unwrap();
            let s = mp4_samples(m, false, i).unwrap();
            settings["entryLength"] = json!(entry.len());
            settings["sampleCount"] = json!(s.len() / SAMPLE_FIELDS);
            tracks.push(settings);
            entries.extend_from_slice(&entry);
            samples.extend_from_slice(&s);
        }
        let out = mp4_header(&json!({ "quicktime": false, "tracks": tracks }).to_string(), &entries, &samples).unwrap();
        let length = u32::from_be_bytes(out[..4].try_into().unwrap()) as usize;
        let header = &out[4..4 + length];
        assert_eq!(&header[4..8], b"ftyp");
        let runs = &out[4 + length..];
        assert_eq!(runs.len() % 12, 0);
        let total: u32 = runs.chunks(12).map(|r| u32::from_be_bytes(r[8..12].try_into().unwrap())).sum();
        assert_eq!(total as usize, samples.len() / SAMPLE_FIELDS);
    }

    #[test]
    fn the_page_can_read_and_write_webm_through_the_worker_functions() {
        const WEBM: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.webm");
        mkv_begin();
        let mut at = 0usize;
        let mut need = 0usize;
        while at < WEBM.len() {
            let end = (at + 4096usize.max(need)).min(WEBM.len());
            let next = mkv_feed(&WEBM[at..end], at as f64).unwrap();
            if next[0] < 0.0 {
                break;
            }
            at = next[0] as usize;
            need = next[1] as usize;
        }
        let info: Json = serde_json::from_str(&mkv_finish()).unwrap();
        assert_eq!(info["docType"], "webm");
        assert_eq!(info["tracks"][0]["codecString"], "vp09.00.10.08");
        assert_eq!(info["tracks"][1]["codecString"], "opus");
        let mut specs = Vec::new();
        let mut privates = Vec::new();
        let mut samples = Vec::new();
        for i in 0..2u32 {
            let t = &info["tracks"][i as usize];
            let description: Vec<u8> = t["description"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u8).collect();
            let s = mkv_samples(i).unwrap();
            specs.push(json!({ "video": t["kind"] == "video", "codec": t["codecString"], "privateLength": description.len(), "width": t["codedWidth"], "height": t["codedHeight"], "sampleRate": t["sampleRate"], "channels": t["channels"], "sampleCount": s.len() / SAMPLE_FIELDS }));
            privates.extend(description);
            samples.extend(s);
        }
        let out = mkv_write(&json!({ "webm": true, "tracks": specs }).to_string(), &privates, &samples).unwrap();
        let frames = {
            let mut n = 0;
            let mut i = 0;
            while i < out.len() {
                if out[i] == 0 {
                    i += 5 + u32::from_be_bytes(out[i + 1..i + 5].try_into().unwrap()) as usize;
                } else {
                    n += 1;
                    i += 9;
                }
            }
            n
        };
        assert_eq!(frames, samples.len() / SAMPLE_FIELDS);
        // WebM refuses codecs it can't hold.
        let bad = json!({ "webm": true, "tracks": [{ "video": true, "codec": "avc1.64001f", "sampleCount": 0 }] });
        assert!(mkv_write(&bad.to_string(), &[], &[]).unwrap_err().contains("WebM can't hold"));
    }

    #[test]
    fn languages_unpack_to_letters() {
        assert_eq!(language(0x55c4), "und");
        assert_eq!(language(0x15c7), "eng");
        assert_eq!(language(0), "und");
    }

    #[test]
    fn rotation_comes_from_the_matrix() {
        assert_eq!(rotation(&[0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]), 0);
        assert_eq!(rotation(&[0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000]), 90);
        assert_eq!(rotation(&[-0x10000, 0, 0, 0, -0x10000, 0, 0, 0, 0x40000000]), 180);
    }
}

// ---------------------------------------------------------------- GIF

thread_local! {
    /// The GIF being written, a frame at a time.
    static GIF_OUT: std::cell::RefCell<Option<gif::Encoder>> = const { std::cell::RefCell::new(None) };
    /// The GIF being read, a frame at a time.
    static GIF_IN: std::cell::RefCell<Option<gif::Decoder>> = const { std::cell::RefCell::new(None) };
}

/// Start writing an animated GIF of this size that loops `loops` times (0 = forever). Returns its first bytes.
/// ```javascript,ignore
/// await webui.worker.gif_begin(480, 270, 0);
/// ```
#[wasm_bindgen]
pub fn gif_begin(width: u16, height: u16, loops: u16) {
    GIF_OUT.with(|g| *g.borrow_mut() = Some(gif::Encoder::new(width, height, loops)));
}

/// Add a frame of RGBA pixels shown for `delay` hundredths of a second. Returns the bytes ready so far.
#[wasm_bindgen]
pub fn gif_add(rgba: &[u8], delay: u16) -> Result<Vec<u8>, String> {
    GIF_OUT.with(|g| g.borrow_mut().as_mut().ok_or_else(|| "No GIF has been started.".to_string())?.add(rgba, delay))
}

/// End the GIF. Returns its last bytes.
#[wasm_bindgen]
pub fn gif_finish() -> Vec<u8> {
    GIF_OUT.with(|g| g.borrow_mut().take().map(|mut e| e.finish()).unwrap_or_default())
}

/// Open a GIF to read its frames: its size, loop count, and each frame's delay in hundredths of a second, as JSON.
/// ```javascript,ignore
/// const info = JSON.parse(await webui.worker.gif_open(bytes)); // {"width":320,"height":240,"loops":0,"delays":[10,10]}
/// ```
#[wasm_bindgen]
pub fn gif_open(bytes: &[u8]) -> Result<String, String> {
    let d = gif::Decoder::new(bytes.to_vec())?;
    let info = json!({ "width": d.width, "height": d.height, "loops": d.loops, "delays": d.frames.iter().map(|f| f.delay).collect::<Vec<_>>() }).to_string();
    GIF_IN.with(|g| *g.borrow_mut() = Some(d));
    Ok(info)
}

/// The open GIF's next frame, as a whole RGBA picture, transparent where nothing has been drawn.
#[wasm_bindgen]
pub fn gif_next() -> Result<Vec<u8>, String> {
    GIF_IN.with(|g| g.borrow_mut().as_mut().ok_or_else(|| "No GIF is open.".to_string())?.next_frame())
}
