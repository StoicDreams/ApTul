//! MP4, MOV, and M4V (ISO base media and QuickTime files): read the movie's tracks and sample tables, list the
//! metadata it carries, and write a new movie header that keeps only what playback needs.
//!
//! Sample data is never read or copied here. The reader works on the `moov` box alone, and the writer returns the
//! header to put in front of the samples, with the order to write them in. The page builds the output file from the
//! header and slices of the original file (or newly encoded samples), so large videos are never held in memory.

use std::fmt::Write as _;

pub const TOOL: &str = "ApTul - aptul.com";
pub const COMMENT: &str = "Edited with ApTul - aptul.com";

/// A sample: one video frame or one block of audio.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Sample {
    pub offset: u64,
    pub size: u32,
    /// Decode time, in the track's timescale.
    pub dts: u64,
    /// Presentation time minus decode time.
    pub cts: i64,
    pub duration: u32,
    pub sync: bool,
}

/// One entry of an edit list: which part of the media plays, and for how long (in the movie's timescale).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Edit {
    pub segment_duration: u64,
    /// -1 is an empty edit, a gap before the media starts.
    pub media_time: i64,
    pub rate: i32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Kind {
    Video,
    Audio,
    Other(String),
}

#[derive(Debug, Clone)]
pub struct Track {
    pub id: u32,
    pub kind: Kind,
    pub timescale: u32,
    pub duration: u64,
    /// The packed ISO 639-2 language code from mdhd.
    pub language: u16,
    pub matrix: [i32; 9],
    /// Display size from tkhd, in 16.16 fixed point.
    pub width: u32,
    pub height: u32,
    pub volume: i16,
    /// The whole sample description box (such as avc1 or mp4a), copied as it is when the track is kept.
    pub sample_entry: Vec<u8>,
    pub codec: String,
    /// The codec string WebCodecs takes, such as avc1.64001e or mp4a.40.2.
    pub codec_string: String,
    /// The decoder configuration WebCodecs takes: avcC or hvcC contents, or AAC's AudioSpecificConfig.
    pub description: Vec<u8>,
    pub coded_width: u16,
    pub coded_height: u16,
    pub channels: u16,
    pub sample_rate: u32,
    pub samples: Vec<Sample>,
    pub edits: Vec<Edit>,
}

#[derive(Debug, Clone, Default)]
pub struct Movie {
    pub quicktime: bool,
    pub timescale: u32,
    pub duration: u64,
    pub tracks: Vec<Track>,
    /// What metadata the file carries, in words, such as "Location (GPS)".
    pub metadata: Vec<String>,
    pub fragmented: bool,
}

// ---------------------------------------------------------------- reading

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }
    fn left(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }
    fn bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        if self.left() < n {
            return Err("The video's header is cut short or damaged.".into());
        }
        let out = &self.data[self.pos..self.pos + n];
        self.pos += n;
        Ok(out)
    }
    fn skip(&mut self, n: usize) -> Result<(), String> {
        self.bytes(n).map(|_| ())
    }
    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.bytes(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, String> {
        let b = self.bytes(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }
    fn u32(&mut self) -> Result<u32, String> {
        let b = self.bytes(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn u64(&mut self) -> Result<u64, String> {
        let b = self.bytes(8)?;
        Ok(u64::from_be_bytes(b.try_into().unwrap()))
    }
}

fn fourcc(b: &[u8]) -> String {
    b.iter().map(|&c| if c.is_ascii_graphic() || c == b' ' { c as char } else if c == 0xa9 { '©' } else { '?' }).collect()
}

/// A box: its type, its whole bytes (header included), and its contents.
struct Atom<'a> {
    kind: String,
    whole: &'a [u8],
    body: &'a [u8],
}

/// The boxes inside `data`, one after another.
fn atoms(data: &[u8]) -> Result<Vec<Atom<'_>>, String> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + 8 <= data.len() {
        let size32 = u32::from_be_bytes(data[pos..pos + 4].try_into().unwrap()) as u64;
        let kind = fourcc(&data[pos + 4..pos + 8]);
        let (size, header) = match size32 {
            0 => ((data.len() - pos) as u64, 8),
            1 => {
                if pos + 16 > data.len() {
                    return Err("The video's header is cut short or damaged.".into());
                }
                (u64::from_be_bytes(data[pos + 8..pos + 16].try_into().unwrap()), 16)
            }
            n => (n, 8),
        };
        if size < header as u64 || pos as u64 + size > data.len() as u64 {
            return Err(format!("The {kind} box in the video's header is damaged."));
        }
        let end = pos + size as usize;
        out.push(Atom { kind, whole: &data[pos..end], body: &data[pos + header..end] });
        pos = end;
    }
    Ok(out)
}

fn child<'b, 'a>(list: &'b [Atom<'a>], kind: &str) -> Option<&'b Atom<'a>> {
    list.iter().find(|a| a.kind == kind)
}

/// Read a movie from its `moov` box (the whole box, header included). `quicktime` comes from the file's ftyp brand.
pub fn read_moov(moov: &[u8], quicktime: bool) -> Result<Movie, String> {
    let top = atoms(moov)?;
    let moov = child(&top, "moov").ok_or("This file has no movie header (moov), so it is not an MP4 or MOV video.")?;
    let inside = atoms(moov.body)?;
    let mut movie = Movie { quicktime, ..Default::default() };
    if let Some(mvhd) = child(&inside, "mvhd") {
        let mut r = Reader::new(mvhd.body);
        let version = r.u8()?;
        r.skip(3)?;
        let created = if version == 1 { let c = r.u64()?; r.skip(8)?; c } else { let c = r.u32()? as u64; r.skip(4)?; c };
        movie.timescale = r.u32()?;
        movie.duration = if version == 1 { r.u64()? } else { r.u32()? as u64 };
        if created != 0 {
            movie.metadata.push("Creation date".into());
        }
    }
    movie.fragmented = child(&inside, "mvex").is_some();
    for atom in &inside {
        match atom.kind.as_str() {
            "trak" => {
                if let Some(track) = read_trak(atom.body, &mut movie.metadata)? {
                    movie.tracks.push(track);
                }
            }
            "udta" | "meta" => describe_metadata(atom, &mut movie.metadata)?,
            "uuid" => push_unique(&mut movie.metadata, uuid_name(atom.body)),
            _ => {}
        }
    }
    if movie.timescale == 0 {
        movie.timescale = 1000;
    }
    Ok(movie)
}

pub(crate) fn push_unique(list: &mut Vec<String>, item: impl Into<String>) {
    let item = item.into();
    if !list.contains(&item) {
        list.push(item);
    }
}

fn uuid_name(body: &[u8]) -> &'static str {
    const XMP: [u8; 16] = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];
    if body.len() >= 16 && body[..16] == XMP { "XMP data (editing history, camera, and location details)" } else { "Extra data from another app" }
}

/// Name the metadata in a udta or meta box, in words a visitor understands.
fn describe_metadata(atom: &Atom, found: &mut Vec<String>) -> Result<(), String> {
    let body = if atom.kind == "meta" { meta_children(atom.body) } else { atom.body };
    let list = match atoms(body) {
        Ok(list) => list,
        Err(_) => {
            push_unique(found, "Other metadata");
            return Ok(());
        }
    };
    // QuickTime keys: names such as com.apple.quicktime.location.ISO6709, listed in a keys box.
    if let Some(keys) = child(&list, "keys") {
        let mut r = Reader::new(keys.body);
        r.skip(4)?;
        let count = r.u32()?;
        for _ in 0..count {
            if r.left() < 8 {
                break;
            }
            let size = r.u32()? as usize;
            r.skip(4)?;
            let name = String::from_utf8_lossy(r.bytes(size.saturating_sub(8))?).to_string();
            push_unique(found, key_name(&name));
        }
    }
    for item in &list {
        match item.kind.as_str() {
            "meta" | "udta" => describe_metadata(item, found)?,
            "ilst" => {
                for entry in atoms(item.body).unwrap_or_default() {
                    if !entry.kind.chars().all(|c| c.is_ascii_digit() || c == '?') {
                        push_unique(found, tag_name(&entry.kind));
                    }
                }
            }
            "keys" | "hdlr" | "free" | "skip" => {}
            "uuid" => push_unique(found, uuid_name(item.body)),
            other => push_unique(found, tag_name(other)),
        }
    }
    Ok(())
}

/// A meta box's contents. MP4 meta boxes start with a version and flags; QuickTime ones don't.
fn meta_children(body: &[u8]) -> &[u8] {
    if body.len() >= 8 && &body[4..8] == b"hdlr" { body } else if body.len() >= 4 { &body[4..] } else { body }
}

pub(crate) fn key_name(key: &str) -> String {
    let lower = key.to_ascii_lowercase();
    let short = lower.rsplit("quicktime.").next().unwrap_or(&lower);
    // Keys other apps write, such as ffmpeg's creation_time and encoder, without the quicktime prefix.
    let short = short.split('-').next().unwrap_or(short);
    match short {
        "creation_time" | "date" | "creation_date" => return "Creation date".into(),
        "encoder" | "encoded_by" | "software" | "com.android.version" => return "Software or encoder name".into(),
        _ => {}
    }
    match short {
        s if s.starts_with("location") => "Location (GPS)".into(),
        "make" => "Camera or phone make".into(),
        "model" => "Camera or phone model".into(),
        "creationdate" => "Creation date".into(),
        "title" | "displayname" => "Title".into(),
        "comment" | "description" => "Comment or description".into(),
        "author" | "artist" => "Author".into(),
        "keywords" => "Keywords".into(),
        s if s.contains("camera") || s.contains("lens") || s.contains("focal") => "Camera settings".into(),
        _ => format!("Other metadata ({short})"),
    }
}

fn tag_name(kind: &str) -> String {
    match kind {
        "©xyz" | "loci" | "©loc" => "Location (GPS)".into(),
        "©mak" => "Camera or phone make".into(),
        "©mod" => "Camera or phone model".into(),
        "©swr" | "©too" | "©enc" => "Software or encoder name".into(),
        "©day" => "Creation date".into(),
        "©nam" | "titl" => "Title".into(),
        "©cmt" | "©des" | "desc" | "dscp" | "ldes" => "Comment or description".into(),
        "©ART" | "©aut" | "auth" | "perf" => "Author".into(),
        "©cpy" | "cprt" => "Copyright notice".into(),
        "covr" => "Cover image".into(),
        "kywd" | "keyw" => "Keywords".into(),
        "AMBA" | "GPMF" | "CAME" | "FIRM" | "LENS" | "SETT" | "MUID" | "HMMT" | "MANU" | "MODL" => "Camera settings and serial numbers".into(),
        "chpl" | "chap" => "Chapters".into(),
        "TAGS" | "XMP_" => "XMP data (editing history, camera, and location details)".into(),
        other => format!("Other metadata ({})", other.trim()),
    }
}

fn read_trak(body: &[u8], found: &mut Vec<String>) -> Result<Option<Track>, String> {
    let list = atoms(body)?;
    let mut track = Track {
        id: 0,
        kind: Kind::Other(String::new()),
        timescale: 0,
        duration: 0,
        language: 0x55c4, // und
        matrix: [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000],
        width: 0,
        height: 0,
        volume: 0,
        sample_entry: Vec::new(),
        codec: String::new(),
        codec_string: String::new(),
        description: Vec::new(),
        coded_width: 0,
        coded_height: 0,
        channels: 0,
        sample_rate: 0,
        samples: Vec::new(),
        edits: Vec::new(),
    };
    if let Some(tkhd) = child(&list, "tkhd") {
        let mut r = Reader::new(tkhd.body);
        let version = r.u8()?;
        r.skip(3)?;
        if version == 1 { r.skip(16)?; } else { r.skip(8)?; }
        track.id = r.u32()?;
        r.skip(4)?;
        if version == 1 { r.skip(8)?; } else { r.skip(4)?; }
        r.skip(8 + 2 + 2)?;
        track.volume = r.u16()? as i16;
        r.skip(2)?;
        for i in 0..9 {
            track.matrix[i] = r.u32()? as i32;
        }
        track.width = r.u32()?;
        track.height = r.u32()?;
    }
    if let Some(edts) = child(&list, "edts") {
        for elst in atoms(edts.body)?.iter().filter(|a| a.kind == "elst") {
            let mut r = Reader::new(elst.body);
            let version = r.u8()?;
            r.skip(3)?;
            let count = r.u32()?;
            for _ in 0..count {
                let (segment_duration, media_time) = if version == 1 { (r.u64()?, r.u64()? as i64) } else { (r.u32()? as u64, r.u32()? as i32 as i64) };
                let rate = r.u32()? as i32;
                track.edits.push(Edit { segment_duration, media_time, rate });
            }
        }
    }
    for atom in list.iter().filter(|a| a.kind == "udta" || a.kind == "meta") {
        describe_metadata(atom, found)?;
    }
    let mdia = match child(&list, "mdia") {
        Some(m) => atoms(m.body)?,
        None => return Ok(None),
    };
    if let Some(mdhd) = child(&mdia, "mdhd") {
        let mut r = Reader::new(mdhd.body);
        let version = r.u8()?;
        r.skip(3)?;
        let created = if version == 1 { let c = r.u64()?; r.skip(8)?; c } else { let c = r.u32()? as u64; r.skip(4)?; c };
        track.timescale = r.u32()?;
        track.duration = if version == 1 { r.u64()? } else { r.u32()? as u64 };
        track.language = r.u16()?;
        if created != 0 {
            push_unique(found, "Creation date");
        }
    }
    let handler = child(&mdia, "hdlr").map(|h| fourcc(h.body.get(8..12).unwrap_or(b"????"))).unwrap_or_default();
    track.kind = match handler.as_str() {
        "vide" => Kind::Video,
        "soun" => Kind::Audio,
        other => Kind::Other(other.to_string()),
    };
    if let Kind::Other(kind) = &track.kind {
        push_unique(found, match kind.as_str() {
            "meta" | "mebx" => "Timed metadata track (such as location over time)",
            "tmcd" => "Timecode track",
            "text" | "sbtl" | "subt" | "clcp" => "Subtitle or caption track",
            "hint" => "Streaming hint track",
            _ => "Other track",
        });
        // Subtitle tracks are read on, for their format and samples, so their text can be saved.
        if !matches!(kind.as_str(), "text" | "sbtl" | "subt") {
            return Ok(Some(track));
        }
    }
    let minf = match child(&mdia, "minf") {
        Some(m) => atoms(m.body)?,
        None => return Ok(Some(track)),
    };
    let stbl = match child(&minf, "stbl") {
        Some(s) => atoms(s.body)?,
        None => return Ok(Some(track)),
    };
    if let Some(stsd) = child(&stbl, "stsd") {
        let entries = atoms(stsd.body.get(8..).unwrap_or_default())?;
        if let Some(entry) = entries.first() {
            if matches!(track.kind, Kind::Other(_)) {
                track.sample_entry = entry.whole.to_vec();
                track.codec = entry.kind.clone();
            } else {
                read_sample_entry(&mut track, entry)?;
            }
        }
    }
    read_samples(&mut track, &stbl)?;
    Ok(Some(track))
}

fn read_sample_entry(track: &mut Track, entry: &Atom) -> Result<(), String> {
    track.sample_entry = entry.whole.to_vec();
    track.codec = entry.kind.clone();
    let mut r = Reader::new(entry.body);
    r.skip(8)?; // reserved and data reference index
    let children_at;
    match track.kind {
        Kind::Video => {
            r.skip(16)?;
            track.coded_width = r.u16()?;
            track.coded_height = r.u16()?;
            r.skip(4 + 4 + 4 + 2 + 32 + 2 + 2)?;
            children_at = r.pos;
        }
        _ => {
            let version = r.u16()?;
            r.skip(6)?;
            track.channels = r.u16()?;
            r.skip(6)?;
            track.sample_rate = r.u32()? >> 16;
            // QuickTime sound descriptions version 1 and 2 add fields.
            children_at = r.pos + match version { 1 => 16, 2 => 36, _ => 0 };
            if version == 2 && entry.body.len() >= r.pos + 36 {
                let mut v2 = Reader::new(&entry.body[r.pos..]);
                v2.skip(4)?;
                track.sample_rate = f64::from_bits(v2.u64()?) as u32;
                track.channels = v2.u32()? as u16;
            }
        }
    }
    let children = atoms(entry.body.get(children_at..).unwrap_or_default()).unwrap_or_default();
    let codec = entry.kind.as_str();
    match codec {
        "avc1" | "avc3" => {
            if let Some(avcc) = child(&children, "avcC") {
                track.description = avcc.body.to_vec();
                if avcc.body.len() >= 4 {
                    track.codec_string = format!("{codec}.{:02x}{:02x}{:02x}", avcc.body[1], avcc.body[2], avcc.body[3]);
                }
            }
        }
        "hvc1" | "hev1" => {
            if let Some(hvcc) = child(&children, "hvcC") {
                track.description = hvcc.body.to_vec();
                track.codec_string = hevc_codec_string(codec, hvcc.body);
            }
        }
        "vp08" => track.codec_string = "vp8".into(),
        "vp09" => {
            if let Some(vpcc) = child(&children, "vpcC") {
                let b = vpcc.body;
                if b.len() >= 8 {
                    track.codec_string = format!("vp09.{:02}.{:02}.{:02}", b[4], b[5], b[6] >> 4);
                }
            }
        }
        "av01" => {
            if let Some(av1c) = child(&children, "av1C") {
                track.codec_string = av1_codec_string(av1c.body);
                track.description = av1c.body.to_vec();
            }
        }
        "mp4a" => {
            let esds = child(&children, "esds").or_else(|| {
                // QuickTime puts esds inside a wave box.
                None
            });
            let wave_esds;
            let esds = match esds {
                Some(e) => Some(e.body.to_vec()),
                None => {
                    wave_esds = child(&children, "wave").and_then(|w| atoms(w.body).ok()).and_then(|list| list.iter().find(|a| a.kind == "esds").map(|a| a.body.to_vec()));
                    wave_esds
                }
            };
            if let Some(esds) = esds {
                if let Some((object_type, config)) = parse_esds(&esds) {
                    match object_type {
                        0x40 => {
                            let aot = config.first().map(|b| b >> 3).unwrap_or(2);
                            track.codec_string = format!("mp4a.40.{aot}");
                            track.description = config;
                        }
                        0x69 | 0x6b => track.codec_string = "mp3".into(),
                        other => track.codec_string = format!("mp4a.{other:02x}"),
                    }
                }
            }
        }
        "Opus" => {
            track.codec_string = "opus".into();
            if let Some(dops) = child(&children, "dOps") {
                track.description = dops_to_opus_head(dops.body);
            }
        }
        "fLaC" => track.codec_string = "flac".into(),
        ".mp3" => track.codec_string = "mp3".into(),
        "lpcm" | "sowt" | "twos" | "ipcm" => track.codec_string = "pcm".into(),
        _ => {}
    }
    Ok(())
}

/// The WebCodecs codec string for AV1, from an av1C (AV1CodecConfigurationRecord).
pub(crate) fn av1_codec_string(b: &[u8]) -> String {
    if b.len() < 3 {
        return "av01.0.04M.08".into();
    }
    let profile = b[1] >> 5;
    let level = b[1] & 0x1f;
    let tier = if b[2] & 0x80 != 0 { 'H' } else { 'M' };
    let bits = if b[2] & 0x40 != 0 { if profile == 2 && b[2] & 0x20 != 0 { 12 } else { 10 } } else { 8 };
    format!("av01.{profile}.{level:02}{tier}.{bits:02}")
}

pub(crate) fn hevc_codec_string(codec: &str, b: &[u8]) -> String {
    if b.len() < 13 {
        return codec.into();
    }
    let space = ["", "A", "B", "C"][(b[1] >> 6) as usize];
    let tier = if b[1] & 0x20 != 0 { 'H' } else { 'L' };
    let profile = b[1] & 0x1f;
    let compat = u32::from_be_bytes([b[2], b[3], b[4], b[5]]).reverse_bits();
    let level = b[12];
    let mut constraints: Vec<u8> = b[6..12].to_vec();
    while constraints.last() == Some(&0) {
        constraints.pop();
    }
    let mut out = format!("{codec}.{space}{profile}.{compat:X}.{tier}{level}");
    for c in constraints {
        let _ = write!(out, ".{c:X}");
    }
    out
}

/// The object type and decoder specific info (AAC's AudioSpecificConfig) from an esds box.
fn parse_esds(body: &[u8]) -> Option<(u8, Vec<u8>)> {
    let mut r = Reader::new(body.get(4..)?);
    fn len(r: &mut Reader) -> Option<usize> {
        let mut n = 0usize;
        for _ in 0..4 {
            let b = r.u8().ok()?;
            n = (n << 7) | (b & 0x7f) as usize;
            if b & 0x80 == 0 {
                break;
            }
        }
        Some(n)
    }
    if r.u8().ok()? != 0x03 {
        return None;
    }
    len(&mut r)?;
    r.skip(2).ok()?;
    let flags = r.u8().ok()?;
    if flags & 0x80 != 0 { r.skip(2).ok()?; }
    if flags & 0x40 != 0 { let n = r.u8().ok()? as usize; r.skip(n).ok()?; }
    if flags & 0x20 != 0 { r.skip(2).ok()?; }
    if r.u8().ok()? != 0x04 {
        return None;
    }
    len(&mut r)?;
    let object_type = r.u8().ok()?;
    r.skip(12).ok()?;
    let mut config = Vec::new();
    if r.left() > 0 && r.u8().ok()? == 0x05 {
        let n = len(&mut r)?;
        config = r.bytes(n).ok()?.to_vec();
    }
    Some((object_type, config))
}

/// WebCodecs takes Opus's setup as an OpusHead, which MP4 stores, big-endian, as dOps.
fn dops_to_opus_head(b: &[u8]) -> Vec<u8> {
    if b.len() < 11 {
        return Vec::new();
    }
    let mut head = b"OpusHead".to_vec();
    head.push(1);
    head.push(b[1]);
    head.extend_from_slice(&u16::from_be_bytes([b[2], b[3]]).to_le_bytes());
    head.extend_from_slice(&u32::from_be_bytes([b[4], b[5], b[6], b[7]]).to_le_bytes());
    head.extend_from_slice(&i16::from_be_bytes([b[8], b[9]]).to_le_bytes());
    head.extend_from_slice(&b[10..]);
    head
}

/// The OpusHead an encoder gives, as an MP4 dOps box body.
fn opus_head_to_dops(head: &[u8], channels: u16, sample_rate: u32) -> Vec<u8> {
    if head.len() >= 19 && &head[..8] == b"OpusHead" {
        let mut out = vec![0, head[9]];
        out.extend_from_slice(&u16::from_le_bytes([head[10], head[11]]).to_be_bytes());
        out.extend_from_slice(&u32::from_le_bytes([head[12], head[13], head[14], head[15]]).to_be_bytes());
        out.extend_from_slice(&i16::from_le_bytes([head[16], head[17]]).to_be_bytes());
        out.extend_from_slice(&head[18..]);
        out
    } else {
        // No setup given: the usual values for one or two channels.
        let mut out = vec![0, channels as u8];
        out.extend_from_slice(&312u16.to_be_bytes());
        out.extend_from_slice(&sample_rate.to_be_bytes());
        out.extend_from_slice(&0i16.to_be_bytes());
        out.push(0);
        out
    }
}

fn read_samples(track: &mut Track, stbl: &[Atom]) -> Result<(), String> {
    // Sizes
    let mut sizes: Vec<u32> = Vec::new();
    if let Some(stsz) = child(stbl, "stsz") {
        let mut r = Reader::new(stsz.body);
        r.skip(4)?;
        let fixed = r.u32()?;
        let count = r.u32()? as usize;
        if fixed != 0 {
            sizes = vec![fixed; count];
        } else {
            sizes.reserve(count);
            for _ in 0..count {
                sizes.push(r.u32()?);
            }
        }
    } else if let Some(stz2) = child(stbl, "stz2") {
        let mut r = Reader::new(stz2.body);
        r.skip(7)?;
        let field = r.u8()?;
        let count = r.u32()? as usize;
        let mut i = 0;
        while i < count {
            match field {
                4 => {
                    let b = r.u8()?;
                    sizes.push((b >> 4) as u32);
                    if i + 1 < count {
                        sizes.push((b & 15) as u32);
                    }
                    i += 2;
                }
                8 => { sizes.push(r.u8()? as u32); i += 1; }
                _ => { sizes.push(r.u16()? as u32); i += 1; }
            }
        }
    }
    let count = sizes.len();
    // Chunk offsets
    let mut chunks: Vec<u64> = Vec::new();
    if let Some(stco) = child(stbl, "stco") {
        let mut r = Reader::new(stco.body);
        r.skip(4)?;
        for _ in 0..r.u32()? {
            chunks.push(r.u32()? as u64);
        }
    } else if let Some(co64) = child(stbl, "co64") {
        let mut r = Reader::new(co64.body);
        r.skip(4)?;
        for _ in 0..r.u32()? {
            chunks.push(r.u64()?);
        }
    }
    // Samples per chunk
    let mut stsc: Vec<(u32, u32)> = Vec::new();
    if let Some(atom) = child(stbl, "stsc") {
        let mut r = Reader::new(atom.body);
        r.skip(4)?;
        for _ in 0..r.u32()? {
            let first = r.u32()?;
            let per = r.u32()?;
            r.skip(4)?;
            stsc.push((first, per));
        }
    }
    let mut offsets = Vec::with_capacity(count);
    'chunks: for (chunk_index, &chunk_offset) in chunks.iter().enumerate() {
        let number = chunk_index as u32 + 1;
        let per = stsc.iter().rev().find(|(first, _)| *first <= number).map(|(_, p)| *p).unwrap_or(0);
        let mut offset = chunk_offset;
        for _ in 0..per {
            if offsets.len() >= count {
                break 'chunks;
            }
            offsets.push(offset);
            offset += sizes[offsets.len() - 1] as u64;
        }
    }
    if offsets.len() < count {
        return Err("The video's sample table is incomplete or damaged.".into());
    }
    // Durations
    let mut durations = Vec::with_capacity(count);
    if let Some(stts) = child(stbl, "stts") {
        let mut r = Reader::new(stts.body);
        r.skip(4)?;
        for _ in 0..r.u32()? {
            let n = r.u32()?;
            let d = r.u32()?;
            for _ in 0..n {
                if durations.len() < count {
                    durations.push(d);
                }
            }
        }
    }
    durations.resize(count, *durations.last().unwrap_or(&0));
    // Composition offsets
    let mut cts = vec![0i64; count];
    if let Some(ctts) = child(stbl, "ctts") {
        let mut r = Reader::new(ctts.body);
        let version = r.u8()?;
        r.skip(3)?;
        let mut i = 0;
        for _ in 0..r.u32()? {
            let n = r.u32()?;
            let raw = r.u32()?;
            let offset = if version == 1 { raw as i32 as i64 } else { raw as i64 };
            for _ in 0..n {
                if i < count {
                    cts[i] = offset;
                    i += 1;
                }
            }
        }
    }
    // Sync samples: all are sync when there is no stss.
    let mut sync = vec![child(stbl, "stss").is_none(); count];
    if let Some(stss) = child(stbl, "stss") {
        let mut r = Reader::new(stss.body);
        r.skip(4)?;
        for _ in 0..r.u32()? {
            let n = r.u32()? as usize;
            if n >= 1 && n <= count {
                sync[n - 1] = true;
            }
        }
    }
    let mut dts = 0u64;
    track.samples = (0..count)
        .map(|i| {
            let s = Sample { offset: offsets[i], size: sizes[i], dts, cts: cts[i], duration: durations[i], sync: sync[i] };
            dts += durations[i] as u64;
            s
        })
        .collect();
    Ok(())
}

// ---------------------------------------------------------------- fragmented files

/// Add the samples of a fragmented MP4 (moof boxes, each with its file offset) to a movie read from its moov box.
/// Streaming tools and screen recorders write these: the moov box lists the tracks but no samples.
pub fn read_fragments(movie: &mut Movie, moov: &[u8], moofs: &[(u64, &[u8])]) -> Result<(), String> {
    // Defaults for each track, from moov/mvex/trex: duration, size, and flags.
    let mut defaults: std::collections::HashMap<u32, (u32, u32, u32)> = Default::default();
    let top = atoms(moov)?;
    if let Some(m) = child(&top, "moov") {
        let inside = atoms(m.body)?;
        if let Some(mvex) = child(&inside, "mvex") {
            for trex in atoms(mvex.body)?.iter().filter(|a| a.kind == "trex") {
                let mut r = Reader::new(trex.body);
                r.skip(4)?;
                let id = r.u32()?;
                r.skip(4)?;
                defaults.insert(id, (r.u32()?, r.u32()?, r.u32()?));
            }
        }
    }
    let mut next_dts: std::collections::HashMap<u32, u64> = Default::default();
    for &(moof_offset, bytes) in moofs {
        let list = atoms(bytes)?;
        let Some(moof) = child(&list, "moof") else { continue };
        for traf in atoms(moof.body)?.iter().filter(|a| a.kind == "traf") {
            let parts = atoms(traf.body)?;
            let Some(tfhd) = child(&parts, "tfhd") else { continue };
            let mut r = Reader::new(tfhd.body);
            let flags = r.u32()? & 0xffffff;
            let id = r.u32()?;
            let (mut duration, mut size, mut sample_flags) = defaults.get(&id).copied().unwrap_or((0, 0, 0));
            let mut base = moof_offset;
            if flags & 0x1 != 0 { base = r.u64()?; }
            if flags & 0x2 != 0 { r.skip(4)?; }
            if flags & 0x8 != 0 { duration = r.u32()?; }
            if flags & 0x10 != 0 { size = r.u32()?; }
            if flags & 0x20 != 0 { sample_flags = r.u32()?; }
            let Some(track) = movie.tracks.iter_mut().find(|t| t.id == id) else { continue };
            let mut dts = *next_dts.get(&id).unwrap_or(&0);
            if let Some(tfdt) = child(&parts, "tfdt") {
                let mut r = Reader::new(tfdt.body);
                let version = r.u8()?;
                r.skip(3)?;
                dts = if version == 1 { r.u64()? } else { r.u32()? as u64 };
            }
            let mut data = base;
            for trun in parts.iter().filter(|a| a.kind == "trun") {
                let mut r = Reader::new(trun.body);
                let version = r.u8()?;
                let f = { let b = r.bytes(3)?; ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32 };
                let count = r.u32()?;
                if f & 0x1 != 0 { data = base.wrapping_add(r.u32()? as i32 as i64 as u64); }
                let first_flags = if f & 0x4 != 0 { Some(r.u32()?) } else { None };
                for i in 0..count {
                    let d = if f & 0x100 != 0 { r.u32()? } else { duration };
                    let n = if f & 0x200 != 0 { r.u32()? } else { size };
                    let fl = if f & 0x400 != 0 { r.u32()? } else if i == 0 && first_flags.is_some() { first_flags.unwrap() } else { sample_flags };
                    let cts = if f & 0x800 != 0 { let v = r.u32()?; if version == 1 { v as i32 as i64 } else { v as i64 } } else { 0 };
                    // Bit 16 marks a sample that is not a sync sample.
                    track.samples.push(Sample { offset: data, size: n, dts, cts, duration: d, sync: fl & 0x10000 == 0 });
                    data += n as u64;
                    dts += d as u64;
                }
            }
            next_dts.insert(id, dts);
        }
    }
    for track in &mut movie.tracks {
        track.duration = track.samples.iter().map(|s| s.duration as u64).sum();
    }
    Ok(())
}

// ---------------------------------------------------------------- writing

struct Out(Vec<u8>);

impl Out {
    fn u16(&mut self, v: u16) -> &mut Self { self.0.extend_from_slice(&v.to_be_bytes()); self }
    fn u32(&mut self, v: u32) -> &mut Self { self.0.extend_from_slice(&v.to_be_bytes()); self }
    fn u64(&mut self, v: u64) -> &mut Self { self.0.extend_from_slice(&v.to_be_bytes()); self }
    fn bytes(&mut self, v: &[u8]) -> &mut Self { self.0.extend_from_slice(v); self }
    fn zeros(&mut self, n: usize) -> &mut Self { self.0.extend(std::iter::repeat_n(0, n)); self }
}

/// A box with the given type and contents.
fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 8);
    out.extend_from_slice(&((body.len() + 8) as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    out
}

/// A full box: a box whose contents start with a version and flags.
fn full(kind: &[u8; 4], version: u8, flags: u32, body: &[u8]) -> Vec<u8> {
    let mut inner = Vec::with_capacity(body.len() + 4);
    inner.extend_from_slice(&(((version as u32) << 24) | (flags & 0xffffff)).to_be_bytes());
    inner.extend_from_slice(body);
    boxed(kind, &inner)
}

/// A sample description for newly encoded video or audio, from what WebCodecs gives.
pub fn sample_entry(codec: &str, description: &[u8], width: u16, height: u16, channels: u16, sample_rate: u32) -> Result<Vec<u8>, String> {
    let video = |kind: &[u8; 4], config_kind: &[u8; 4], config: &[u8]| {
        let mut o = Out(Vec::new());
        o.zeros(6).u16(1).zeros(16).u16(width).u16(height).u32(0x00480000).u32(0x00480000).u32(0).u16(1);
        let mut name = [0u8; 32];
        let label = b"ApTul";
        name[0] = label.len() as u8;
        name[1..=label.len()].copy_from_slice(label);
        o.bytes(&name).u16(0x18).u16(0xffff);
        o.bytes(&boxed(config_kind, config));
        boxed(kind, &o.0)
    };
    let audio = |kind: &[u8; 4], config: Vec<u8>| {
        let mut o = Out(Vec::new());
        o.zeros(6).u16(1).zeros(8).u16(channels).u16(16).zeros(4).u32((sample_rate.min(65535)) << 16);
        o.bytes(&config);
        boxed(kind, &o.0)
    };
    let family = codec.split('.').next().unwrap_or(codec);
    Ok(match family {
        "avc1" | "avc3" => {
            if description.is_empty() {
                return Err("The H.264 encoder gave no decoder configuration (avcC).".into());
            }
            video(b"avc1", b"avcC", description)
        }
        "hvc1" | "hev1" => video(b"hvc1", b"hvcC", description),
        "av01" => {
            if description.is_empty() {
                return Err("AV1 video needs its configuration (av1C) to be written to MP4.".into());
            }
            video(b"av01", b"av1C", description)
        }
        "mp4a" => audio(b"mp4a", esds(description, channels, sample_rate)),
        "opus" => audio(b"Opus", boxed(b"dOps", &opus_head_to_dops(description, channels, sample_rate))),
        other => return Err(format!("{other} can't be written to MP4 yet.")),
    })
}

/// An esds box for AAC, from its AudioSpecificConfig.
fn esds(config: &[u8], channels: u16, sample_rate: u32) -> Vec<u8> {
    let config = if config.is_empty() {
        // AAC-LC with the sample rate and channel count, when the encoder gave no config.
        let rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
        let index = rates.iter().position(|&r| r == sample_rate).unwrap_or(3) as u16;
        let v = (2u16 << 11) | (index << 7) | ((channels & 15) << 3);
        v.to_be_bytes().to_vec()
    } else {
        config.to_vec()
    };
    let descriptor = |tag: u8, body: &[u8]| {
        let mut out = vec![tag, 0x80, 0x80, 0x80, body.len() as u8];
        out.extend_from_slice(body);
        out
    };
    let specific = descriptor(0x05, &config);
    let mut decoder = vec![0x40, 0x15, 0, 0, 0];
    decoder.extend_from_slice(&0u32.to_be_bytes());
    decoder.extend_from_slice(&0u32.to_be_bytes());
    decoder.extend_from_slice(&specific);
    let decoder = descriptor(0x04, &decoder);
    let sl = descriptor(0x06, &[0x02]);
    let mut es = vec![0, 1, 0];
    es.extend_from_slice(&decoder);
    es.extend_from_slice(&sl);
    full(b"esds", 0, 0, &descriptor(0x03, &es))
}

/// A track to write: its settings, its sample description, and its samples in decode order. Only sizes, times,
/// and sync flags are needed; the sample data is written by the page.
#[derive(Debug, Clone)]
pub struct OutTrack {
    pub video: bool,
    pub timescale: u32,
    pub language: u16,
    pub matrix: [i32; 9],
    pub width: u32,
    pub height: u32,
    pub sample_entry: Vec<u8>,
    pub samples: Vec<Sample>,
    /// The source's edit list, in the source movie's timescale, or empty to make one from the samples.
    pub edits: Vec<Edit>,
    pub edit_timescale: u32,
}

/// Where each run of samples goes: `count` samples of `track`, starting at sample `first`, in this order.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Run {
    pub track: u32,
    pub first: u32,
    pub count: u32,
}

const MOVIE_TIMESCALE: u32 = 1000;

/// Write the file header (ftyp, moov, and the mdat header) for these tracks, with the samples to follow in the
/// order the runs give. Tracks are interleaved in runs of about half a second, so players can stream the file.
/// `brand` is "mp4", "mov" (QuickTime), or "m4a" (audio only).
pub fn write_header(tracks: &[OutTrack], brand: &str) -> (Vec<u8>, Vec<Run>) {
    // Interleave: each track in runs of up to half a second, ordered by their start time.
    let mut runs: Vec<(f64, Run)> = Vec::new();
    for (index, track) in tracks.iter().enumerate() {
        let scale = track.timescale.max(1) as f64;
        let mut first = 0usize;
        while first < track.samples.len() {
            let start = track.samples[first].dts as f64 / scale;
            let mut end = first + 1;
            while end < track.samples.len() && (track.samples[end].dts as f64 / scale) - start < 0.5 {
                end += 1;
            }
            runs.push((start, Run { track: index as u32, first: first as u32, count: (end - first) as u32 }));
            first = end;
        }
    }
    runs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap().then(a.1.track.cmp(&b.1.track)));
    let runs: Vec<Run> = runs.into_iter().map(|(_, r)| r).collect();
    let payload: u64 = tracks.iter().flat_map(|t| t.samples.iter()).map(|s| s.size as u64).sum();

    let ftyp = if brand == "mov" {
        let mut o = Out(Vec::new());
        o.bytes(b"qt  ").u32(0x200).bytes(b"qt  ");
        boxed(b"ftyp", &o.0)
    } else if brand == "m4a" {
        let mut o = Out(Vec::new());
        o.bytes(b"M4A ").u32(0x200).bytes(b"M4A ").bytes(b"mp42").bytes(b"isom");
        boxed(b"ftyp", &o.0)
    } else {
        let mut o = Out(Vec::new());
        o.bytes(b"isom").u32(0x200).bytes(b"isom").bytes(b"iso2").bytes(b"mp41");
        if tracks.iter().any(|t| t.sample_entry.get(4..8) == Some(b"avc1")) {
            o.bytes(b"avc1");
        }
        boxed(b"ftyp", &o.0)
    };
    // The moov box size doesn't depend on the chunk offsets' values, only on whether they need 64 bits, so write
    // it once to learn the size, then again with the real offsets.
    let use_64 = payload + 1_000_000 > u32::MAX as u64;
    let draft = moov(tracks, &runs, 0, use_64);
    let data_start = (ftyp.len() + draft.len() + 16) as u64;
    let moov = moov(tracks, &runs, data_start, use_64);
    let mut header = ftyp;
    header.extend_from_slice(&moov);
    // mdat with a 64-bit size, so files over 4 GB work.
    header.extend_from_slice(&1u32.to_be_bytes());
    header.extend_from_slice(b"mdat");
    header.extend_from_slice(&(payload + 16).to_be_bytes());
    (header, runs)
}

fn track_duration(track: &OutTrack) -> u64 {
    track.samples.iter().map(|s| s.duration as u64).sum()
}

fn to_movie(value: u64, from: u32) -> u64 {
    (value as u128 * MOVIE_TIMESCALE as u128 / from.max(1) as u128) as u64
}

/// The edit list to write: the source's (rescaled), or one that starts playback at the first presented sample.
fn edits_for(track: &OutTrack) -> Vec<Edit> {
    if !track.edits.is_empty() {
        return track.edits.iter().map(|e| Edit { segment_duration: to_movie(e.segment_duration, track.edit_timescale), media_time: e.media_time, rate: e.rate }).collect();
    }
    let start = track.samples.iter().map(|s| s.dts as i64 + s.cts).min().unwrap_or(0);
    if start == 0 {
        return Vec::new();
    }
    let end = track.samples.iter().map(|s| s.dts as i64 + s.cts + s.duration as i64).max().unwrap_or(0);
    vec![Edit { segment_duration: to_movie((end - start).max(0) as u64, track.timescale), media_time: start, rate: 0x10000 }]
}

fn moov(tracks: &[OutTrack], runs: &[Run], data_start: u64, use_64: bool) -> Vec<u8> {
    // Chunk offsets: each run is one chunk, at its place in mdat.
    let mut chunk_offsets: Vec<Vec<u64>> = vec![Vec::new(); tracks.len()];
    let mut chunk_counts: Vec<Vec<u32>> = vec![Vec::new(); tracks.len()];
    let mut pos = data_start;
    for run in runs {
        let track = &tracks[run.track as usize];
        chunk_offsets[run.track as usize].push(pos);
        chunk_counts[run.track as usize].push(run.count);
        for s in &track.samples[run.first as usize..(run.first + run.count) as usize] {
            pos += s.size as u64;
        }
    }
    let duration = tracks
        .iter()
        .map(|t| {
            let edits = edits_for(t);
            if edits.is_empty() { to_movie(track_duration(t), t.timescale) } else { edits.iter().map(|e| e.segment_duration).sum() }
        })
        .max()
        .unwrap_or(0);

    let mut body = Vec::new();
    // mvhd, with creation and modification times cleared.
    let mut o = Out(Vec::new());
    o.u64(0).u64(0).u32(MOVIE_TIMESCALE).u64(duration).u32(0x10000).u16(0x100).zeros(10);
    for v in [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000u32] {
        o.u32(v);
    }
    o.zeros(24).u32(tracks.len() as u32 + 1);
    body.extend_from_slice(&full(b"mvhd", 1, 0, &o.0));
    for (index, track) in tracks.iter().enumerate() {
        body.extend_from_slice(&trak(track, index as u32 + 1, &chunk_offsets[index], &chunk_counts[index], use_64));
    }
    body.extend_from_slice(&udta());
    boxed(b"moov", &body)
}

/// The only metadata written: which tool made the file.
fn udta() -> Vec<u8> {
    let text = |kind: &[u8; 4], value: &str| {
        let mut data = Out(Vec::new());
        data.u32(1).u32(0).bytes(value.as_bytes());
        boxed(kind, &boxed(b"data", &data.0))
    };
    let mut ilst = text(b"\xa9too", TOOL);
    ilst.extend_from_slice(&text(b"\xa9cmt", COMMENT));
    let mut hdlr = Out(Vec::new());
    hdlr.u32(0).bytes(b"mdir").bytes(b"appl").zeros(9);
    let mut meta = full(b"hdlr", 0, 0, &hdlr.0);
    meta.extend_from_slice(&boxed(b"ilst", &ilst));
    boxed(b"udta", &full(b"meta", 0, 0, &meta))
}

fn trak(track: &OutTrack, id: u32, chunk_offsets: &[u64], chunk_counts: &[u32], use_64: bool) -> Vec<u8> {
    let media_duration = track_duration(track);
    let edits = edits_for(track);
    let duration = if edits.is_empty() { to_movie(media_duration, track.timescale) } else { edits.iter().map(|e| e.segment_duration).sum() };
    let mut body = Vec::new();
    // tkhd: enabled and in the movie, times cleared.
    let mut o = Out(Vec::new());
    o.u64(0).u64(0).u32(id).u32(0).u64(duration).zeros(8).u16(0).u16(if track.video { 0 } else { 1 }).u16(if track.video { 0 } else { 0x100 }).u16(0);
    for v in track.matrix {
        o.u32(v as u32);
    }
    o.u32(if track.video { track.width } else { 0 }).u32(if track.video { track.height } else { 0 });
    body.extend_from_slice(&full(b"tkhd", 1, 3, &o.0));
    if !edits.is_empty() {
        let mut o = Out(Vec::new());
        o.u32(edits.len() as u32);
        for e in &edits {
            o.u64(e.segment_duration).u64(e.media_time as u64).u32(e.rate as u32);
        }
        body.extend_from_slice(&boxed(b"edts", &full(b"elst", 1, 0, &o.0)));
    }
    // mdia
    let mut mdia = Vec::new();
    let mut o = Out(Vec::new());
    o.u64(0).u64(0).u32(track.timescale).u64(media_duration).u16(track.language).u16(0);
    mdia.extend_from_slice(&full(b"mdhd", 1, 0, &o.0));
    let mut o = Out(Vec::new());
    o.u32(0).bytes(if track.video { b"vide" } else { b"soun" }).zeros(12).bytes(if track.video { b"VideoHandler\0" } else { b"SoundHandler\0" });
    mdia.extend_from_slice(&full(b"hdlr", 0, 0, &o.0));
    let mut minf = if track.video {
        full(b"vmhd", 0, 1, &[0; 8])
    } else {
        full(b"smhd", 0, 0, &[0; 4])
    };
    let mut dref = Out(Vec::new());
    dref.u32(1).bytes(&full(b"url ", 0, 1, &[]));
    minf.extend_from_slice(&boxed(b"dinf", &full(b"dref", 0, 0, &dref.0)));
    minf.extend_from_slice(&stbl(track, chunk_offsets, chunk_counts, use_64));
    mdia.extend_from_slice(&boxed(b"minf", &minf));
    body.extend_from_slice(&boxed(b"mdia", &mdia));
    boxed(b"trak", &body)
}

fn stbl(track: &OutTrack, chunk_offsets: &[u64], chunk_counts: &[u32], use_64: bool) -> Vec<u8> {
    let samples = &track.samples;
    let mut body = Vec::new();
    let mut o = Out(Vec::new());
    o.u32(1).bytes(&track.sample_entry);
    body.extend_from_slice(&full(b"stsd", 0, 0, &o.0));
    // stts: runs of equal durations.
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for s in samples {
        match runs.last_mut() {
            Some((n, d)) if *d == s.duration => *n += 1,
            _ => runs.push((1, s.duration)),
        }
    }
    let mut o = Out(Vec::new());
    o.u32(runs.len() as u32);
    for (n, d) in &runs {
        o.u32(*n).u32(*d);
    }
    body.extend_from_slice(&full(b"stts", 0, 0, &o.0));
    // ctts, when any sample is shown at a different time than it is decoded.
    if samples.iter().any(|s| s.cts != 0) {
        let signed = samples.iter().any(|s| s.cts < 0);
        let mut runs: Vec<(u32, i64)> = Vec::new();
        for s in samples {
            match runs.last_mut() {
                Some((n, c)) if *c == s.cts => *n += 1,
                _ => runs.push((1, s.cts)),
            }
        }
        let mut o = Out(Vec::new());
        o.u32(runs.len() as u32);
        for (n, c) in &runs {
            o.u32(*n).u32(*c as i32 as u32);
        }
        body.extend_from_slice(&full(b"ctts", if signed { 1 } else { 0 }, 0, &o.0));
    }
    // stss, when not every sample is a sync sample.
    if samples.iter().any(|s| !s.sync) {
        let list: Vec<u32> = samples.iter().enumerate().filter(|(_, s)| s.sync).map(|(i, _)| i as u32 + 1).collect();
        let mut o = Out(Vec::new());
        o.u32(list.len() as u32);
        for n in list {
            o.u32(n);
        }
        body.extend_from_slice(&full(b"stss", 0, 0, &o.0));
    }
    // stsc: runs of chunks with the same sample count.
    let mut stsc: Vec<(u32, u32)> = Vec::new();
    for (i, &count) in chunk_counts.iter().enumerate() {
        if stsc.last().map(|(_, c)| *c) != Some(count) {
            stsc.push((i as u32 + 1, count));
        }
    }
    let mut o = Out(Vec::new());
    o.u32(stsc.len() as u32);
    for (first, count) in stsc {
        o.u32(first).u32(count).u32(1);
    }
    body.extend_from_slice(&full(b"stsc", 0, 0, &o.0));
    // stsz
    let mut o = Out(Vec::new());
    o.u32(0).u32(samples.len() as u32);
    for s in samples {
        o.u32(s.size);
    }
    body.extend_from_slice(&full(b"stsz", 0, 0, &o.0));
    // stco or co64
    let mut o = Out(Vec::new());
    o.u32(chunk_offsets.len() as u32);
    for &offset in chunk_offsets {
        if use_64 { o.u64(offset); } else { o.u32(offset as u32); }
    }
    body.extend_from_slice(&full(if use_64 { b"co64" } else { b"stco" }, 0, 0, &o.0));
    boxed(b"stbl", &body)
}

/// Make a kept track's output settings from the source track.
pub fn keep(track: &Track, movie_timescale: u32) -> OutTrack {
    OutTrack {
        video: track.kind == Kind::Video,
        timescale: track.timescale,
        language: track.language,
        matrix: track.matrix,
        width: track.width,
        height: track.height,
        sample_entry: track.sample_entry.clone(),
        samples: track.samples.clone(),
        edits: track.edits.clone(),
        edit_timescale: movie_timescale,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn subtitle_tracks_keep_their_format_and_samples() {
        let file = include_bytes!("../../../tests/fixtures/video/subtitled.mp4");
        let at = file.windows(4).position(|w| w == b"moov").unwrap() - 4;
        let size = u32::from_be_bytes(file[at..at + 4].try_into().unwrap()) as usize;
        let movie = super::read_moov(&file[at..at + size], false).unwrap();
        let text = movie.tracks.iter().find(|t| matches!(&t.kind, super::Kind::Other(k) if k == "sbtl" || k == "text")).unwrap();
        assert_eq!(text.codec, "tx3g");
        assert!(text.samples.len() >= 3, "{}", text.samples.len());
    }

    use super::*;

    const SAMPLE_MP4: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.mp4");
    const SAMPLE_MOV: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.mov");
    const ROTATED: &[u8] = include_bytes!("../../../tests/fixtures/video/rotated.mp4");

    /// The moov box of a whole file, and whether it is QuickTime.
    fn moov_of(file: &[u8]) -> (&[u8], bool) {
        let list = atoms(file).unwrap();
        let quicktime = child(&list, "ftyp").map(|f| &f.body[..4] == b"qt  ").unwrap_or(false);
        (child(&list, "moov").unwrap().whole, quicktime)
    }

    fn read(file: &[u8]) -> Movie {
        let (moov, qt) = moov_of(file);
        read_moov(moov, qt).unwrap()
    }

    /// Remux a whole file in memory, the way the page does with file slices.
    fn remux(file: &[u8]) -> Vec<u8> {
        let movie = read(file);
        let tracks: Vec<OutTrack> = movie.tracks.iter().filter(|t| t.kind != Kind::Other(t.codec.clone()) && matches!(t.kind, Kind::Video | Kind::Audio)).map(|t| keep(t, movie.timescale)).collect();
        let (mut out, runs) = write_header(&tracks, if movie.quicktime { "mov" } else { "mp4" });
        for run in runs {
            let track = &tracks[run.track as usize];
            for s in &track.samples[run.first as usize..(run.first + run.count) as usize] {
                out.extend_from_slice(&file[s.offset as usize..s.offset as usize + s.size as usize]);
            }
        }
        out
    }

    #[test]
    fn reads_tracks_codecs_and_samples() {
        let movie = read(SAMPLE_MP4);
        assert!(!movie.quicktime && !movie.fragmented);
        let video = movie.tracks.iter().find(|t| t.kind == Kind::Video).unwrap();
        assert_eq!((video.coded_width, video.coded_height), (320, 240));
        assert!(video.codec_string.starts_with("avc1.64"), "{}", video.codec_string);
        assert_eq!(video.samples.len(), 60);
        assert!(video.samples[0].sync && video.samples.iter().filter(|s| s.sync).count() >= 2);
        assert!(video.samples.iter().any(|s| s.cts != 0), "B-frames have composition offsets");
        let audio = movie.tracks.iter().find(|t| t.kind == Kind::Audio).unwrap();
        assert_eq!(audio.codec_string, "mp4a.40.2");
        assert_eq!((audio.channels, audio.sample_rate), (2, 48000));
        assert!(!audio.description.is_empty());
        // Sample offsets point at real data inside the file.
        for s in &video.samples {
            assert!(s.offset as usize + s.size as usize <= SAMPLE_MP4.len());
        }
    }

    #[test]
    fn lists_the_metadata_found() {
        let mp4 = read(SAMPLE_MP4).metadata;
        for item in ["Location (GPS)", "Camera or phone make", "Camera or phone model", "Title", "Comment or description", "Creation date"] {
            assert!(mp4.iter().any(|m| m == item), "{item} missing from {mp4:?}");
        }
        let mov = read(SAMPLE_MOV).metadata;
        assert!(mov.iter().any(|m| m == "Software or encoder name"), "{mov:?}");
        // Every key the fixtures use has a plain name.
        assert!(!mp4.iter().chain(mov.iter()).any(|m| m.starts_with("Other metadata")), "{mp4:?} {mov:?}");
        assert!(mov.iter().any(|m| m == "Location (GPS)"), "{mov:?}");
    }

    #[test]
    fn remuxing_keeps_every_sample_and_drops_the_metadata() {
        for file in [SAMPLE_MP4, SAMPLE_MOV, ROTATED] {
            let before = read(file);
            let out = remux(file);
            let after = read(&out);
            assert_eq!(after.quicktime, before.quicktime);
            for (a, b) in before.tracks.iter().zip(after.tracks.iter()) {
                assert_eq!(a.samples.len(), b.samples.len());
                for (x, y) in a.samples.iter().zip(b.samples.iter()) {
                    assert_eq!((x.size, x.dts, x.cts, x.duration, x.sync), (y.size, y.dts, y.cts, y.duration, y.sync));
                    assert_eq!(&file[x.offset as usize..][..x.size as usize], &out[y.offset as usize..][..y.size as usize]);
                }
                assert_eq!(a.sample_entry, b.sample_entry);
                assert_eq!(a.matrix, b.matrix);
                assert_eq!(a.edits.len(), b.edits.len());
            }
            // Only the tool's name and comment remain.
            let mut found = after.metadata.clone();
            found.sort();
            assert_eq!(found, vec!["Comment or description", "Software or encoder name"]);
            let text = String::from_utf8_lossy(&out);
            assert!(text.contains(TOOL) && text.contains(COMMENT));
            for gone in ["iPhone", "Private family trip", "Shot near our house", "+47.6062", "Lavf"] {
                assert!(!text.contains(gone), "{gone} is still in the file");
            }
        }
    }

    #[test]
    fn keeps_the_rotation() {
        let before = read(ROTATED).tracks.into_iter().find(|t| t.kind == Kind::Video).unwrap();
        assert_ne!(before.matrix, [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000], "the fixture is rotated");
        let after = read(&remux(ROTATED)).tracks.into_iter().find(|t| t.kind == Kind::Video).unwrap();
        assert_eq!(before.matrix, after.matrix);
    }

    #[test]
    fn writes_new_sample_entries_that_read_back() {
        let avcc = [1, 0x64, 0, 0x1f, 0xff, 0xe0, 0, 0];
        let entry = sample_entry("avc1.64001f", &avcc, 640, 360, 0, 0).unwrap();
        let mut track = Track { kind: Kind::Video, ..read(SAMPLE_MP4).tracks[0].clone() };
        read_sample_entry(&mut track, &atoms(&entry).unwrap()[0]).unwrap();
        assert_eq!((track.coded_width, track.coded_height, track.codec_string.as_str()), (640, 360, "avc1.64001f"));
        let entry = sample_entry("mp4a.40.2", &[0x11, 0x90], 0, 0, 2, 48000).unwrap();
        let mut track = Track { kind: Kind::Audio, ..track };
        read_sample_entry(&mut track, &atoms(&entry).unwrap()[0]).unwrap();
        assert_eq!((track.codec_string.as_str(), track.channels, track.sample_rate, track.description.as_slice()), ("mp4a.40.2", 2, 48000, &[0x11u8, 0x90][..]));
        let head = [b"OpusHead".as_slice(), &[1, 1, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]].concat();
        let entry = sample_entry("opus", &head, 0, 0, 1, 48000).unwrap();
        read_sample_entry(&mut track, &atoms(&entry).unwrap()[0]).unwrap();
        assert_eq!((track.codec_string.as_str(), track.channels), ("opus", 1));
        assert_eq!(track.description, head, "dOps converts back to the same OpusHead");
    }

    #[test]
    fn new_tracks_start_at_their_first_shown_frame() {
        // Encoded video with a composition offset gets an edit list that hides the delay.
        let mut track = keep(&read(SAMPLE_MP4).tracks[0], 1000);
        track.edits.clear();
        for s in &mut track.samples {
            s.cts += 1000;
        }
        let edits = edits_for(&track);
        assert_eq!(edits.len(), 1);
        assert!(edits[0].media_time >= 1000);
    }

    #[test]
    fn write_remuxed_files_for_checking_by_hand() {
        let Ok(out) = std::env::var("REMUX_OUT") else { return };
        for (name, file) in [("sample.mp4", SAMPLE_MP4), ("sample.mov", SAMPLE_MOV), ("rotated.mp4", ROTATED)] {
            std::fs::write(format!("{out}/{name}"), remux(file)).unwrap();
        }
    }

    #[test]
    fn reads_fragmented_files_like_the_original() {
        const FRAGMENTED: &[u8] = include_bytes!("../../../tests/fixtures/video/fragmented.mp4");
        let list = atoms(FRAGMENTED).unwrap();
        let mut moofs = Vec::new();
        let mut pos = 0u64;
        for a in &list {
            if a.kind == "moof" {
                moofs.push((pos, a.whole));
            }
            pos += a.whole.len() as u64;
        }
        let mut movie = read(FRAGMENTED);
        assert!(movie.fragmented);
        read_fragments(&mut movie, child(&list, "moov").unwrap().whole, &moofs).unwrap();
        let original = read(SAMPLE_MP4);
        for kind in [Kind::Video, Kind::Audio] {
            let a = original.tracks.iter().find(|t| t.kind == kind).unwrap();
            let b = movie.tracks.iter().find(|t| t.kind == kind).unwrap();
            assert_eq!(a.samples.len(), b.samples.len());
            for (x, y) in a.samples.iter().zip(b.samples.iter()) {
                assert_eq!((x.size, x.cts, x.sync), (y.size, y.cts, y.sync));
                assert_eq!(&SAMPLE_MP4[x.offset as usize..][..x.size as usize], &FRAGMENTED[y.offset as usize..][..y.size as usize]);
            }
            // ffmpeg writes the fragmented audio's AAC priming as a longer first sample instead of an edit list, so
            // only the video's timing matches exactly.
            if kind == Kind::Video {
                assert_eq!(a.samples.iter().map(|s| (s.dts, s.duration)).collect::<Vec<_>>(), b.samples.iter().map(|s| (s.dts, s.duration)).collect::<Vec<_>>());
            }
        }
    }

    #[test]
    fn writes_m4a_brands() {
        let movie = read(SAMPLE_MP4);
        let tracks: Vec<OutTrack> = movie.tracks.iter().filter(|t| t.kind == Kind::Audio).map(|t| keep(t, movie.timescale)).collect();
        let (header, _) = write_header(&tracks, "m4a");
        assert_eq!(&header[8..12], b"M4A ");
    }

    #[test]
    fn explains_files_without_a_movie_header() {
        assert!(read_moov(b"\0\0\0\x08free", false).unwrap_err().contains("no movie header"));
    }
}
