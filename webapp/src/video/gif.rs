//! Animated GIF: our own encoder (for Video to GIF) and decoder (for GIF to MP4), with no outside library.
//!
//! The encoder gives each frame its own palette of up to 255 colours, found by median cut, and maps pixels to it with
//! ordered (Bayer) dithering. Ordered dithering gives the same pixel the same colour in every frame while the picture
//! there stays the same, so each frame after the first only stores the pixels that changed: the rest are transparent
//! (index 255) over the frame before, and the frame is cropped to the box around what changed. That makes video GIFs
//! far smaller than storing every frame whole, and keeps still backgrounds from shimmering.

/// The transparent index every frame after the first uses for pixels that didn't change.
const KEEP: u8 = 255;
/// A pixel counts as unchanged when its colour is within this much of what the frame before shows there (the sum of
/// the three channels' differences), so video noise doesn't make every pixel "change".
const SAME: i32 = 12;

/// Bayer 8 × 8 thresholds, 0 to 63.
const BAYER: [u8; 64] = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9,
    41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

/// Writes an animated GIF a frame at a time. `add` returns the bytes ready so far, so the page can keep them in Blobs.
pub struct Encoder {
    width: u16,
    height: u16,
    /// Each pixel's colour in the video when the GIF last stored it, as RGB. A pixel is stored again only once the
    /// video has moved away from that colour, so the dithered picture stays put while the video stays the same, and
    /// slow changes still show once they add up.
    stored: Vec<u8>,
    out: Vec<u8>,
    frames: u32,
}

impl Encoder {
    /// A new GIF of this size that loops `loops` times (0 = forever).
    pub fn new(width: u16, height: u16, loops: u16) -> Self {
        let mut out = Vec::with_capacity(1 << 16);
        out.extend_from_slice(b"GIF89a");
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        // No global colour table: every frame has its own.
        out.extend_from_slice(&[0x00, 0, 0]);
        out.extend_from_slice(&[0x21, 0xff, 11]);
        out.extend_from_slice(b"NETSCAPE2.0");
        out.extend_from_slice(&[3, 1]);
        out.extend_from_slice(&loops.to_le_bytes());
        out.push(0);
        Self { width, height, stored: vec![0; width as usize * height as usize * 3], out, frames: 0 }
    }

    /// Add a frame of RGBA pixels (alpha is ignored), shown for `delay` hundredths of a second.
    pub fn add(&mut self, rgba: &[u8], delay: u16) -> Result<Vec<u8>, String> {
        let (w, h) = (self.width as usize, self.height as usize);
        if rgba.len() != w * h * 4 {
            return Err(format!("A frame of {w} × {h} needs {} bytes, not {}.", w * h * 4, rgba.len()));
        }
        let first = self.frames == 0;
        // Which pixels changed since the frame before, and the box around them.
        let mut changed = vec![first; w * h];
        let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if !first {
                    let d: i32 = (0..3).map(|c| (rgba[i * 4 + c] as i32 - self.stored[i * 3 + c] as i32).abs()).sum();
                    changed[i] = d > SAME;
                }
                if changed[i] {
                    x0 = x0.min(x);
                    y0 = y0.min(y);
                    x1 = x1.max(x + 1);
                    y1 = y1.max(y + 1);
                }
            }
        }
        if x1 == 0 {
            // Nothing changed: one transparent pixel holds the frame's time.
            (x0, y0, x1, y1) = (0, 0, 1, 1);
        }
        let (bw, bh) = (x1 - x0, y1 - y0);
        // The palette, from the pixels this frame stores.
        let mut counts = vec![0u32; 32768];
        for y in y0..y1 {
            for x in x0..x1 {
                let i = y * w + x;
                if changed[i] {
                    counts[key(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2])] += 1;
                }
            }
        }
        let palette = median_cut(&counts, 255);
        let mut nearest = vec![u16::MAX; 32768];
        let spread = dither_spread(&palette);
        let mut indexes = Vec::with_capacity(bw * bh);
        for y in y0..y1 {
            for x in x0..x1 {
                let i = y * w + x;
                if !changed[i] {
                    indexes.push(KEEP);
                    continue;
                }
                let t = (BAYER[(y & 7) * 8 + (x & 7)] as i32 * 2 - 63) * spread / 128;
                let c = |k: usize| (rgba[i * 4 + k] as i32 + t).clamp(0, 255) as u8;
                let (r, g, b) = (c(0), c(1), c(2));
                let k = key(r, g, b);
                if nearest[k] == u16::MAX {
                    nearest[k] = closest(&palette, r, g, b) as u16;
                }
                let index = nearest[k] as usize;
                indexes.push(index as u8);
                self.stored[i * 3..i * 3 + 3].copy_from_slice(&rgba[i * 4..i * 4 + 3]);
            }
        }
        // Graphic control: keep the frame (disposal 1), with index 255 transparent.
        let o = &mut self.out;
        o.extend_from_slice(&[0x21, 0xf9, 4, 0b0000_0101]);
        o.extend_from_slice(&delay.to_le_bytes());
        o.extend_from_slice(&[KEEP, 0]);
        // The image, with its own 256-colour table.
        o.push(0x2c);
        for v in [x0, y0, bw, bh] {
            o.extend_from_slice(&(v as u16).to_le_bytes());
        }
        o.push(0x87);
        for i in 0..256 {
            o.extend_from_slice(palette.get(i).unwrap_or(&[0, 0, 0]));
        }
        o.push(8);
        let data = lzw_encode(&indexes, 8);
        for block in data.chunks(255) {
            o.push(block.len() as u8);
            o.extend_from_slice(block);
        }
        o.push(0);
        self.frames += 1;
        Ok(std::mem::take(&mut self.out))
    }

    /// The end of the file.
    pub fn finish(&mut self) -> Vec<u8> {
        let mut rest = std::mem::take(&mut self.out);
        rest.push(0x3b);
        rest
    }
}

/// A 15-bit key for a colour: five bits a channel.
fn key(r: u8, g: u8, b: u8) -> usize {
    ((r as usize >> 3) << 10) | ((g as usize >> 3) << 5) | (b as usize >> 3)
}

fn unkey(k: usize) -> [i64; 3] {
    [((k >> 10) & 31) as i64 * 8 + 4, ((k >> 5) & 31) as i64 * 8 + 4, (k & 31) as i64 * 8 + 4]
}

/// Up to `n` colours that stand for the counted ones: the box of colours with the widest spread, weighted by how
/// many pixels it holds, is split at its median until there are `n` boxes, and each box gives its average.
fn median_cut(counts: &[u32], n: usize) -> Vec<[u8; 3]> {
    let colors: Vec<(usize, u32)> = counts.iter().enumerate().filter(|(_, c)| **c > 0).map(|(k, &c)| (k, c)).collect();
    if colors.is_empty() {
        return vec![[0, 0, 0]];
    }
    let mut boxes: Vec<Vec<(usize, u32)>> = vec![colors];
    while boxes.len() < n {
        let mut best = None;
        let mut best_score = 0i64;
        for (i, b) in boxes.iter().enumerate() {
            if b.len() < 2 {
                continue;
            }
            let (axis, range) = widest(b);
            let weight: i64 = b.iter().map(|c| c.1 as i64).sum();
            let score = range * (weight as f64).sqrt() as i64 + range;
            if score > best_score {
                best_score = score;
                best = Some((i, axis));
            }
        }
        let Some((i, axis)) = best else { break };
        let mut b = boxes.swap_remove(i);
        b.sort_by_key(|c| unkey(c.0)[axis]);
        let total: u64 = b.iter().map(|c| c.1 as u64).sum();
        let mut run = 0u64;
        let mut cut = 1;
        for (j, c) in b.iter().enumerate() {
            run += c.1 as u64;
            if run * 2 >= total {
                cut = (j + 1).clamp(1, b.len() - 1);
                break;
            }
        }
        let rest = b.split_off(cut);
        boxes.push(b);
        boxes.push(rest);
    }
    boxes
        .iter()
        .map(|b| {
            let total: i64 = b.iter().map(|c| c.1 as i64).sum::<i64>().max(1);
            let mut sum = [0i64; 3];
            for c in b {
                let v = unkey(c.0);
                for k in 0..3 {
                    sum[k] += v[k] * c.1 as i64;
                }
            }
            [(sum[0] / total) as u8, (sum[1] / total) as u8, (sum[2] / total) as u8]
        })
        .collect()
}

/// The channel with the widest range in a box of colours, and that range.
fn widest(b: &[(usize, u32)]) -> (usize, i64) {
    let mut low = [i64::MAX; 3];
    let mut high = [i64::MIN; 3];
    for c in b {
        let v = unkey(c.0);
        for k in 0..3 {
            low[k] = low[k].min(v[k]);
            high[k] = high[k].max(v[k]);
        }
    }
    (0..3).map(|k| (k, high[k] - low[k])).max_by_key(|x| x.1).unwrap()
}

/// How far dithering moves a pixel: about the gap between neighbouring palette colours, so smooth gradients blend
/// without making the picture noisy when the palette is already close.
fn dither_spread(palette: &[[u8; 3]]) -> i32 {
    let n = palette.len().max(1) as f64;
    // 255 colours spread over the colour cube leave gaps of about 255 / cube root of n in each channel.
    ((255.0 / n.cbrt()) * 0.75).clamp(4.0, 48.0) as i32
}

fn closest(palette: &[[u8; 3]], r: u8, g: u8, b: u8) -> usize {
    let mut best = 0;
    let mut best_d = i32::MAX;
    for (i, p) in palette.iter().enumerate() {
        let dr = p[0] as i32 - r as i32;
        let dg = p[1] as i32 - g as i32;
        let db = p[2] as i32 - b as i32;
        // Green counts most and blue least, as the eye sees them.
        let d = 3 * dr * dr + 4 * dg * dg + 2 * db * db;
        if d < best_d {
            best_d = d;
            best = i;
        }
    }
    best
}

/// GIF's variable-length LZW, with codes packed least significant bit first.
fn lzw_encode(indexes: &[u8], min_size: u8) -> Vec<u8> {
    let clear = 1u32 << min_size;
    let end = clear + 1;
    let mut out = Vec::with_capacity(indexes.len() / 2);
    let (mut acc, mut bits) = (0u64, 0u32);
    let mut size = min_size as u32 + 1;
    let mut emit = |code: u32, size: u32, out: &mut Vec<u8>| {
        acc |= (code as u64) << bits;
        bits += size;
        while bits >= 8 {
            out.push(acc as u8);
            acc >>= 8;
            bits -= 8;
        }
    };
    // Codes for strings: (prefix code, next index) -> code.
    let mut table: std::collections::HashMap<(u32, u8), u32> = std::collections::HashMap::with_capacity(4096);
    let mut next = end + 1;
    emit(clear, size, &mut out);
    let mut iter = indexes.iter();
    let Some(&first) = iter.next() else {
        emit(end, size, &mut out);
        if bits > 0 {
            out.push(acc as u8);
        }
        return out;
    };
    let mut prefix = first as u32;
    for &k in iter {
        if let Some(&code) = table.get(&(prefix, k)) {
            prefix = code;
            continue;
        }
        emit(prefix, size, &mut out);
        if next < 4096 {
            table.insert((prefix, k), next);
            if next == (1 << size) && size < 12 {
                size += 1;
            }
            next += 1;
        } else {
            emit(clear, size, &mut out);
            table.clear();
            size = min_size as u32 + 1;
            next = end + 1;
        }
        prefix = k as u32;
    }
    emit(prefix, size, &mut out);
    emit(end, size, &mut out);
    if bits > 0 {
        out.push(acc as u8);
    }
    out
}

// ---------------------------------------------------------------- Decoding

/// One frame of a GIF, as the file describes it.
#[derive(Debug, Clone)]
pub struct FrameInfo {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    /// Hundredths of a second.
    pub delay: u16,
    pub disposal: u8,
    pub transparent: Option<u8>,
    pub interlaced: bool,
    /// The frame's colour table: its own or the file's.
    palette: Vec<[u8; 3]>,
    min_size: u8,
    /// Where its LZW sub-blocks start in the file.
    data: usize,
}

/// A GIF read for its frames, composited one after another into whole pictures.
pub struct Decoder {
    bytes: Vec<u8>,
    pub width: usize,
    pub height: usize,
    pub loops: u16,
    pub frames: Vec<FrameInfo>,
    canvas: Vec<u8>,
    saved: Vec<u8>,
    next: usize,
}

impl Decoder {
    pub fn new(bytes: Vec<u8>) -> Result<Self, String> {
        if bytes.len() < 13 || &bytes[0..3] != b"GIF" {
            return Err("This is not a GIF file.".into());
        }
        let width = u16::from_le_bytes([bytes[6], bytes[7]]) as usize;
        let height = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
        let flags = bytes[10];
        let mut at = 13;
        let global = if flags & 0x80 != 0 {
            let n = 2usize << (flags & 7);
            let table = read_palette(&bytes, at, n)?;
            at += n * 3;
            table
        } else {
            Vec::new()
        };
        let mut frames = Vec::new();
        let mut loops = 1;
        let (mut delay, mut disposal, mut transparent) = (0u16, 0u8, None);
        let damaged = || "The GIF file is damaged and could not be read.".to_string();
        while at < bytes.len() {
            match bytes[at] {
                0x21 => {
                    let label = *bytes.get(at + 1).ok_or_else(damaged)?;
                    let mut p = at + 2;
                    let first = p;
                    if label == 0xf9 && bytes.get(p) == Some(&4) && p + 5 <= bytes.len() {
                        let packed = bytes[p + 1];
                        disposal = (packed >> 2) & 7;
                        delay = u16::from_le_bytes([bytes[p + 2], bytes[p + 3]]);
                        transparent = if packed & 1 != 0 { Some(bytes[p + 4]) } else { None };
                    }
                    if label == 0xff && bytes.get(p) == Some(&11) && bytes.get(p + 1..p + 12) == Some(b"NETSCAPE2.0") {
                        let sub = p + 12;
                        if bytes.get(sub) == Some(&3) && sub + 4 <= bytes.len() {
                            loops = u16::from_le_bytes([bytes[sub + 2], bytes[sub + 3]]);
                        }
                    }
                    let _ = first;
                    p = skip_blocks(&bytes, p).ok_or_else(damaged)?;
                    at = p;
                }
                0x2c => {
                    if at + 10 > bytes.len() {
                        return Err(damaged());
                    }
                    let r = |i: usize| u16::from_le_bytes([bytes[at + i], bytes[at + i + 1]]) as usize;
                    let (x, y, w, h) = (r(1), r(3), r(5), r(7));
                    let packed = bytes[at + 9];
                    at += 10;
                    let palette = if packed & 0x80 != 0 {
                        let n = 2usize << (packed & 7);
                        let table = read_palette(&bytes, at, n)?;
                        at += n * 3;
                        table
                    } else {
                        global.clone()
                    };
                    let min_size = *bytes.get(at).ok_or_else(damaged)?;
                    if !(2..=11).contains(&min_size) {
                        return Err(damaged());
                    }
                    let data = at + 1;
                    at = skip_blocks(&bytes, data).ok_or_else(damaged)?;
                    frames.push(FrameInfo { x, y, width: w, height: h, delay, disposal, transparent, interlaced: packed & 0x40 != 0, palette, min_size, data });
                    (delay, disposal, transparent) = (0, 0, None);
                }
                0x3b => break,
                0x00 => at += 1,
                _ => return Err(damaged()),
            }
        }
        if frames.is_empty() || width == 0 || height == 0 {
            return Err("This GIF has no pictures.".into());
        }
        let size = width * height * 4;
        Ok(Self { bytes, width, height, loops, frames, canvas: vec![0; size], saved: vec![0; size], next: 0 })
    }

    /// The next frame as a whole RGBA picture: transparent where nothing has been drawn yet.
    pub fn next_frame(&mut self) -> Result<Vec<u8>, String> {
        let i = self.next;
        let f = self.frames.get(i).ok_or("There are no more frames.")?.clone();
        if i > 0 {
            // What the frame before asked to happen once it had been shown.
            let before = self.frames[i - 1].clone();
            match before.disposal {
                2 => self.clear(&before),
                3 => self.canvas.copy_from_slice(&self.saved),
                _ => {}
            }
        }
        if f.disposal == 3 {
            self.saved.copy_from_slice(&self.canvas);
        }
        let data = collect_blocks(&self.bytes, f.data);
        let indexes = lzw_decode(&data, f.min_size, f.width * f.height);
        let rows: Vec<usize> = if f.interlaced { interlaced_rows(f.height) } else { (0..f.height).collect() };
        for (n, &row) in rows.iter().enumerate() {
            let y = f.y + row;
            if y >= self.height {
                continue;
            }
            for col in 0..f.width {
                let x = f.x + col;
                let Some(&index) = indexes.get(n * f.width + col) else { break };
                if x >= self.width || Some(index) == f.transparent {
                    continue;
                }
                let c = f.palette.get(index as usize).copied().unwrap_or([0, 0, 0]);
                let p = (y * self.width + x) * 4;
                self.canvas[p..p + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
            }
        }
        self.next += 1;
        Ok(self.canvas.clone())
    }

    fn clear(&mut self, f: &FrameInfo) {
        for y in f.y..(f.y + f.height).min(self.height) {
            for x in f.x..(f.x + f.width).min(self.width) {
                let p = (y * self.width + x) * 4;
                self.canvas[p..p + 4].fill(0);
            }
        }
    }
}

fn read_palette(bytes: &[u8], at: usize, n: usize) -> Result<Vec<[u8; 3]>, String> {
    let table = bytes.get(at..at + n * 3).ok_or("The GIF file is damaged and could not be read.")?;
    Ok(table.chunks(3).map(|c| [c[0], c[1], c[2]]).collect())
}

/// Where the sub-blocks starting at `at` end.
fn skip_blocks(bytes: &[u8], mut at: usize) -> Option<usize> {
    loop {
        let n = *bytes.get(at)? as usize;
        at += 1 + n;
        if n == 0 {
            return Some(at);
        }
    }
}

fn collect_blocks(bytes: &[u8], mut at: usize) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(&n) = bytes.get(at) {
        if n == 0 {
            break;
        }
        let end = (at + 1 + n as usize).min(bytes.len());
        out.extend_from_slice(&bytes[at + 1..end]);
        at = end;
    }
    out
}

/// The order an interlaced GIF stores its rows in: every 8th from 0, every 8th from 4, every 4th from 2, then every
/// 2nd from 1.
fn interlaced_rows(height: usize) -> Vec<usize> {
    let mut rows = Vec::with_capacity(height);
    for (start, step) in [(0, 8), (4, 8), (2, 4), (1, 2)] {
        rows.extend((start..height).step_by(step));
    }
    rows
}

fn lzw_decode(data: &[u8], min_size: u8, expected: usize) -> Vec<u8> {
    let clear = 1usize << min_size;
    let end = clear + 1;
    let mut out = Vec::with_capacity(expected);
    // Each code's string as (prefix code, last byte, first byte, length).
    let mut prefix = vec![0u16; 4096];
    let mut suffix = vec![0u8; 4096];
    let mut first = vec![0u8; 4096];
    let mut length = vec![0u16; 4096];
    for i in 0..clear {
        suffix[i] = i as u8;
        first[i] = i as u8;
        length[i] = 1;
    }
    let mut size = min_size as u32 + 1;
    let mut next = end + 1;
    let mut old: Option<usize> = None;
    let (mut acc, mut bits) = (0u32, 0u32);
    let mut stack = Vec::with_capacity(4096);
    let mut pos = 0;
    while out.len() < expected {
        while bits < size {
            let Some(&b) = data.get(pos) else { return out };
            acc |= (b as u32) << bits;
            bits += 8;
            pos += 1;
        }
        let code = (acc & ((1 << size) - 1)) as usize;
        acc >>= size;
        bits -= size;
        if code == clear {
            size = min_size as u32 + 1;
            next = end + 1;
            old = None;
            continue;
        }
        if code == end {
            break;
        }
        let Some(prev) = old else {
            if code < clear {
                out.push(code as u8);
                old = Some(code);
            }
            continue;
        };
        let (string, first_byte) = if code < next {
            (code, first[code])
        } else if code == next {
            (prev, first[prev])
        } else {
            break;
        };
        // Write the string for `string`, then (for a code not yet in the table) its first byte again.
        stack.clear();
        let mut c = string;
        loop {
            stack.push(suffix[c]);
            if length[c] <= 1 {
                break;
            }
            c = prefix[c] as usize;
        }
        out.extend(stack.iter().rev());
        if code == next {
            out.push(first_byte);
        }
        if next < 4096 {
            prefix[next] = prev as u16;
            suffix[next] = if code == next { first[prev] } else { first[code] };
            first[next] = first[prev];
            length[next] = length[prev] + 1;
            next += 1;
            if next == (1 << size) && size < 12 {
                size += 1;
            }
        }
        old = Some(code);
    }
    out.truncate(expected);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A test frame: a gradient background with a white square at `square`.
    fn frame(w: usize, h: usize, square: usize) -> Vec<u8> {
        let mut out = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let p = (y * w + x) * 4;
                let inside = x >= square && x < square + 8 && (4..12).contains(&y);
                let c = if inside { [255, 255, 255] } else { [(x * 255 / w) as u8, (y * 255 / h) as u8, 96] };
                out[p..p + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
            }
        }
        out
    }

    fn encode(frames: &[Vec<u8>], w: u16, h: u16) -> Vec<u8> {
        let mut e = Encoder::new(w, h, 0);
        let mut out = Vec::new();
        for f in frames {
            out.extend(e.add(f, 10).unwrap());
        }
        out.extend(e.finish());
        out
    }

    #[test]
    fn frames_come_back_close_to_what_went_in() {
        let (w, h) = (40, 16);
        let frames: Vec<_> = (0..4).map(|i| frame(w, h, 4 + i * 6)).collect();
        let gif = encode(&frames, w as u16, h as u16);
        let mut d = Decoder::new(gif).unwrap();
        assert_eq!((d.width, d.height, d.frames.len(), d.loops), (w, h, 4, 0));
        assert!(d.frames.iter().all(|f| f.delay == 10));
        for (i, original) in frames.iter().enumerate() {
            let got = d.next_frame().unwrap();
            let diff: f64 = original.iter().zip(&got).enumerate().filter(|(k, _)| k % 4 != 3).map(|(_, (a, b))| (*a as f64 - *b as f64).abs()).sum::<f64>() / (w * h * 3) as f64;
            assert!(diff < 12.0, "frame {i} differs by {diff} on average");
            // The square is white where it should be, in every frame.
            let p = (8 * w + 4 + i * 6 + 3) * 4;
            assert!(got[p] > 230 && got[p + 1] > 230 && got[p + 2] > 230, "frame {i}: {:?}", &got[p..p + 4]);
        }
    }

    #[test]
    fn later_frames_store_only_what_changed() {
        let (w, h) = (40, 16);
        let frames: Vec<_> = (0..3).map(|i| frame(w, h, 4 + i * 6)).collect();
        let d = Decoder::new(encode(&frames, w as u16, h as u16)).unwrap();
        assert_eq!((d.frames[0].width, d.frames[0].height), (w, h));
        // Only the box the square left and entered: 14 pixels across, 8 down.
        assert!(d.frames[1].width <= 16 && d.frames[1].height <= 10, "{:?}", (d.frames[1].width, d.frames[1].height));
        assert_eq!(d.frames[1].transparent, Some(KEEP));
    }

    #[test]
    fn lzw_round_trips_long_runs_and_table_resets() {
        let indexes: Vec<u8> = (0..20000).map(|i| ((i * 7919) % 251) as u8 ^ if i % 97 < 40 { 0 } else { (i / 13) as u8 }).collect();
        let data = lzw_encode(&indexes, 8);
        assert_eq!(lzw_decode(&data, 8, indexes.len()), indexes);
    }

    #[test]
    fn interlaced_rows_cover_every_row_once() {
        let mut rows = interlaced_rows(13);
        rows.sort();
        assert_eq!(rows, (0..13).collect::<Vec<_>>());
    }

    #[test]
    fn refuses_what_is_not_a_gif() {
        assert!(Decoder::new(b"not a gif at all".to_vec()).is_err());
    }
}
