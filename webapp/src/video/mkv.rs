//! WebM and MKV (Matroska) files: read the tracks and where each frame is, list the metadata the file carries, and
//! write new files that keep only what playback needs.
//!
//! Matroska spreads its frames through the whole file in clusters, so the reader is fed the file a chunk at a time and
//! says where to read next, skipping over frame data it doesn't need. It handles clusters and segments of unknown size,
//! which live recordings and screen recorders write. Like the MP4 code, frame data is never copied here: the writer
//! returns the bytes that go around each frame, and the page puts the frames in from the original file or an encoder.

use super::mp4::{av1_codec_string, hevc_codec_string, key_name, push_unique, COMMENT, TOOL};

// Element IDs, with their length marker bits, as Matroska writes them.
const EBML: u32 = 0x1A45DFA3;
const DOC_TYPE: u32 = 0x4282;
const SEGMENT: u32 = 0x18538067;
const SEEK_HEAD: u32 = 0x114D9B74;
const SEEK: u32 = 0x4DBB;
const SEEK_ID: u32 = 0x53AB;
const SEEK_POSITION: u32 = 0x53AC;
const INFO: u32 = 0x1549A966;
const TIMESTAMP_SCALE: u32 = 0x2AD7B1;
const DURATION: u32 = 0x4489;
const TITLE: u32 = 0x7BA9;
const DATE_UTC: u32 = 0x4461;
const MUXING_APP: u32 = 0x4D80;
const WRITING_APP: u32 = 0x5741;
const TRACKS: u32 = 0x1654AE6B;
const TRACK_ENTRY: u32 = 0xAE;
const TRACK_NUMBER: u32 = 0xD7;
const TRACK_UID: u32 = 0x73C5;
const TRACK_TYPE: u32 = 0x83;
const FLAG_LACING: u32 = 0x9C;
const CODEC_ID: u32 = 0x86;
const CODEC_PRIVATE: u32 = 0x63A2;
const DEFAULT_DURATION: u32 = 0x23E383;
const CODEC_DELAY: u32 = 0x56AA;
const SEEK_PRE_ROLL: u32 = 0x56BB;
const LANGUAGE: u32 = 0x22B59C;
const TRACK_NAME: u32 = 0x536E;
const VIDEO: u32 = 0xE0;
const PIXEL_WIDTH: u32 = 0xB0;
const PIXEL_HEIGHT: u32 = 0xBA;
const DISPLAY_WIDTH: u32 = 0x54B0;
const DISPLAY_HEIGHT: u32 = 0x54BA;
const PROJECTION: u32 = 0x7670;
const PROJECTION_POSE_ROLL: u32 = 0x7675;
const AUDIO: u32 = 0xE1;
const SAMPLING_FREQUENCY: u32 = 0xB5;
const CHANNELS: u32 = 0x9F;
const CLUSTER: u32 = 0x1F43B675;
const CLUSTER_TIMESTAMP: u32 = 0xE7;
const SIMPLE_BLOCK: u32 = 0xA3;
const BLOCK_GROUP: u32 = 0xA0;
const BLOCK: u32 = 0xA1;
const BLOCK_DURATION: u32 = 0x9B;
const REFERENCE_BLOCK: u32 = 0xFB;
const CUES: u32 = 0x1C53BB6B;
const CUE_POINT: u32 = 0xBB;
const CUE_TIME: u32 = 0xB3;
const CUE_TRACK_POSITIONS: u32 = 0xB7;
const CUE_TRACK: u32 = 0xF7;
const CUE_CLUSTER_POSITION: u32 = 0xF1;
const TAGS: u32 = 0x1254C367;
const TAG: u32 = 0x7373;
const TARGETS: u32 = 0x63C0;
const SIMPLE_TAG: u32 = 0x67C8;
const TAG_NAME: u32 = 0x45A3;
const TAG_STRING: u32 = 0x4487;
const CHAPTERS: u32 = 0x1043A770;
const ATTACHMENTS: u32 = 0x1941A469;

/// Children a cluster can have. Any other element ends a cluster of unknown size.
const CLUSTER_CHILDREN: [u32; 9] = [CLUSTER_TIMESTAMP, 0x5854, 0xA7, 0xAB, SIMPLE_BLOCK, BLOCK_GROUP, 0xAF, 0xBF, 0xEC];
const GROUP_CHILDREN: [u32; 8] = [BLOCK, BLOCK_DURATION, REFERENCE_BLOCK, 0xA2, 0x75A1, 0xFA, 0xFD, 0xA4];

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Frame {
    pub offset: u64,
    pub size: u32,
    /// Presentation time, in the file's timestamp ticks.
    pub pts: i64,
    /// In ticks, or 0 when the file doesn't say.
    pub duration: u64,
    pub key: bool,
}

#[derive(Debug, Clone, Default)]
pub struct MkvTrack {
    pub number: u64,
    /// 1 video, 2 audio, 0x11 subtitles, and so on.
    pub kind: u64,
    pub codec_id: String,
    pub private: Vec<u8>,
    pub default_duration: u64,
    pub codec_delay: u64,
    pub seek_pre_roll: u64,
    pub language: String,
    pub width: u64,
    pub height: u64,
    pub display_width: u64,
    pub display_height: u64,
    pub roll: f64,
    pub sample_rate: f64,
    pub channels: u64,
    pub frames: Vec<Frame>,
}

/// A WebM or MKV file read so far.
#[derive(Debug, Clone)]
pub struct Reader {
    pub doc_type: String,
    /// Nanoseconds per timestamp tick.
    pub timestamp_scale: u64,
    pub duration: f64,
    pub metadata: Vec<String>,
    pub tracks: Vec<MkvTrack>,
    /// Open elements: ID and end, or None for unknown size.
    stack: Vec<(u32, Option<u64>)>,
    cluster_time: i64,
    pos: u64,
    group: Option<(u64, Vec<(u64, u32)>, i64, bool, u64)>,
    pub done: bool,
}

impl Default for Reader {
    fn default() -> Self {
        Self { doc_type: String::new(), timestamp_scale: 1_000_000, duration: 0.0, metadata: Vec::new(), tracks: Vec::new(), stack: Vec::new(), cluster_time: 0, pos: 0, group: None, done: false }
    }
}

/// Read an element ID (keeping its marker bits) at `at`, with its length.
fn read_id(b: &[u8], at: usize) -> Option<(u32, usize)> {
    let first = *b.get(at)?;
    let len = first.leading_zeros() as usize + 1;
    if len > 4 || at + len > b.len() {
        return None;
    }
    Some((b[at..at + len].iter().fold(0u32, |v, &x| (v << 8) | x as u32), len))
}

/// Read a size (variable length number) at `at`: its value, or None when it means unknown size, and its length.
fn read_size(b: &[u8], at: usize) -> Option<(Option<u64>, usize)> {
    let first = *b.get(at)?;
    if first == 0 {
        return None;
    }
    let len = first.leading_zeros() as usize + 1;
    if at + len > b.len() {
        return None;
    }
    let mut value = (first as u64) & (0xffu64 >> len);
    for &x in &b[at + 1..at + len] {
        value = (value << 8) | x as u64;
    }
    let all_ones = (1u64 << (7 * len)) - 1;
    Some((if value == all_ones { None } else { Some(value) }, len))
}

fn uint(b: &[u8]) -> u64 {
    b.iter().take(8).fold(0u64, |v, &x| (v << 8) | x as u64)
}

fn float(b: &[u8]) -> f64 {
    match b.len() {
        4 => f32::from_be_bytes(b.try_into().unwrap()) as f64,
        8 => f64::from_be_bytes(b.try_into().unwrap()),
        _ => 0.0,
    }
}

/// The children of a master element whose bytes are all in hand: (id, data).
fn children(b: &[u8]) -> Vec<(u32, &[u8])> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < b.len() {
        let Some((id, id_len)) = read_id(b, at) else { break };
        let Some((size, size_len)) = read_size(b, at + id_len) else { break };
        let start = at + id_len + size_len;
        let end = size.map(|s| start + s as usize).unwrap_or(b.len()).min(b.len());
        out.push((id, &b[start..end]));
        at = end;
    }
    out
}

impl Reader {
    /// Read from a chunk of the file that starts at `chunk_offset`. Returns where to read next, and how many bytes
    /// that read needs at least, or None when the file has been read to its end.
    pub fn feed(&mut self, chunk: &[u8], chunk_offset: u64) -> Result<Option<(u64, usize)>, String> {
        let chunk_end = chunk_offset + chunk.len() as u64;
        loop {
            if self.done {
                return Ok(None);
            }
            let p = self.pos;
            // Close elements that end here.
            while let Some(&(id, Some(end))) = self.stack.last() {
                if p < end {
                    break;
                }
                self.stack.pop();
                if id == BLOCK_GROUP {
                    self.finish_group();
                }
            }
            if p < chunk_offset || p >= chunk_end {
                return Ok(Some((p, 0)));
            }
            let at = (p - chunk_offset) as usize;
            let (id, id_len) = match read_id(chunk, at) {
                Some(v) => v,
                None if chunk.len() - at < 12 => return Ok(Some((p, 12))),
                None => return Err("The video file is damaged: an element has a bad ID.".into()),
            };
            let (size, size_len) = match read_size(chunk, at + id_len) {
                Some(v) => v,
                None if chunk.len() - at < 12 => return Ok(Some((p, 12))),
                None => return Err("The video file is damaged: an element has a bad size.".into()),
            };
            // An element that isn't a child ends a cluster or block group of unknown size.
            if let Some(&(open, None)) = self.stack.last() {
                let ends = match open {
                    CLUSTER => !CLUSTER_CHILDREN.contains(&id),
                    BLOCK_GROUP => !GROUP_CHILDREN.contains(&id),
                    SEGMENT => id == EBML,
                    _ => false,
                };
                if ends {
                    self.stack.pop();
                    if open == BLOCK_GROUP {
                        self.finish_group();
                    }
                    continue;
                }
            }
            let header = id_len + size_len;
            let data_start = p + header as u64;
            let whole = size.map(|s| header + s as usize);
            // Elements read in full, which must all be in this chunk.
            let need_all = matches!(id, EBML | INFO | TRACKS | TAGS | CLUSTER_TIMESTAMP | BLOCK_DURATION | REFERENCE_BLOCK);
            if need_all {
                let Some(whole) = whole else { return Err("The video file is damaged: a header element has no size.".into()) };
                if chunk.len() - at < whole {
                    return Ok(Some((p, whole)));
                }
            }
            let data = |len: usize| &chunk[at + header..(at + header + len).min(chunk.len())];
            match id {
                EBML => {
                    for (child, value) in children(data(whole.unwrap() - header)) {
                        if child == DOC_TYPE {
                            self.doc_type = String::from_utf8_lossy(value).trim_end_matches('\0').to_string();
                        }
                    }
                    self.pos = p + whole.unwrap() as u64;
                }
                SEGMENT | CLUSTER | BLOCK_GROUP => {
                    if id == CLUSTER && self.stack.last().map(|s| s.0) == Some(CLUSTER) {
                        self.stack.pop();
                    }
                    if id == BLOCK_GROUP {
                        self.group = Some((0, Vec::new(), 0, true, 0));
                    }
                    self.stack.push((id, size.map(|s| data_start + s)));
                    self.pos = data_start;
                }
                INFO => {
                    self.read_info(data(whole.unwrap() - header));
                    self.pos = p + whole.unwrap() as u64;
                }
                TRACKS => {
                    self.read_tracks(data(whole.unwrap() - header));
                    self.pos = p + whole.unwrap() as u64;
                }
                TAGS => {
                    self.read_tags(data(whole.unwrap() - header));
                    self.pos = p + whole.unwrap() as u64;
                }
                CLUSTER_TIMESTAMP => {
                    self.cluster_time = uint(data(whole.unwrap() - header)) as i64;
                    self.pos = p + whole.unwrap() as u64;
                }
                SIMPLE_BLOCK | BLOCK => {
                    let size = size.ok_or("The video file is damaged: a block has no size.")?;
                    // The block header: track, time, flags, and lace sizes when laced. Laced blocks are small, so
                    // those are read whole.
                    let laced = chunk.get(at + header + 3..).is_some() && {
                        let flag_at = at + header + read_size(chunk, at + header).map(|v| v.1).unwrap_or(1) + 2;
                        chunk.get(flag_at).map(|f| f & 0x06 != 0).unwrap_or(false)
                    };
                    let needed = if laced { header + size as usize } else { header + (size as usize).min(16) };
                    if chunk.len() - at < needed {
                        return Ok(Some((p, needed)));
                    }
                    self.read_block(id, &chunk[at + header..(at + header + size as usize).min(chunk.len())], data_start, size)?;
                    self.pos = data_start + size;
                }
                BLOCK_DURATION => {
                    if let Some(group) = &mut self.group {
                        group.4 = uint(data(whole.unwrap() - header));
                    }
                    self.pos = p + whole.unwrap() as u64;
                }
                REFERENCE_BLOCK => {
                    if let Some(group) = &mut self.group {
                        group.3 = false;
                    }
                    self.pos = p + whole.unwrap() as u64;
                }
                _ => {
                    match id {
                        CHAPTERS => push_unique(&mut self.metadata, "Chapters"),
                        ATTACHMENTS => push_unique(&mut self.metadata, "Attached files (such as cover images or fonts)"),
                        _ => {}
                    }
                    let size = size.ok_or("The video file has an element of unknown size that can't be skipped.")?;
                    self.pos = data_start + size;
                }
            }
        }
    }

    fn read_info(&mut self, b: &[u8]) {
        for (id, value) in children(b) {
            match id {
                TIMESTAMP_SCALE => self.timestamp_scale = uint(value).max(1),
                DURATION => self.duration = float(value),
                TITLE => push_unique(&mut self.metadata, "Title"),
                DATE_UTC => push_unique(&mut self.metadata, "Creation date"),
                MUXING_APP | WRITING_APP => push_unique(&mut self.metadata, "Software or encoder name"),
                _ => {}
            }
        }
    }

    fn read_tracks(&mut self, b: &[u8]) {
        for (id, entry) in children(b) {
            if id != TRACK_ENTRY {
                continue;
            }
            let mut t = MkvTrack { language: "und".into(), ..Default::default() };
            for (id, value) in children(entry) {
                match id {
                    TRACK_NUMBER => t.number = uint(value),
                    TRACK_TYPE => t.kind = uint(value),
                    CODEC_ID => t.codec_id = String::from_utf8_lossy(value).trim_end_matches('\0').to_string(),
                    CODEC_PRIVATE => t.private = value.to_vec(),
                    DEFAULT_DURATION => t.default_duration = uint(value),
                    CODEC_DELAY => t.codec_delay = uint(value),
                    SEEK_PRE_ROLL => t.seek_pre_roll = uint(value),
                    LANGUAGE => t.language = String::from_utf8_lossy(value).trim_end_matches('\0').to_string(),
                    TRACK_NAME => push_unique(&mut self.metadata, "Track names"),
                    VIDEO => {
                        for (id, value) in children(value) {
                            match id {
                                PIXEL_WIDTH => t.width = uint(value),
                                PIXEL_HEIGHT => t.height = uint(value),
                                DISPLAY_WIDTH => t.display_width = uint(value),
                                DISPLAY_HEIGHT => t.display_height = uint(value),
                                PROJECTION => {
                                    for (id, value) in children(value) {
                                        if id == PROJECTION_POSE_ROLL {
                                            t.roll = float(value);
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    AUDIO => {
                        for (id, value) in children(value) {
                            match id {
                                SAMPLING_FREQUENCY => t.sample_rate = float(value),
                                CHANNELS => t.channels = uint(value),
                                _ => {}
                            }
                        }
                    }
                    _ => {}
                }
            }
            if t.kind == 1 || t.kind == 2 {
                if t.kind == 2 && t.channels == 0 {
                    t.channels = 1;
                }
                if t.kind == 2 && t.sample_rate == 0.0 {
                    t.sample_rate = 8000.0;
                }
            } else {
                push_unique(&mut self.metadata, match t.kind {
                    0x11 => "Subtitle or caption track",
                    0x21 => "Menu button track",
                    0x12 | 0x20 => "Timed metadata track",
                    _ => "Other track",
                });
            }
            self.tracks.push(t);
        }
    }

    fn read_tags(&mut self, b: &[u8]) {
        let mut any = false;
        for (id, tag) in children(b) {
            if id != TAG {
                continue;
            }
            for (id, simple) in children(tag) {
                if id != SIMPLE_TAG {
                    continue;
                }
                for (id, value) in children(simple) {
                    if id == TAG_NAME {
                        any = true;
                        let name = String::from_utf8_lossy(value).to_ascii_lowercase();
                        push_unique(&mut self.metadata, match name.as_str() {
                            "comment" | "description" | "summary" | "synopsis" => "Comment or description".to_string(),
                            "title" => "Title".to_string(),
                            "artist" | "author" | "director" | "composer" => "Author".to_string(),
                            "copyright" => "Copyright notice".to_string(),
                            "duration" | "_statistics_tags" | "_statistics_writing_app" | "_statistics_writing_date_utc" | "bps" | "number_of_frames" | "number_of_bytes" => "Statistics tags (such as the writing app and date)".to_string(),
                            other => key_name(other),
                        });
                    }
                }
            }
        }
        if !any {
            push_unique(&mut self.metadata, "Tags");
        }
    }

    /// Record the frames of a SimpleBlock or a Block. `b` holds at least the block header, and the whole block when
    /// it is laced.
    fn read_block(&mut self, id: u32, b: &[u8], data_start: u64, size: u64) -> Result<(), String> {
        let (track, track_len) = read_size(b, 0).ok_or("The video file is damaged: a block has a bad track number.")?;
        let track = track.unwrap_or(0);
        let h = track_len;
        if b.len() < h + 3 {
            return Err("The video file is damaged: a block is cut short.".into());
        }
        let time = self.cluster_time + i16::from_be_bytes([b[h], b[h + 1]]) as i64;
        let flags = b[h + 2];
        let key = id == SIMPLE_BLOCK && flags & 0x80 != 0;
        let lacing = (flags >> 1) & 3;
        let mut at = h + 3;
        let payload = size as usize;
        let mut sizes: Vec<usize> = Vec::new();
        if lacing == 0 {
            sizes.push(payload - at);
        } else {
            let count = *b.get(at).ok_or("The video file is damaged: a laced block is cut short.")? as usize + 1;
            at += 1;
            match lacing {
                1 => {
                    // Xiph lacing: each size as a run of 255s and a final byte.
                    for _ in 0..count - 1 {
                        let mut n = 0usize;
                        loop {
                            let v = *b.get(at).ok_or("The video file is damaged: a laced block is cut short.")?;
                            at += 1;
                            n += v as usize;
                            if v != 255 {
                                break;
                            }
                        }
                        sizes.push(n);
                    }
                }
                3 => {
                    // EBML lacing: the first size, then signed differences.
                    let (first, len) = read_size(b, at).ok_or("The video file is damaged: a laced block is cut short.")?;
                    at += len;
                    let mut n = first.unwrap_or(0) as i64;
                    sizes.push(n as usize);
                    for _ in 1..count - 1 {
                        let (raw, len) = read_size(b, at).ok_or("The video file is damaged: a laced block is cut short.")?;
                        at += len;
                        let bias = (1i64 << (7 * len - 1)) - 1;
                        n += raw.unwrap_or(0) as i64 - bias;
                        sizes.push(n.max(0) as usize);
                    }
                }
                _ => {
                    // Fixed lacing: equal sizes.
                    let each = (payload - at) / count;
                    sizes = vec![each; count - 1];
                }
            }
            let used: usize = sizes.iter().sum();
            sizes.push(payload.saturating_sub(at + used));
        }
        let Some(index) = self.tracks.iter().position(|t| t.number == track) else { return Ok(()) };
        let default_ticks = self.tracks[index].default_duration / self.timestamp_scale.max(1);
        let mut offset = data_start + at as u64;
        let mut frames = Vec::new();
        for (i, &n) in sizes.iter().enumerate() {
            frames.push((offset, n as u32, time + (i as u64 * default_ticks) as i64));
            offset += n as u64;
        }
        if id == SIMPLE_BLOCK {
            let audio = self.tracks[index].kind == 2;
            for (offset, size, pts) in frames {
                self.tracks[index].frames.push(Frame { offset, size, pts, duration: if sizes.len() > 1 { default_ticks } else { 0 }, key: key || audio });
            }
        } else if let Some(group) = &mut self.group {
            group.0 = track;
            group.1 = frames.iter().map(|f| (f.0, f.1)).collect();
            group.2 = time;
        }
        Ok(())
    }

    fn finish_group(&mut self) {
        let Some((track, frames, time, key, duration)) = self.group.take() else { return };
        let Some(index) = self.tracks.iter().position(|t| t.number == track) else { return };
        let audio = self.tracks[index].kind == 2;
        let count = frames.len().max(1) as u64;
        for (i, (offset, size)) in frames.into_iter().enumerate() {
            let each = duration / count;
            self.tracks[index].frames.push(Frame { offset, size, pts: time + (i as u64 * each) as i64, duration: each, key: key || audio });
        }
    }

    /// Call once the whole file has been fed.
    pub fn finish(&mut self) {
        self.finish_group();
        self.done = true;
    }

    /// The WebCodecs codec string and description for a track.
    pub fn codec(t: &MkvTrack) -> (String, Vec<u8>) {
        let p = &t.private;
        match t.codec_id.as_str() {
            "V_VP8" => ("vp8".into(), Vec::new()),
            "V_VP9" => {
                // CodecPrivate may list profile (1), level (2), and bit depth (3).
                let (mut profile, mut level, mut bits) = (0u8, 10u8, 8u8);
                let mut i = 0;
                while i + 2 < p.len() {
                    let (id, len) = (p[i], p[i + 1] as usize);
                    if i + 2 + len > p.len() {
                        break;
                    }
                    let v = p[i + 2];
                    match id {
                        1 => profile = v,
                        2 => level = v,
                        3 => bits = v,
                        _ => {}
                    }
                    i += 2 + len;
                }
                (format!("vp09.{profile:02}.{level:02}.{bits:02}"), Vec::new())
            }
            "V_AV1" => (av1_codec_string(p), p.clone()),
            "V_MPEG4/ISO/AVC" => (if p.len() >= 4 { format!("avc1.{:02x}{:02x}{:02x}", p[1], p[2], p[3]) } else { "avc1".into() }, p.clone()),
            "V_MPEGH/ISO/HEVC" => (hevc_codec_string("hvc1", p), p.clone()),
            "A_OPUS" => ("opus".into(), p.clone()),
            "A_VORBIS" => ("vorbis".into(), p.clone()),
            "A_FLAC" => ("flac".into(), p.clone()),
            "A_MPEG/L3" => ("mp3".into(), Vec::new()),
            id if id.starts_with("A_AAC") => {
                let aot = p.first().map(|b| b >> 3).unwrap_or(2);
                (format!("mp4a.40.{}", if aot == 0 { 2 } else { aot }), p.clone())
            }
            "A_PCM/INT/LIT" => ("pcm-s16".into(), Vec::new()),
            _ => (String::new(), Vec::new()),
        }
    }
}

// ---------------------------------------------------------------- writing

fn id_bytes(id: u32) -> Vec<u8> {
    let bytes = id.to_be_bytes();
    let skip = bytes.iter().take_while(|&&b| b == 0).count().min(3);
    bytes[skip..].to_vec()
}

/// A size as an EBML number, as short as possible.
fn size_bytes(n: u64) -> Vec<u8> {
    for len in 1..=8 {
        if n < (1u64 << (7 * len)) - 1 {
            let mut out = vec![0u8; len];
            let mut v = n;
            for i in (0..len).rev() {
                out[i] = v as u8;
                v >>= 8;
            }
            out[0] |= 0x80 >> (len - 1);
            return out;
        }
    }
    unreachable!()
}

/// A size in exactly 8 bytes, used where the size must be known before the contents are laid out.
fn size_bytes_8(n: u64) -> Vec<u8> {
    let mut out = n.to_be_bytes().to_vec();
    out[0] = 0x01;
    out
}

fn el(id: u32, body: &[u8]) -> Vec<u8> {
    let mut out = id_bytes(id);
    out.extend_from_slice(&size_bytes(body.len() as u64));
    out.extend_from_slice(body);
    out
}

fn el_uint(id: u32, v: u64) -> Vec<u8> {
    let bytes = v.to_be_bytes();
    let skip = bytes.iter().take_while(|&&b| b == 0).count().min(7);
    el(id, &bytes[skip..])
}

fn el_float(id: u32, v: f64) -> Vec<u8> {
    el(id, &v.to_be_bytes())
}

fn el_text(id: u32, v: &str) -> Vec<u8> {
    el(id, v.as_bytes())
}

/// A track to write, with its frames in decode order.
#[derive(Debug, Clone, Default)]
pub struct OutTrack {
    pub video: bool,
    pub codec_id: String,
    pub private: Vec<u8>,
    pub language: String,
    pub width: u64,
    pub height: u64,
    pub display_width: u64,
    pub display_height: u64,
    pub rotation: i32,
    pub sample_rate: f64,
    pub channels: u64,
    pub codec_delay: u64,
    pub seek_pre_roll: u64,
    pub default_duration: u64,
    /// Frames: size, presentation time in microseconds, duration in microseconds, and key flag.
    pub frames: Vec<(u32, i64, i64, bool)>,
}

/// A piece of the output file: bytes written here, or a frame (track, index) the page fills in.
#[derive(Debug, Clone, PartialEq)]
pub enum Part {
    Bytes(Vec<u8>),
    Frame(u32, u32),
}

/// Lay out a WebM (`webm` true) or MKV file with these tracks. Timestamps are in milliseconds. Clusters start at video
/// key frames (or every two seconds for audio alone), so players can seek, and Cues list them.
pub fn write(tracks: &[OutTrack], webm: bool) -> Vec<Part> {
    // Every frame with its time in milliseconds, in the order to write: by decode time, which for reordered video is
    // the sorted presentation times.
    let mut blocks: Vec<(i64, i64, u32, u32, bool)> = Vec::new(); // (decode ms, pts ms, track, index, key)
    for (ti, t) in tracks.iter().enumerate() {
        let mut sorted: Vec<i64> = t.frames.iter().map(|f| f.1).collect();
        sorted.sort();
        for (i, f) in t.frames.iter().enumerate() {
            blocks.push((sorted[i].div_euclid(1000), f.1.div_euclid(1000), ti as u32, i as u32, f.3 || !t.video));
        }
    }
    blocks.sort_by_key(|b| (b.0, b.2));
    let start = blocks.iter().map(|b| b.1).min().unwrap_or(0).min(0);
    let has_video = tracks.iter().any(|t| t.video);
    let end_ms = tracks
        .iter()
        .flat_map(|t| t.frames.iter().map(|f| (f.1 + f.2).div_euclid(1000)))
        .max()
        .unwrap_or(0)
        - start;

    // Group into clusters.
    let mut clusters: Vec<(i64, Vec<usize>)> = Vec::new();
    for (i, b) in blocks.iter().enumerate() {
        let pts = b.1 - start;
        let starts_new = match clusters.last() {
            None => true,
            Some((time, list)) => {
                let since = pts - time;
                let first = blocks[list[0]].0 - start;
                let long = b.0 - start - first;
                let video_key = has_video && tracks[b.2 as usize].video && b.4;
                (video_key && long >= 1000) || (!has_video && long >= 2000) || long >= 5000 || !(-32768..=32767).contains(&since)
            }
        };
        if starts_new {
            clusters.push((pts.max(0), Vec::new()));
        }
        clusters.last_mut().unwrap().1.push(i);
    }

    // Header elements, whose sizes don't depend on positions.
    let mut ebml = Vec::new();
    ebml.extend(el_uint(0x4286, 1));
    ebml.extend(el_uint(0x42F7, 1));
    ebml.extend(el_uint(0x42F2, 4));
    ebml.extend(el_uint(0x42F3, 8));
    ebml.extend(el_text(DOC_TYPE, if webm { "webm" } else { "matroska" }));
    ebml.extend(el_uint(0x4287, 4));
    ebml.extend(el_uint(0x4285, 2));
    let ebml = el(EBML, &ebml);

    let mut info = Vec::new();
    info.extend(el_uint(TIMESTAMP_SCALE, 1_000_000));
    info.extend(el_text(MUXING_APP, TOOL));
    info.extend(el_text(WRITING_APP, TOOL));
    info.extend(el_float(DURATION, end_ms.max(0) as f64));
    let info = el(INFO, &info);

    let mut entries = Vec::new();
    for (i, t) in tracks.iter().enumerate() {
        let mut e = Vec::new();
        e.extend(el_uint(TRACK_NUMBER, i as u64 + 1));
        e.extend(el_uint(TRACK_UID, i as u64 + 1));
        e.extend(el_uint(TRACK_TYPE, if t.video { 1 } else { 2 }));
        e.extend(el_uint(FLAG_LACING, 0));
        e.extend(el_text(LANGUAGE, if t.language.is_empty() { "und" } else { &t.language }));
        e.extend(el_text(CODEC_ID, &t.codec_id));
        if !t.private.is_empty() {
            e.extend(el(CODEC_PRIVATE, &t.private));
        }
        if t.default_duration > 0 {
            e.extend(el_uint(DEFAULT_DURATION, t.default_duration));
        }
        if t.codec_delay > 0 {
            e.extend(el_uint(CODEC_DELAY, t.codec_delay));
        }
        if t.seek_pre_roll > 0 {
            e.extend(el_uint(SEEK_PRE_ROLL, t.seek_pre_roll));
        }
        if t.video {
            let mut v = Vec::new();
            v.extend(el_uint(PIXEL_WIDTH, t.width));
            v.extend(el_uint(PIXEL_HEIGHT, t.height));
            if t.display_width > 0 && t.display_height > 0 && (t.display_width, t.display_height) != (t.width, t.height) {
                v.extend(el_uint(DISPLAY_WIDTH, t.display_width));
                v.extend(el_uint(DISPLAY_HEIGHT, t.display_height));
            }
            if t.rotation != 0 {
                // Matroska's projection roll turns the picture counter-clockwise.
                let mut projection = el_uint(0x7671, 0);
                projection.extend(el_float(PROJECTION_POSE_ROLL, -(t.rotation as f64)));
                v.extend(el(PROJECTION, &projection));
            }
            e.extend(el(VIDEO, &v));
        } else {
            let mut a = Vec::new();
            a.extend(el_float(SAMPLING_FREQUENCY, t.sample_rate));
            a.extend(el_uint(CHANNELS, t.channels.max(1)));
            e.extend(el(AUDIO, &a));
        }
        entries.extend(el(TRACK_ENTRY, &e));
    }
    let tracks_el = el(TRACKS, &entries);

    let mut tag = el(TARGETS, &[]);
    let simple = |name: &str, value: &str| {
        let mut s = el_text(TAG_NAME, name);
        s.extend(el_text(TAG_STRING, value));
        el(SIMPLE_TAG, &s)
    };
    tag.extend(simple("ENCODER", TOOL));
    tag.extend(simple("COMMENT", COMMENT));
    let tags = el(TAGS, &el(TAG, &tag));

    // Cluster sizes: each block is A3, an 8-byte size, the track number, time, flags, then the frame.
    let block_size = |b: &(i64, i64, u32, u32, bool)| -> u64 { tracks[b.2 as usize].frames[b.3 as usize].0 as u64 + 4 };
    let cluster_bodies: Vec<(Vec<u8>, u64)> = clusters
        .iter()
        .map(|(time, list)| {
            let timestamp = el_uint(CLUSTER_TIMESTAMP, *time as u64);
            let size = timestamp.len() as u64 + list.iter().map(|&i| 1 + 8 + block_size(&blocks[i])).sum::<u64>();
            (timestamp, size)
        })
        .collect();

    // SeekHead with fixed-width positions, so its size is known before the positions are.
    let seek = |id: u32, position: u64| {
        let mut s = el(SEEK_ID, &id_bytes(id));
        s.extend(el(SEEK_POSITION, &position.to_be_bytes()));
        el(SEEK, &s)
    };
    let seek_head_len = el(SEEK_HEAD, &[seek(INFO, 0), seek(TRACKS, 0), seek(TAGS, 0), seek(CUES, 0)].concat()).len() as u64;
    let info_at = seek_head_len;
    let tracks_at = info_at + info.len() as u64;
    let tags_at = tracks_at + tracks_el.len() as u64;
    let mut cluster_at = tags_at + tags.len() as u64;
    let mut cluster_positions = Vec::new();
    for (_, size) in &cluster_bodies {
        cluster_positions.push(cluster_at);
        cluster_at += 4 + 8 + size;
    }
    let cues_at = cluster_at;
    let seek_head = el(SEEK_HEAD, &[seek(INFO, info_at), seek(TRACKS, tracks_at), seek(TAGS, tags_at), seek(CUES, cues_at)].concat());

    // Cues: each cluster that starts with a video key frame (or every cluster, for audio alone).
    let cue_track = tracks.iter().position(|t| t.video).unwrap_or(0) as u64 + 1;
    let mut cue_points = Vec::new();
    for (ci, (time, list)) in clusters.iter().enumerate() {
        let first = &blocks[list[0]];
        if !has_video || (tracks[first.2 as usize].video && first.4) {
            let mut positions = el_uint(CUE_TRACK, cue_track);
            positions.extend(el_uint(CUE_CLUSTER_POSITION, cluster_positions[ci]));
            let mut point = el_uint(CUE_TIME, *time as u64);
            point.extend(el(CUE_TRACK_POSITIONS, &positions));
            cue_points.extend(el(CUE_POINT, &point));
        }
    }
    let cues = el(CUES, &cue_points);
    let segment_size = cues_at + cues.len() as u64;

    let mut parts: Vec<Part> = Vec::new();
    let mut bytes = ebml;
    bytes.extend(id_bytes(SEGMENT));
    bytes.extend(size_bytes_8(segment_size));
    bytes.extend(seek_head);
    bytes.extend(info);
    bytes.extend(tracks_el);
    bytes.extend(tags);
    for (ci, (time, list)) in clusters.iter().enumerate() {
        bytes.extend(id_bytes(CLUSTER));
        bytes.extend(size_bytes_8(cluster_bodies[ci].1));
        bytes.extend(&cluster_bodies[ci].0);
        for &i in list {
            let b = &blocks[i];
            bytes.push(0xA3);
            bytes.extend(size_bytes_8(block_size(b)));
            bytes.push(0x80 | (b.2 as u8 + 1));
            bytes.extend(((b.1 - start - time) as i16).to_be_bytes());
            bytes.push(if b.4 { 0x80 } else { 0 });
            parts.push(Part::Bytes(std::mem::take(&mut bytes)));
            parts.push(Part::Frame(b.2, b.3));
        }
    }
    bytes.extend(cues);
    parts.push(Part::Bytes(bytes));
    parts.retain(|p| !matches!(p, Part::Bytes(b) if b.is_empty()));
    parts
}

/// The Matroska codec ID for a WebCodecs codec string.
pub fn codec_id(codec: &str) -> Option<&'static str> {
    let family = codec.split('.').next().unwrap_or(codec);
    Some(match family {
        "vp8" => "V_VP8",
        "vp09" => "V_VP9",
        "av01" => "V_AV1",
        "avc1" | "avc3" => "V_MPEG4/ISO/AVC",
        "hvc1" | "hev1" => "V_MPEGH/ISO/HEVC",
        "opus" => "A_OPUS",
        "vorbis" => "A_VORBIS",
        "flac" => "A_FLAC",
        "mp3" => "A_MPEG/L3",
        "mp4a" => "A_AAC",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const WEBM: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.webm");
    const MKV: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.mkv");
    const RECORDED: &[u8] = include_bytes!("../../../tests/fixtures/video/recorded.webm");

    /// Read a whole file the way the page does, in chunks of `chunk` bytes, following where the reader asks to go.
    fn read(file: &[u8], chunk: usize) -> Reader {
        let mut reader = Reader::default();
        let mut at = 0u64;
        let mut need = 0usize;
        while (at as usize) < file.len() {
            let end = (at as usize + chunk.max(need)).min(file.len());
            match reader.feed(&file[at as usize..end], at).unwrap() {
                Some((next, n)) => {
                    assert!(next > at || n > end - at as usize || end == file.len(), "the reader must make progress");
                    if next == at && end == file.len() {
                        break;
                    }
                    at = next;
                    need = n;
                }
                None => break,
            }
        }
        reader.finish();
        reader
    }

    #[test]
    fn reads_webm_tracks_frames_and_metadata() {
        for chunk in [64, 1000, 1 << 20] {
            let r = read(WEBM, chunk);
            assert_eq!(r.doc_type, "webm");
            assert_eq!(r.tracks.len(), 2);
            let video = &r.tracks[0];
            assert_eq!((video.codec_id.as_str(), video.width, video.height), ("V_VP9", 320, 240));
            assert_eq!(video.frames.len(), 60, "chunk {chunk}");
            assert!(video.frames[0].key);
            let audio = &r.tracks[1];
            assert_eq!((audio.codec_id.as_str(), audio.channels, audio.sample_rate), ("A_OPUS", 2, 48000.0));
            assert!(audio.private.starts_with(b"OpusHead"));
            assert!(audio.codec_delay > 0);
            for f in video.frames.iter().chain(audio.frames.iter()) {
                assert!(f.offset as usize + f.size as usize <= WEBM.len());
            }
            for item in ["Title", "Comment or description", "Location (GPS)", "Creation date", "Software or encoder name", "Track names"] {
                assert!(r.metadata.iter().any(|m| m == item), "{item} missing from {:?}", r.metadata);
            }
        }
    }

    #[test]
    fn reads_mkv_with_chapters_attachments_and_b_frames() {
        let r = read(MKV, 4096);
        assert_eq!(r.doc_type, "matroska");
        let (codec, description) = Reader::codec(&r.tracks[0]);
        assert!(codec.starts_with("avc1.64"), "{codec}");
        assert!(!description.is_empty());
        assert_eq!(r.tracks[0].frames.len(), 60);
        let pts: Vec<i64> = r.tracks[0].frames.iter().map(|f| f.pts).collect();
        assert!(pts.windows(2).any(|w| w[1] < w[0]), "B-frames are stored out of presentation order");
        assert_eq!(Reader::codec(&r.tracks[1]).0, "mp4a.40.2");
        for item in ["Chapters", "Attached files (such as cover images or fonts)", "Camera or phone make", "Camera or phone model", "Track names"] {
            assert!(r.metadata.iter().any(|m| m == item), "{item} missing from {:?}", r.metadata);
        }
    }

    #[test]
    fn reads_live_recordings_with_unknown_sizes() {
        // recorded.webm has a segment of unknown size. Make its first cluster unknown too, as screen recorders do.
        let mut file = RECORDED.to_vec();
        let at = file.windows(4).position(|w| w == [0x1F, 0x43, 0xB6, 0x75]).unwrap() + 4;
        let len = file[at].leading_zeros() as usize + 1;
        file[at] |= (0xffu16 >> len) as u8;
        for b in &mut file[at + 1..at + len] {
            *b = 0xff;
        }
        let r = read(&file, 2048);
        assert_eq!(r.tracks[0].frames.len(), 60);
        assert!(r.tracks[1].frames.len() > 90);
    }

    /// Write a file from a reader's tracks, filling frames from the original, as the page does.
    fn rewrite(file: &[u8], r: &Reader, webm: bool) -> Vec<u8> {
        let scale = r.timestamp_scale as i64;
        let tracks: Vec<OutTrack> = r
            .tracks
            .iter()
            .filter(|t| t.kind == 1 || t.kind == 2)
            .map(|t| OutTrack {
                video: t.kind == 1,
                codec_id: t.codec_id.clone(),
                private: t.private.clone(),
                language: t.language.clone(),
                width: t.width,
                height: t.height,
                sample_rate: t.sample_rate,
                channels: t.channels,
                codec_delay: t.codec_delay,
                seek_pre_roll: t.seek_pre_roll,
                frames: t.frames.iter().map(|f| (f.size, f.pts * scale / 1000, (f.duration as i64) * scale / 1000, f.key)).collect(),
                ..Default::default()
            })
            .collect();
        let sources: Vec<&MkvTrack> = r.tracks.iter().filter(|t| t.kind == 1 || t.kind == 2).collect();
        let mut out = Vec::new();
        for part in write(&tracks, webm) {
            match part {
                Part::Bytes(b) => out.extend(b),
                Part::Frame(t, i) => {
                    let f = sources[t as usize].frames[i as usize];
                    out.extend_from_slice(&file[f.offset as usize..f.offset as usize + f.size as usize]);
                }
            }
        }
        out
    }

    #[test]
    fn rewriting_keeps_every_frame_and_drops_the_metadata() {
        for (file, webm) in [(WEBM, true), (MKV, false), (RECORDED, true)] {
            let before = read(file, 1 << 20);
            let out = rewrite(file, &before, webm);
            let after = read(&out, 777);
            assert_eq!(after.doc_type, if webm { "webm" } else { "matroska" });
            let kept: Vec<&MkvTrack> = before.tracks.iter().filter(|t| t.kind == 1 || t.kind == 2).collect();
            assert_eq!(after.tracks.len(), kept.len());
            for (a, b) in kept.iter().zip(after.tracks.iter()) {
                assert_eq!(a.codec_id, b.codec_id);
                assert_eq!(a.private, b.private);
                assert_eq!(a.frames.len(), b.frames.len());
                for (x, y) in a.frames.iter().zip(b.frames.iter()) {
                    assert_eq!(&file[x.offset as usize..][..x.size as usize], &out[y.offset as usize..][..y.size as usize]);
                    assert_eq!(x.key || a.kind == 2, y.key);
                }
            }
            let mut found = after.metadata.clone();
            found.sort();
            assert_eq!(found, vec!["Comment or description", "Software or encoder name"], "{found:?}");
            let text = String::from_utf8_lossy(&out);
            for gone in ["iPhone", "Private family trip", "Shot near our house", "+47.6062", "Lavf", "Phone camera", "Main audio", "Intro"] {
                assert!(!text.contains(gone), "{gone} is still in the file");
            }
            assert!(text.contains(TOOL) && text.contains(COMMENT));
        }
    }

    #[test]
    fn write_files_for_checking_by_hand() {
        let Ok(dir) = std::env::var("MKV_OUT") else { return };
        for (name, file, webm) in [("sample.webm", WEBM, true), ("sample.mkv", MKV, false), ("recorded.webm", RECORDED, true)] {
            std::fs::write(format!("{dir}/{name}"), rewrite(file, &read(file, 1 << 20), webm)).unwrap();
        }
    }

    #[test]
    fn sizes_and_ids_encode_as_ebml() {
        assert_eq!(size_bytes(5), vec![0x85]);
        assert_eq!(size_bytes(127), vec![0x40, 0x7f]);
        assert_eq!(read_size(&size_bytes(300), 0).unwrap(), (Some(300), 2));
        assert_eq!(read_size(&size_bytes_8(300), 0).unwrap(), (Some(300), 8));
        assert_eq!(read_size(&[0xff], 0).unwrap(), (None, 1));
        assert_eq!(id_bytes(CLUSTER), vec![0x1F, 0x43, 0xB6, 0x75]);
        assert_eq!(id_bytes(SIMPLE_BLOCK), vec![0xA3]);
    }

    #[test]
    fn codec_ids_match_webcodecs_names() {
        assert_eq!(codec_id("vp09.00.10.08"), Some("V_VP9"));
        assert_eq!(codec_id("avc1.64001f"), Some("V_MPEG4/ISO/AVC"));
        assert_eq!(codec_id("opus"), Some("A_OPUS"));
        assert_eq!(codec_id("mp4a.40.2"), Some("A_AAC"));
        assert_eq!(codec_id("pcm"), None);
    }
}
