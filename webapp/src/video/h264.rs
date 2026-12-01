//! H.264 parameter sets: read the picture size and colours from a sequence parameter set, and build or repair the
//! avcC description MP4 and Matroska carry them in.

/// What the page needs from a sequence parameter set. The colour codes are those of ITU-T H.273: 2 is unspecified.
#[derive(Debug, Clone, PartialEq)]
pub struct Sps {
    pub width: u32,
    pub height: u32,
    pub full_range: bool,
    pub primaries: u32,
    pub transfer: u32,
    pub matrix: u32,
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

pub fn sps(nal: &[u8]) -> Option<Sps> {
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
    let mut out = Sps { width, height, full_range: false, primaries: 2, transfer: 2, matrix: 2 };
    // The video usability information, when there is any: only its colour fields are read.
    if r.bit() == Some(1) {
        if r.bit() == Some(1) && r.bits(8) == Some(255) {
            r.bits(32);
        }
        if r.bit() == Some(1) {
            r.bit();
        }
        if r.bit() == Some(1) {
            r.bits(3); // video format
            out.full_range = r.bit() == Some(1);
            if r.bit() == Some(1) {
                out.primaries = r.bits(8).unwrap_or(2);
                out.transfer = r.bits(8).unwrap_or(2);
                out.matrix = r.bits(8).unwrap_or(2);
            }
        }
    }
    Some(out)
}

/// The picture size from an H.264 sequence parameter set, after cropping.
pub fn sps_size(nal: &[u8]) -> Option<(u32, u32)> {
    sps(nal).map(|s| (s.width, s.height))
}


/// An avcC description holding one sequence and one picture parameter set.
pub fn avcc(sps: &[u8], pps: &[u8]) -> Vec<u8> {
    let mut out = vec![1, sps[1], sps[2], sps[3], 0xff, 0xe1];
    out.extend_from_slice(&(sps.len() as u16).to_be_bytes());
    out.extend_from_slice(sps);
    out.push(1);
    out.extend_from_slice(&(pps.len() as u16).to_be_bytes());
    out.extend_from_slice(pps);
    out
}

/// The parameter sets in an avcC description, or None when it isn't a valid one.
pub fn avcc_sets(description: &[u8]) -> Option<(Vec<&[u8]>, Vec<&[u8]>)> {
    if description.len() < 7 || description[0] != 1 {
        return None;
    }
    let mut at = 5;
    let read = |count: usize, kind: u8, at: &mut usize| -> Option<Vec<&[u8]>> {
        let mut sets = Vec::new();
        for _ in 0..count {
            let n = u16::from_be_bytes([*description.get(*at)?, *description.get(*at + 1)?]) as usize;
            let set = description.get(*at + 2..*at + 2 + n)?;
            if set.is_empty() || set[0] & 0x1f != kind {
                return None;
            }
            sets.push(set);
            *at += 2 + n;
        }
        Some(sets)
    };
    let count = (description[at] & 0x1f) as usize;
    at += 1;
    let sps = read(count, 7, &mut at)?;
    let count = *description.get(at)? as usize;
    at += 1;
    let pps = read(count, 8, &mut at)?;
    // The profile, constraints, and level after the version must be the first parameter set's own.
    if sps.is_empty() || pps.is_empty() || sps[0].len() < 4 || sps[0][1..4] != description[1..4] {
        return None;
    }
    Some((sps, pps))
}

/// A valid avcC description for an encoder's output. Firefox's H.264 encoder (checked in Firefox 159) gives one with
/// each parameter set's first byte written twice, which players misread, but puts correct parameter sets in its key
/// frames too, so those are used. `key_frame` is the first key frame, its NAL units each after a 4-byte length.
pub fn repair_avcc(description: &[u8], key_frame: &[u8]) -> Vec<u8> {
    if avcc_sets(description).is_some() {
        return description.to_vec();
    }
    let (mut sps, mut pps) = (None, None);
    let mut at = 0;
    while at + 4 <= key_frame.len() {
        let n = u32::from_be_bytes([key_frame[at], key_frame[at + 1], key_frame[at + 2], key_frame[at + 3]]) as usize;
        let Some(nal) = key_frame.get(at + 4..at + 4 + n) else { break };
        match nal.first().map(|b| b & 0x1f) {
            Some(7) if sps.is_none() && nal.len() >= 4 => sps = Some(nal),
            Some(8) if pps.is_none() => pps = Some(nal),
            _ => {}
        }
        at += 4 + n;
    }
    match (sps, pps) {
        (Some(sps), Some(pps)) => avcc(sps, pps),
        _ => description.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MP4: &[u8] = include_bytes!("../../../tests/fixtures/video/sample.mp4");

    /// sample.mp4's avcC, found by its box name.
    fn sample_avcc() -> &'static [u8] {
        let at = MP4.windows(4).position(|w| w == b"avcC").unwrap();
        let size = u32::from_be_bytes(MP4[at - 4..at].try_into().unwrap()) as usize;
        &MP4[at + 4..at - 4 + size]
    }

    #[test]
    fn reads_sizes_and_colours_from_parameter_sets() {
        let (sps, _) = avcc_sets(sample_avcc()).unwrap();
        let s = super::sps(sps[0]).unwrap();
        assert_eq!((s.width, s.height), (320, 240));
        // A full-range stream marked with the RGB matrix (0), as a VA-API screen recorder wrote one.
        let recorder = [
            0x67, 0x64, 0x08, 0x33, 0xac, 0x2c, 0xac, 0x02, 0x74, 0x0b, 0x3e, 0xa7, 0x9b, 0x81, 0x01, 0x00, 0x20, 0x00, 0x00, 0x03, 0x00, 0x20, 0x00,
            0x00, 0x0f, 0x1d, 0x18, 0x00, 0x07, 0x27, 0x08, 0x00, 0x0e, 0x4e, 0x15, 0xee, 0x70, 0x0f, 0x08, 0x04, 0x13, 0x80,
        ];
        let s = super::sps(&recorder).unwrap();
        assert_eq!((s.width, s.height, s.full_range, s.primaries, s.transfer, s.matrix), (2510, 1412, true, 2, 2, 0));
    }

    #[test]
    fn keeps_a_valid_description() {
        let d = sample_avcc();
        assert_eq!(repair_avcc(d, &[]), d.to_vec());
    }

    #[test]
    fn rebuilds_a_description_with_doubled_header_bytes_from_the_key_frame() {
        // Firefox 159's description and the start of its first key frame, at 640 x 360.
        let firefox = [0x01, 0x64, 0x00, 0x1f, 0x03, 0x01, 0x00, 0x19, 0x67, 0x67, 0x64, 0x00, 0x1f, 0xac, 0xd9, 0x40, 0xa0, 0x2f, 0xf9, 0x61, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x1e, 0x84, 0x80, 0x0f, 0x18, 0x31, 0x96, 0x01, 0x00, 0x06, 0x68, 0x68, 0xeb, 0xec, 0xb2, 0x2c];
        assert!(avcc_sets(&firefox).is_none());
        let sps = &firefox[9..33];
        let pps = &firefox[37..42];
        let mut key = Vec::new();
        for nal in [sps, pps, &[0x65, 0x88, 0x84][..]] {
            key.extend_from_slice(&(nal.len() as u32).to_be_bytes());
            key.extend_from_slice(nal);
        }
        let fixed = repair_avcc(&firefox, &key);
        let (s, p) = avcc_sets(&fixed).unwrap();
        assert_eq!((&s, &p), (&vec![sps], &vec![pps]));
        assert_eq!(sps_size(s[0]), Some((640, 360)));
    }
}
