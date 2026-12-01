//! MPEG transport streams (.ts, .mts, .m2ts): read H.264 video and AAC or MP3 audio as frames.
//!
//! A transport stream splits every frame across 188-byte packets (192 in camcorder .mts and .m2ts files), so frames
//! can't be sliced from the file as MP4 and Matroska frames are. The reader is fed the file in chunks, rebuilds each
//! frame, and hands the frames back to the page as it goes, which keeps them in Blobs rather than in memory. H.264
//! frames are rewritten from start codes to the length-prefixed form MP4 and Matroska use, with the stream's
//! parameter sets moved into an avcC description; AAC frames lose their ADTS headers, which become an
//! AudioSpecificConfig.

#[derive(Debug, Clone, Default)]
pub struct TsTrack {
    pub pid: u16,
    pub stream_type: u8,
    pub codec_string: String,
    pub description: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub channels: u32,
    pub sample_rate: u32,
    /// Frames read: size, presentation and decode time in microseconds, duration in microseconds (0 when not
    /// known), and key frame.
    pub frames: Vec<(u32, i64, i64, i64, bool)>,
    sps: Vec<u8>,
    pps: Vec<u8>,
    started: bool,
    pes: Vec<u8>,
    pes_pts: Option<i64>,
    pes_dts: Option<i64>,
    pending_audio_time: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct Reader {
    packet_size: usize,
    pmt_pids: Vec<u16>,
    pub tracks: Vec<TsTrack>,
    pub skipped: Vec<String>,
    pub metadata: Vec<String>,
    pos: u64,
    /// Frames finished since the last call: track, key, pts, dts, duration, and bytes.
    out: Vec<u8>,
    pub done: bool,
}

/// Microseconds from a 90 kHz time.
fn us(ticks: i64) -> i64 {
    ticks * 100 / 9
}

fn read_time(b: &[u8]) -> i64 {
    (((b[0] as i64 >> 1) & 7) << 30) | ((b[1] as i64) << 22) | (((b[2] as i64) >> 1) << 15) | ((b[3] as i64) << 7) | ((b[4] as i64) >> 1)
}

impl Reader {
    /// Read a chunk of the file starting at `offset`. Returns where to read next. Frames finished in this chunk are
    /// collected for `take_frames`.
    pub fn feed(&mut self, chunk: &[u8], offset: u64) -> Result<u64, String> {
        if self.packet_size == 0 {
            self.packet_size = detect(chunk).ok_or("This is not an MPEG transport stream this tool can read.")?;
        }
        let size = self.packet_size;
        let lead = size - 188;
        let mut at = (self.pos.saturating_sub(offset)) as usize;
        while at + size <= chunk.len() {
            let packet = &chunk[at + lead..at + size];
            if packet[0] != 0x47 {
                // Lost sync: find the next sync byte.
                at += 1;
                continue;
            }
            self.packet(packet)?;
            at += size;
        }
        self.pos = offset + at as u64;
        Ok(self.pos)
    }

    fn packet(&mut self, p: &[u8]) -> Result<(), String> {
        let start = p[1] & 0x40 != 0;
        let pid = (((p[1] & 0x1f) as u16) << 8) | p[2] as u16;
        let adaptation = (p[3] >> 4) & 3;
        let mut at = 4;
        if adaptation == 2 || adaptation == 3 {
            at += 1 + p[4] as usize;
        }
        if adaptation == 2 || at >= 188 {
            return Ok(());
        }
        let payload = &p[at..];
        if pid == 0x11 {
            // The service description table names the channel or recording and who made it.
            if start && payload.get(1 + *payload.first().unwrap_or(&0) as usize) == Some(&0x42) {
                let note = "Service and provider names".to_string();
                if !self.metadata.contains(&note) {
                    self.metadata.push(note);
                }
            }
        } else if pid == 0 {
            if start {
                self.read_pat(payload);
            }
        } else if self.pmt_pids.contains(&pid) {
            if start {
                self.read_pmt(payload);
            }
        } else if let Some(index) = self.tracks.iter().position(|t| t.pid == pid) {
            if start {
                self.finish_pes(index);
                let track = &mut self.tracks[index];
                track.pes.clear();
                track.pes_pts = None;
                track.pes_dts = None;
                // The PES header: start code, stream ID, length, flags, and the times.
                if payload.len() >= 9 && payload[..3] == [0, 0, 1] {
                    let flags = payload[7];
                    let header = 9 + payload[8] as usize;
                    if flags & 0x80 != 0 && payload.len() >= 14 {
                        track.pes_pts = Some(read_time(&payload[9..14]));
                    }
                    if flags & 0x40 != 0 && payload.len() >= 19 {
                        track.pes_dts = Some(read_time(&payload[14..19]));
                    }
                    track.pes.extend_from_slice(payload.get(header..).unwrap_or_default());
                    track.started = true;
                }
            } else if self.tracks[index].started {
                self.tracks[index].pes.extend_from_slice(payload);
            }
        }
        Ok(())
    }

    fn read_pat(&mut self, payload: &[u8]) {
        let Some(table) = section(payload) else { return };
        for entry in table.chunks(4) {
            if entry.len() == 4 {
                let program = u16::from_be_bytes([entry[0], entry[1]]);
                let pid = (((entry[2] & 0x1f) as u16) << 8) | entry[3] as u16;
                if program != 0 && !self.pmt_pids.contains(&pid) {
                    self.pmt_pids.push(pid);
                }
            }
        }
    }

    fn read_pmt(&mut self, payload: &[u8]) {
        let Some(table) = section(payload) else { return };
        if table.len() < 4 {
            return;
        }
        let info = (((table[2] & 0x0f) as usize) << 8) | table[3] as usize;
        let mut at = 4 + info;
        while at + 5 <= table.len() {
            let stream_type = table[at];
            let pid = (((table[at + 1] & 0x1f) as u16) << 8) | table[at + 2] as u16;
            let es_info = (((table[at + 3] & 0x0f) as usize) << 8) | table[at + 4] as usize;
            at += 5 + es_info;
            if self.tracks.iter().any(|t| t.pid == pid) {
                continue;
            }
            let codec = match stream_type {
                0x1b => "avc1",
                0x0f => "mp4a.40.2",
                0x03 | 0x04 => "mp3",
                // Private data: camcorder and some broadcast files carry audio this way. Its first frame says what
                // it is (finish_pes).
                0x06 => "",
                other => {
                    let name = match other {
                        0x24 => "HEVC video",
                        0x81 => "AC-3 audio",
                        0x02 | 0x01 => "MPEG-2 video",
                        0x87 => "E-AC-3 audio",
                        _ => "another track",
                    };
                    let note = format!("{name} (not supported in transport streams yet, so it is left out)");
                    if !self.skipped.contains(&note) {
                        self.skipped.push(note);
                    }
                    continue;
                }
            };
            self.tracks.push(TsTrack { pid, stream_type, codec_string: codec.into(), ..Default::default() });
        }
    }

    /// A PES is finished: turn it into frames.
    fn finish_pes(&mut self, index: usize) {
        let track = &mut self.tracks[index];
        if track.pes.is_empty() || !track.started {
            return;
        }
        let pes = std::mem::take(&mut track.pes);
        let pts = track.pes_pts.map(us);
        let dts = track.pes_dts.map(us).or(pts);
        if track.stream_type == 0x06 {
            // Recognise private data by its first frame: ADTS (AAC) or MPEG audio (MP3). Anything else is left out.
            let sync = pes.len() >= 2 && pes[0] == 0xff;
            track.stream_type = if sync && pes[1] & 0xf6 == 0xf0 { 0x0f } else if sync && pes[1] & 0xe0 == 0xe0 { 0x03 } else { 0xff };
            if track.stream_type == 0xff {
                let note = "AC-3 or other audio (not supported in transport streams yet, so it is left out)".to_string();
                if !self.skipped.contains(&note) {
                    self.skipped.push(note);
                }
            }
        }
        let track = &mut self.tracks[index];
        match track.stream_type {
            0xff => {}
            0x1b => self.h264_frame(index, &pes, pts, dts),
            0x0f => self.adts_frames(index, &pes, pts),
            _ => {
                if track.codec_string.is_empty() {
                    track.codec_string = "mp3".into();
                }
                self.mp3_frames(index, &pes, pts)
            }
        }
    }

    fn emit(&mut self, index: usize, key: bool, pts: i64, dts: i64, duration: i64, bytes: &[u8]) {
        self.out.push(index as u8);
        self.out.push(key as u8);
        self.out.extend_from_slice(&(pts as f64).to_le_bytes());
        self.out.extend_from_slice(&(dts as f64).to_le_bytes());
        self.out.extend_from_slice(&(duration as f64).to_le_bytes());
        self.out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        self.out.extend_from_slice(bytes);
        self.tracks[index].frames.push((bytes.len() as u32, pts, dts, duration, key));
    }

    fn h264_frame(&mut self, index: usize, pes: &[u8], pts: Option<i64>, dts: Option<i64>) {
        let mut frame = Vec::with_capacity(pes.len());
        let mut key = false;
        for nal in nal_units(pes) {
            if nal.is_empty() {
                continue;
            }
            let kind = nal[0] & 0x1f;
            let track = &mut self.tracks[index];
            match kind {
                7 => {
                    if track.sps.is_empty() {
                        track.sps = nal.to_vec();
                        if let Some((w, h)) = sps_size(nal) {
                            track.width = w;
                            track.height = h;
                        }
                    }
                }
                8 => {
                    if track.pps.is_empty() {
                        track.pps = nal.to_vec();
                    }
                }
                9 => {}
                _ => {
                    if kind == 5 {
                        key = true;
                    }
                    frame.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                    frame.extend_from_slice(nal);
                }
            }
        }
        let track = &mut self.tracks[index];
        if track.description.is_empty() && !track.sps.is_empty() && !track.pps.is_empty() {
            let sps = &track.sps;
            let mut avcc = vec![1, sps[1], sps[2], sps[3], 0xff, 0xe1];
            avcc.extend_from_slice(&(sps.len() as u16).to_be_bytes());
            avcc.extend_from_slice(sps);
            avcc.push(1);
            avcc.extend_from_slice(&(track.pps.len() as u16).to_be_bytes());
            avcc.extend_from_slice(&track.pps);
            track.codec_string = format!("avc1.{:02x}{:02x}{:02x}", sps[1], sps[2], sps[3]);
            track.description = avcc;
        }
        // Start at the first key frame with its parameter sets, so the video decodes from its first frame.
        if frame.is_empty() || (track.frames.is_empty() && (!key || track.description.is_empty())) {
            return;
        }
        let (Some(pts), Some(dts)) = (pts, dts) else { return };
        self.emit(index, key, pts, dts, 0, &frame);
    }

    fn adts_frames(&mut self, index: usize, pes: &[u8], pts: Option<i64>) {
        let mut at = 0;
        let mut time = pts.or(self.tracks[index].pending_audio_time);
        while at + 7 <= pes.len() {
            if pes[at] != 0xff || pes[at + 1] & 0xf0 != 0xf0 {
                at += 1;
                continue;
            }
            let h = &pes[at..];
            let protection_absent = h[1] & 1 == 1;
            let profile = (h[2] >> 6) + 1;
            let rate_index = (h[2] >> 2) & 0x0f;
            let channels = (((h[2] & 1) as u32) << 2) | ((h[3] >> 6) as u32);
            let length = ((((h[3] & 3) as usize) << 11) | ((h[4] as usize) << 3) | ((h[5] as usize) >> 5)).max(7);
            let header = if protection_absent { 7 } else { 9 };
            if at + length > pes.len() || length <= header {
                break;
            }
            let rate = *[96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350].get(rate_index as usize).unwrap_or(&48000);
            let track = &mut self.tracks[index];
            if track.description.is_empty() {
                let config = ((profile as u16) << 11) | ((rate_index as u16) << 7) | ((channels as u16) << 3);
                track.description = config.to_be_bytes().to_vec();
                track.codec_string = format!("mp4a.40.{profile}");
                track.channels = channels.max(1);
                track.sample_rate = rate;
            }
            let duration = 1024 * 1_000_000 / rate as i64;
            if let Some(t) = time {
                let data = pes[at + header..at + length].to_vec();
                self.emit(index, true, t, t, duration, &data);
                time = Some(t + duration);
            }
            at += length;
        }
        self.tracks[index].pending_audio_time = time;
    }

    fn mp3_frames(&mut self, index: usize, pes: &[u8], pts: Option<i64>) {
        let mut at = 0;
        let mut time = pts.or(self.tracks[index].pending_audio_time);
        while at + 4 <= pes.len() {
            let h = &pes[at..];
            if h[0] != 0xff || h[1] & 0xe0 != 0xe0 {
                at += 1;
                continue;
            }
            let version = (h[1] >> 3) & 3; // 3 MPEG-1, 2 MPEG-2, 0 MPEG-2.5
            let layer = (h[1] >> 1) & 3; // 1 Layer III
            let bitrate_index = (h[2] >> 4) as usize;
            let rate_index = ((h[2] >> 2) & 3) as usize;
            let padding = ((h[2] >> 1) & 1) as usize;
            let mono = (h[3] >> 6) == 3;
            if layer != 1 || bitrate_index == 0 || bitrate_index == 15 || rate_index == 3 || version == 1 {
                at += 1;
                continue;
            }
            let mpeg1 = version == 3;
            let bitrates1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
            let bitrates2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
            let bitrate = if mpeg1 { bitrates1[bitrate_index] } else { bitrates2[bitrate_index] } * 1000;
            let rate = [[44100, 48000, 32000], [22050, 24000, 16000], [11025, 12000, 8000]][if mpeg1 { 0 } else if version == 2 { 1 } else { 2 }][rate_index];
            let samples = if mpeg1 { 1152 } else { 576 };
            let length = samples / 8 * bitrate / rate + padding;
            if at + length > pes.len() || length < 4 {
                break;
            }
            let track = &mut self.tracks[index];
            if track.sample_rate == 0 {
                track.sample_rate = rate as u32;
                track.channels = if mono { 1 } else { 2 };
            }
            let duration = samples as i64 * 1_000_000 / rate as i64;
            if let Some(t) = time {
                let data = pes[at..at + length].to_vec();
                self.emit(index, true, t, t, duration, &data);
                time = Some(t + duration);
            }
            at += length;
        }
        self.tracks[index].pending_audio_time = time;
    }

    /// The frames finished since the last call, for the page to store: track, key, pts, dts, duration, size, bytes.
    pub fn take_frames(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.out)
    }

    /// Call once the whole file has been fed, to finish the last frame of each track.
    pub fn finish(&mut self) {
        for index in 0..self.tracks.len() {
            self.finish_pes(index);
        }
        self.done = true;
    }

    /// Tracks that held frames this tool can use.
    pub fn usable(&self) -> Vec<usize> {
        (0..self.tracks.len()).filter(|&i| !self.tracks[i].frames.is_empty() && self.tracks[i].stream_type != 0xff).collect()
    }
}

/// The packet size: 188, or 192 for camcorder files that put a 4-byte time before each packet.
fn detect(b: &[u8]) -> Option<usize> {
    for (size, lead) in [(188usize, 0usize), (192, 4)] {
        let checks = (0..3).map(|i| lead + i * size).filter(|&i| i < b.len()).collect::<Vec<_>>();
        if !checks.is_empty() && checks.iter().all(|&i| b[i] == 0x47) {
            return Some(size);
        }
    }
    None
}

/// The body of a PSI section (PAT or PMT) that starts in this payload, without its header and CRC.
fn section(payload: &[u8]) -> Option<&[u8]> {
    let pointer = *payload.first()? as usize;
    let s = payload.get(1 + pointer..)?;
    if s.len() < 8 {
        return None;
    }
    let length = (((s[1] & 0x0f) as usize) << 8) | s[2] as usize;
    let end = (3 + length).min(s.len());
    s.get(8..end.saturating_sub(4))
}

/// The NAL units of an H.264 stream in start-code (Annex B) form.
fn nal_units(b: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= b.len() {
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut out = Vec::new();
    for (n, &start) in starts.iter().enumerate() {
        let mut end = starts.get(n + 1).map(|&next| next - 3).unwrap_or(b.len());
        // A 4-byte start code leaves a zero before the next one.
        while end > start && b[end - 1] == 0 && n + 1 < starts.len() {
            end -= 1;
        }
        out.push(&b[start..end]);
    }
    out
}

/// Bits of a NAL unit, with emulation prevention bytes removed, read as Exp-Golomb codes.
struct Bits {
    data: Vec<u8>,
    pos: usize,
}

impl Bits {
    fn new(nal: &[u8]) -> Self {
        let mut data = Vec::with_capacity(nal.len());
        let mut zeros = 0;
        for &b in nal {
            if zeros >= 2 && b == 3 {
                zeros = 0;
                continue;
            }
            zeros = if b == 0 { zeros + 1 } else { 0 };
            data.push(b);
        }
        Self { data, pos: 0 }
    }
    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.pos / 8)?;
        let bit = (byte >> (7 - self.pos % 8)) & 1;
        self.pos += 1;
        Some(bit as u32)
    }
    fn bits(&mut self, n: u32) -> Option<u32> {
        let mut v = 0;
        for _ in 0..n {
            v = (v << 1) | self.bit()?;
        }
        Some(v)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1u32 << zeros) - 1 + self.bits(zeros)?)
    }
    fn se(&mut self) -> Option<i32> {
        let v = self.ue()?;
        Some(if v % 2 == 1 { v.div_ceil(2) as i32 } else { -((v / 2) as i32) })
    }
}

/// The picture size from an H.264 sequence parameter set, after cropping.
pub fn sps_size(nal: &[u8]) -> Option<(u32, u32)> {
    let mut r = Bits::new(nal);
    r.bits(8)?; // NAL header
    let profile = r.bits(8)?;
    r.bits(16)?; // constraints and level
    r.ue()?; // sps id
    let mut chroma = 1;
    if [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].contains(&profile) {
        chroma = r.ue()?;
        if chroma == 3 {
            r.bit()?;
        }
        r.ue()?;
        r.ue()?;
        r.bit()?;
        if r.bit()? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.bit()? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..size {
                        if next != 0 {
                            next = (last + r.se()? + 256) % 256;
                        }
                        last = if next == 0 { last } else { next };
                    }
                }
            }
        }
    }
    r.ue()?; // log2 max frame num
    let poc_type = r.ue()?;
    if poc_type == 0 {
        r.ue()?;
    } else if poc_type == 1 {
        r.bit()?;
        r.se()?;
        r.se()?;
        for _ in 0..r.ue()? {
            r.se()?;
        }
    }
    r.ue()?; // max ref frames
    r.bit()?;
    let width_mbs = r.ue()? + 1;
    let height_units = r.ue()? + 1;
    let frame_mbs_only = r.bit()?;
    if frame_mbs_only == 0 {
        r.bit()?;
    }
    r.bit()?;
    let mut width = width_mbs * 16;
    let mut height = height_units * 16 * (2 - frame_mbs_only);
    if r.bit()? == 1 {
        let (left, right, top, bottom) = (r.ue()?, r.ue()?, r.ue()?, r.ue()?);
        let (cx, cy) = match chroma {
            0 => (1, 2 - frame_mbs_only),
            1 => (2, 2 * (2 - frame_mbs_only)),
            2 => (2, 2 - frame_mbs_only),
            _ => (1, 2 - frame_mbs_only),
        };
        width = width.saturating_sub((left + right) * cx);
        height = height.saturating_sub((top + bottom) * cy);
    }
    Some((width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TS: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.ts");
    const M2TS: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.m2ts");
    const MP4: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.mp4");

    fn read(file: &[u8], chunk: usize) -> (Reader, Vec<u8>) {
        let mut r = Reader::default();
        let mut frames = Vec::new();
        let mut at = 0u64;
        while (at as usize) < file.len() {
            let end = (at as usize + chunk).min(file.len());
            let next = r.feed(&file[at as usize..end], at).unwrap();
            frames.extend(r.take_frames());
            if next == at && end == file.len() {
                break;
            }
            at = next;
        }
        r.finish();
        frames.extend(r.take_frames());
        (r, frames)
    }

    #[test]
    fn reads_h264_and_aac_from_a_transport_stream() {
        for chunk in [188 * 3, 4096, 1 << 20] {
            let (r, _) = read(TS, chunk);
            assert_eq!(r.tracks.len(), 2);
            let video = &r.tracks[0];
            assert!(video.codec_string.starts_with("avc1.64"), "{}", video.codec_string);
            assert_eq!((video.width, video.height), (320, 240));
            assert_eq!(video.frames.len(), 60, "chunk {chunk}");
            assert!(video.frames[0].4, "starts at a key frame");
            assert_eq!(&video.description[..1], &[1]);
            let audio = &r.tracks[1];
            assert_eq!((audio.codec_string.as_str(), audio.channels, audio.sample_rate), ("mp4a.40.2", 2, 48000));
            assert_eq!(audio.description, vec![0x11, 0x90]);
            assert!(audio.frames.len() >= 93, "{}", audio.frames.len());
        }
    }

    #[test]
    fn h264_frames_match_the_mp4_they_came_from() {
        // sample.ts was made from sample.mp4 without re-encoding, so each rebuilt frame has the same NAL units.
        let (r, out) = read(TS, 4096);
        let movie = {
            let mut pos = 0;
            let mut moov = &MP4[..0];
            while pos + 8 <= MP4.len() {
                let size = u32::from_be_bytes(MP4[pos..pos + 4].try_into().unwrap()) as usize;
                if &MP4[pos + 4..pos + 8] == b"moov" {
                    moov = &MP4[pos..pos + size];
                }
                pos += size;
            }
            super::super::mp4::read_moov(moov, false).unwrap()
        };
        let source = &movie.tracks[0].samples;
        // Walk the frames the reader handed back, and compare the video ones.
        let mut at = 0;
        let mut n = 0;
        while at < out.len() {
            let track = out[at];
            let size = u32::from_le_bytes(out[at + 26..at + 30].try_into().unwrap()) as usize;
            let bytes = &out[at + 30..at + 30 + size];
            if track == 0 {
                let s = source[n];
                let original = &MP4[s.offset as usize..s.offset as usize + s.size as usize];
                // The MP4 frame may carry SEI or parameter sets the transport stream's frame doesn't, so compare the
                // slices (NAL types 1 and 5).
                let slices = |b: &[u8]| {
                    let mut list = Vec::new();
                    let mut i = 0;
                    while i + 4 <= b.len() {
                        let len = u32::from_be_bytes(b[i..i + 4].try_into().unwrap()) as usize;
                        let nal = &b[i + 4..(i + 4 + len).min(b.len())];
                        if matches!(nal.first().map(|h| h & 0x1f), Some(1) | Some(5)) {
                            list.push(nal.to_vec());
                        }
                        i += 4 + len;
                    }
                    list
                };
                assert_eq!(slices(bytes), slices(original), "frame {n}");
                n += 1;
            }
            at += 30 + size;
        }
        assert_eq!(n, 60);
        assert_eq!(r.tracks[0].frames.len(), 60);
    }

    #[test]
    fn reads_192_byte_packets_and_mp3() {
        let (r, _) = read(M2TS, 192 * 5);
        assert_eq!(r.metadata, vec!["Service and provider names"]);
        assert_eq!(r.tracks.len(), 2);
        assert_eq!(r.tracks[0].frames.len(), 60);
        let audio = &r.tracks[1];
        assert_eq!((audio.codec_string.as_str(), audio.channels, audio.sample_rate), ("mp3", 2, 48000));
        assert!(audio.frames.len() >= 80, "{}", audio.frames.len());
    }

    #[test]
    fn reads_picture_sizes_from_parameter_sets() {
        let (r, _) = read(TS, 1 << 20);
        assert_eq!(sps_size(&r.tracks[0].sps), Some((320, 240)));
    }

    #[test]
    fn refuses_files_that_are_not_transport_streams() {
        let mut r = Reader::default();
        assert!(r.feed(b"not a transport stream at all, really", 0).is_err());
    }
}
