//! Image to SVG: trace a raster image, such as a PNG logo, into SVG paths.
//!
//! Tracing is done by visioncortex (MIT OR Apache-2.0), following the approach of its VTracer converter. Before
//! tracing, the image is prepared for logos and other flat artwork:
//! * Small images are scaled up so curves come out smooth, and large ones down so tracing stays fast. The SVG keeps
//!   the original width and height, and draws in the working size through its viewBox.
//! * Colors are reduced to a few flat colors, chosen from the image. Anti-aliased edges otherwise become hundreds of
//!   thin slivers of in-between colors.
//! * Optionally, the solid color around the edges is treated as background and left out.

use crate::image::load_upright;
use crate::prelude::*;
use ::image::{imageops::FilterType, RgbaImage};
use serde_json::{json, Value as Json};
use visioncortex::color_clusters::{KeyingAction, Runner, RunnerConfig, HIERARCHICAL_MAX};
use visioncortex::{Color, ColorImage, CompoundPath, CompoundPathElement, PathSimplifyMode, PointF64, PointI32};

/// Small images are scaled up to at least this long side, and large ones down to at most MAX_SIDE.
const MIN_SIDE: u32 = 768;
const MAX_SIDE: u32 = 1200;
const MAX_COLORS: usize = 16;

#[derive(Debug, Clone)]
pub struct Options {
    /// "color", or "bw" for black shapes only.
    pub mode: String,
    /// How many colors to keep, or 0 to choose from the image.
    pub colors: usize,
    pub remove_background: bool,
    /// Smooth curves, or straight lines when false.
    pub smooth: bool,
    /// Shapes smaller than this many pixels across (in the working size) are dropped.
    pub speckle: usize,
    /// Angles sharper than this, in degrees, stay corners instead of becoming curves.
    pub corner_threshold: f64,
    /// For "bw": pixels darker than this (0 to 255) become black.
    pub threshold: u8,
}

impl Default for Options {
    fn default() -> Self {
        Self { mode: "color".into(), colors: 0, remove_background: true, smooth: true, speckle: 4, corner_threshold: 60.0, threshold: 128 }
    }
}

impl Options {
    pub fn from_json(text: &str) -> Self {
        let mut options = Self::default();
        let Ok(value) = serde_json::from_str::<Json>(text) else { return options };
        if let Some(v) = value.get("mode").and_then(Json::as_str) {
            options.mode = v.to_string();
        }
        if let Some(v) = value.get("colors").and_then(Json::as_u64) {
            options.colors = (v as usize).min(MAX_COLORS);
        }
        if let Some(v) = value.get("removeBackground").and_then(Json::as_bool) {
            options.remove_background = v;
        }
        if let Some(v) = value.get("smooth").and_then(Json::as_bool) {
            options.smooth = v;
        }
        if let Some(v) = value.get("speckle").and_then(Json::as_u64) {
            options.speckle = (v as usize).min(64);
        }
        if let Some(v) = value.get("cornerThreshold").and_then(Json::as_f64) {
            options.corner_threshold = v.clamp(0.0, 180.0);
        }
        if let Some(v) = value.get("threshold").and_then(Json::as_u64) {
            options.threshold = v.min(255) as u8;
        }
        options
    }
}

/// The result of tracing an image.
#[derive(Debug)]
pub struct Traced {
    pub svg: String,
    pub colors: Vec<String>,
    pub paths: usize,
    pub background: Option<String>,
}

type Rgb = [u8; 3];

fn distance(a: Rgb, b: Rgb) -> u32 {
    let d = |i: usize| (a[i] as i32 - b[i] as i32).pow(2) as u32;
    d(0) + d(1) + d(2)
}

fn nearest(palette: &[Rgb], color: Rgb) -> usize {
    let mut best = 0;
    let mut best_distance = u32::MAX;
    for (index, &candidate) in palette.iter().enumerate() {
        let d = distance(candidate, color);
        if d < best_distance {
            best = index;
            best_distance = d;
        }
    }
    best
}

fn hex(color: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", color[0], color[1], color[2])
}

/// Scale the image to the working size, and make every pixel fully opaque or fully clear.
fn prepare(mut image: RgbaImage) -> RgbaImage {
    let (width, height) = image.dimensions();
    // Clear pixels are often stored as black. Premultiplying alpha keeps their color from bleeding into the edges
    // when the image is resized, which would add a dark fringe color.
    for pixel in image.pixels_mut() {
        let a = pixel.0[3] as u32;
        for c in 0..3 {
            pixel.0[c] = ((pixel.0[c] as u32 * a + 127) / 255) as u8;
        }
    }
    let long = width.max(height).max(1);
    let scale = if long < MIN_SIDE { MIN_SIDE as f64 / long as f64 } else if long > MAX_SIDE { MAX_SIDE as f64 / long as f64 } else { 1.0 };
    let mut image = if (scale - 1.0).abs() > f64::EPSILON {
        let w = ((width as f64 * scale).round() as u32).max(1);
        let h = ((height as f64 * scale).round() as u32).max(1);
        // CatmullRom keeps edges crisp when scaling up, without Lanczos ringing.
        ::image::imageops::resize(&image, w, h, FilterType::CatmullRom)
    } else {
        image
    };
    for pixel in image.pixels_mut() {
        let a = pixel.0[3] as u32;
        if a < 128 {
            pixel.0 = [0, 0, 0, 0];
        } else {
            for c in 0..3 {
                pixel.0[c] = ((pixel.0[c] as u32 * 255 + a / 2) / a).min(255) as u8;
            }
            pixel.0[3] = 255;
        }
    }
    image
}

/// The color around the edges, when one color covers most of them and they are not already clear.
fn edge_background(image: &RgbaImage) -> Option<Rgb> {
    let (width, height) = image.dimensions();
    let mut edge = Vec::new();
    for x in 0..width {
        edge.push(image.get_pixel(x, 0).0);
        edge.push(image.get_pixel(x, height - 1).0);
    }
    for y in 0..height {
        edge.push(image.get_pixel(0, y).0);
        edge.push(image.get_pixel(width - 1, y).0);
    }
    let opaque: Vec<Rgb> = edge.iter().filter(|p| p[3] == 255).map(|p| [p[0], p[1], p[2]]).collect();
    // Mostly clear edges already have their background removed.
    if opaque.len() * 2 < edge.len() {
        return None;
    }
    let first = opaque.first().copied()?;
    // Average the edge pixels close to the most common one.
    let mut counts: std::collections::HashMap<[u8; 3], (usize, [u64; 3])> = Default::default();
    for color in &opaque {
        let key = [color[0] >> 3, color[1] >> 3, color[2] >> 3];
        let entry = counts.entry(key).or_insert((0, [0; 3]));
        entry.0 += 1;
        for i in 0..3 {
            entry.1[i] += color[i] as u64;
        }
    }
    let (count, sums) = counts.values().max_by_key(|(count, _)| *count).copied().unwrap_or((1, [first[0] as u64, first[1] as u64, first[2] as u64]));
    // One color must cover most of the edge, or there is no plain background to remove.
    if count * 10 < opaque.len() * 6 {
        return None;
    }
    Some([(sums[0] / count as u64) as u8, (sums[1] / count as u64) as u8, (sums[2] / count as u64) as u8])
}

/// Choose the flat colors for the image: the most common colors that are clearly different from each other,
/// refined with a few rounds of k-means.
fn palette(image: &RgbaImage, wanted: usize, fixed: Option<Rgb>) -> Vec<Rgb> {
    let pixels: Vec<Rgb> = image.pixels().filter(|p| p.0[3] == 255).map(|p| [p.0[0], p.0[1], p.0[2]]).collect();
    if pixels.is_empty() {
        return fixed.into_iter().collect();
    }
    // Count colors in 4096 buckets (4 bits a channel), keeping each bucket's average color.
    let mut buckets = vec![(0u64, [0u64; 3]); 4096];
    for p in &pixels {
        let index = ((p[0] as usize >> 4) << 8) | ((p[1] as usize >> 4) << 4) | (p[2] as usize >> 4);
        buckets[index].0 += 1;
        for i in 0..3 {
            buckets[index].1[i] += p[i] as u64;
        }
    }
    let mut candidates: Vec<(u64, Rgb)> = buckets
        .iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, sums)| (*count, [(sums[0] / count) as u8, (sums[1] / count) as u8, (sums[2] / count) as u8]))
        .collect();
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    let total = pixels.len() as u64;
    let auto = wanted == 0;
    let limit = if auto { MAX_COLORS } else { wanted };
    // Colors closer than this are treated as one. Auto mode also skips colors on very few pixels, which are
    // mostly the blended edges between two colors.
    let min_gap = if auto { 32 * 32 } else { 20 * 20 };
    let min_share = if auto { total / 300 } else { 0 };
    let mut chosen: Vec<Rgb> = fixed.into_iter().collect();
    let fixed_count = chosen.len();
    for (count, color) in candidates {
        if chosen.len() - fixed_count >= limit {
            break;
        }
        if count < min_share.max(1) {
            break;
        }
        if chosen.iter().all(|&c| distance(c, color) >= min_gap) {
            chosen.push(color);
        }
    }
    if chosen.is_empty() {
        chosen.push(pixels[0]);
    }
    // Refine with k-means on a sample, keeping the fixed background color in place.
    let step = (pixels.len() / 200_000).max(1);
    for _ in 0..6 {
        let mut sums = vec![[0u64; 4]; chosen.len()];
        for p in pixels.iter().step_by(step) {
            let i = nearest(&chosen, *p);
            for c in 0..3 {
                sums[i][c] += p[c] as u64;
            }
            sums[i][3] += 1;
        }
        for (i, sum) in sums.iter().enumerate() {
            if i < fixed_count || sum[3] == 0 {
                continue;
            }
            chosen[i] = [(sum[0] / sum[3]) as u8, (sum[1] / sum[3]) as u8, (sum[2] / sum[3]) as u8];
        }
    }
    // Use the most common exact color in each group, rather than an average that blended edges pull off, so a
    // logo's exact colors, such as pure white or a brand red, come out exact.
    let mut counts: Vec<std::collections::HashMap<Rgb, u32>> = vec![Default::default(); chosen.len()];
    for p in pixels.iter().step_by(step) {
        *counts[nearest(&chosen, *p)].entry(*p).or_insert(0) += 1;
    }
    for (i, colors) in counts.iter().enumerate() {
        if i < fixed_count {
            continue;
        }
        if let Some((&color, _)) = colors.iter().max_by_key(|(color, count)| (**count, color[0], color[1], color[2])) {
            chosen[i] = color;
        }
    }
    chosen
}

/// Write a traced shape with absolute coordinates, so it needs no transform.
fn path_data(path: &CompoundPath, precision: Option<u32>) -> String {
    path.paths
        .iter()
        .map(|element| match element {
            CompoundPathElement::PathI32(p) => p.to_svg_string(true, &PointI32::default(), precision),
            CompoundPathElement::PathF64(p) => p.to_svg_string(true, &PointF64::default(), precision),
            CompoundPathElement::Spline(p) => p.to_svg_string(true, &PointF64::default(), precision),
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn to_color_image(image: &RgbaImage) -> ColorImage {
    let (width, height) = image.dimensions();
    ColorImage { pixels: image.as_raw().clone(), width: width as usize, height: height as usize }
}

/// Trace image file bytes into an SVG.
pub fn trace(bytes: &[u8], options: &Options) -> Result<Traced, String> {
    let original = load_upright(bytes).map_err(|e| format!("The image could not be read: {e}"))?;
    let (out_width, out_height) = (original.width(), original.height());
    if out_width == 0 || out_height == 0 {
        return Err("The image is empty.".into());
    }
    let mut image = prepare(original.to_rgba8());
    let (width, height) = image.dimensions();
    let mode = if options.smooth { PathSimplifyMode::Spline } else { PathSimplifyMode::Polygon };
    let corner = options.corner_threshold.to_radians();
    let splice = 45f64.to_radians();
    let speckle_area = options.speckle * options.speckle;
    let precision = Some(1);

    let mut shapes: Vec<(String, Rgb)> = Vec::new();
    let mut background = None;
    let mut colors: Vec<Rgb> = Vec::new();

    if options.mode == "bw" {
        // Black shapes wherever the image, laid over white, is darker than the threshold.
        let threshold = options.threshold as u32;
        let binary = to_color_image(&image).to_binary_image(|c| c.a == 255 && (c.r as u32 * 299 + c.g as u32 * 587 + c.b as u32 * 114) / 1000 < threshold);
        let clusters = binary.to_clusters(false);
        for i in 0..clusters.len() {
            let cluster = clusters.get_cluster(i);
            if cluster.size() >= speckle_area {
                let path = cluster.to_compound_path(mode, corner, 4.0, 10, splice);
                shapes.push((path_data(&path, precision), [0, 0, 0]));
            }
        }
        colors.push([0, 0, 0]);
    } else {
        let bg = if options.remove_background { edge_background(&image) } else { None };
        let chosen = palette(&image, options.colors, bg);
        // Snap every pixel to its flat color, and clear the background.
        for pixel in image.pixels_mut() {
            if pixel.0[3] == 0 {
                continue;
            }
            let index = nearest(&chosen, [pixel.0[0], pixel.0[1], pixel.0[2]]);
            if bg.is_some() && index == 0 {
                pixel.0 = [0, 0, 0, 0];
            } else {
                let c = chosen[index];
                pixel.0 = [c[0], c[1], c[2], 255];
            }
        }
        background = bg.map(hex);
        colors = chosen.iter().skip(if bg.is_some() { 1 } else { 0 }).copied().collect();

        // Clear pixels are replaced with a color the image does not use, which the tracer leaves out.
        let has_clear = image.pixels().any(|p| p.0[3] == 0);
        let key = if has_clear {
            let used: Vec<Rgb> = chosen.clone();
            let mut found = None;
            'search: for r in (1..=255u8).step_by(37) {
                for g in (3..=255u8).step_by(41) {
                    for b in (7..=255u8).step_by(43) {
                        let candidate = [r, g, b];
                        if used.iter().all(|&c| distance(c, candidate) > 0) {
                            found = Some(candidate);
                            break 'search;
                        }
                    }
                }
            }
            let key = found.ok_or("No free color was found for the transparent areas.")?;
            for pixel in image.pixels_mut() {
                if pixel.0[3] == 0 {
                    pixel.0 = [key[0], key[1], key[2], 255];
                }
            }
            Color::new(key[0], key[1], key[2])
        } else {
            // All zeroes tells the tracer that nothing is keyed out.
            Color::default()
        };

        let runner = Runner::new(
            RunnerConfig {
                diagonal: false,
                hierarchical: HIERARCHICAL_MAX,
                batch_size: 25600,
                good_min_area: speckle_area,
                good_max_area: (width * height) as usize,
                // The colors are already flat, so only identical colors belong together.
                is_same_color_a: 0,
                is_same_color_b: 1,
                deepen_diff: 16,
                hollow_neighbours: 1,
                key_color: key,
                keying_action: KeyingAction::Discard,
            },
            to_color_image(&image),
        );
        let clusters = runner.run();
        let view = clusters.view();
        for &cluster_index in view.clusters_output.iter().rev() {
            let cluster = view.get_cluster(cluster_index);
            let path = cluster.to_compound_path(&view, false, mode, corner, 4.0, 10, splice);
            let color = cluster.residue_color();
            shapes.push((path_data(&path, precision), [color.r, color.g, color.b]));
        }
    }

    let mut svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {width} {height}\" width=\"{out_width}\" height=\"{out_height}\">\n"
    );
    let mut paths = 0;
    for (data, color) in &shapes {
        if data.is_empty() {
            continue;
        }
        svg.push_str(&format!("<path fill=\"{}\" d=\"{}\"/>\n", hex(*color), data));
        paths += 1;
    }
    svg.push_str("</svg>\n");
    Ok(Traced { svg, colors: colors.into_iter().map(hex).collect(), paths, background })
}

/// Trace an image into an SVG in the worker. Returns JSON: { svg, colors, paths, background }.
/// ```javascript,ignore
/// const result = JSON.parse(await webui.worker.image_to_svg(bytes, JSON.stringify({ colors: 0 })));
/// ```
#[wasm_bindgen]
pub fn image_to_svg(bytes: &[u8], options: &str) -> Result<String, String> {
    let traced = trace(bytes, &Options::from_json(options))?;
    Ok(json!({ "svg": traced.svg, "colors": traced.colors, "paths": traced.paths, "background": traced.background }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::image::{ImageFormat, Rgba};
    use std::io::Cursor;

    /// A white 64x48 PNG with a red square and a blue circle, with soft (anti-aliased) edges.
    fn logo(background: Rgba<u8>) -> Vec<u8> {
        let mut img = RgbaImage::from_pixel(64, 48, background);
        for y in 0..48 {
            for x in 0..64 {
                let (fx, fy) = (x as f64 + 0.5, y as f64 + 0.5);
                if (8.0..28.0).contains(&fx) && (12.0..36.0).contains(&fy) {
                    img.put_pixel(x, y, Rgba([220, 30, 30, 255]));
                }
                let d = ((fx - 46.0).powi(2) + (fy - 24.0).powi(2)).sqrt();
                let cover = (11.0 - d).clamp(0.0, 1.0);
                if cover > 0.0 {
                    let base = img.get_pixel(x, y).0;
                    if base[3] == 0 {
                        // On a clear background, a soft edge keeps its color and fades out.
                        img.put_pixel(x, y, Rgba([20, 60, 200, (cover * 255.0) as u8]));
                    } else {
                        let mix = |b: u8, c: u8| (b as f64 * (1.0 - cover) + c as f64 * cover).round() as u8;
                        img.put_pixel(x, y, Rgba([mix(base[0], 20), mix(base[1], 60), mix(base[2], 200), 255]));
                    }
                }
            }
        }
        let mut out = Cursor::new(Vec::new());
        img.write_to(&mut out, ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn traces_a_logo_into_its_flat_colors_without_the_background() {
        let traced = trace(&logo(Rgba([255, 255, 255, 255])), &Options::default()).unwrap();
        assert_eq!(traced.background.as_deref(), Some("#ffffff"));
        // The exact colors of the logo, not averages pulled off by the soft edges.
        assert_eq!(traced.colors, vec!["#dc1e1e", "#143cc8"]);
        assert!(traced.svg.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 768 576\" width=\"64\" height=\"48\">"), "{}", traced.svg);
        assert!(!traced.svg.contains("#ffffff"), "{}", traced.svg);
        assert!(!traced.svg.contains("transform"));
        assert_eq!(traced.paths, 2, "{}", traced.svg);
    }

    #[test]
    fn keeps_the_background_when_asked() {
        let options = Options { remove_background: false, ..Options::default() };
        let traced = trace(&logo(Rgba([255, 255, 255, 255])), &options).unwrap();
        assert_eq!(traced.background, None);
        assert!(traced.svg.contains("fill=\"#ffffff\""), "{}", traced.svg);
    }

    #[test]
    fn transparent_logos_stay_transparent() {
        let traced = trace(&logo(Rgba([0, 0, 0, 0])), &Options::default()).unwrap();
        assert_eq!(traced.background, None);
        assert_eq!(traced.paths, 2, "{}", traced.svg);
    }

    #[test]
    fn a_color_count_limits_the_colors() {
        let options = Options { colors: 1, remove_background: true, ..Options::default() };
        let traced = trace(&logo(Rgba([255, 255, 255, 255])), &options).unwrap();
        assert_eq!(traced.colors.len(), 1);
    }

    #[test]
    fn black_and_white_draws_black_shapes() {
        let options = Options { mode: "bw".into(), threshold: 200, ..Options::default() };
        let traced = trace(&logo(Rgba([255, 255, 255, 255])), &options).unwrap();
        assert_eq!(traced.colors, vec!["#000000"]);
        assert!(traced.svg.contains("fill=\"#000000\""));
        assert!(!traced.svg.contains("#ffffff"));
    }

    #[test]
    fn options_are_read_from_json() {
        let options = Options::from_json(r#"{"mode":"bw","colors":40,"removeBackground":false,"smooth":false,"speckle":9,"cornerThreshold":200,"threshold":90}"#);
        assert_eq!(options.mode, "bw");
        assert_eq!(options.colors, MAX_COLORS);
        assert!(!options.remove_background && !options.smooth);
        assert_eq!((options.speckle, options.corner_threshold, options.threshold), (9, 180.0, 90));
        assert_eq!(Options::from_json("not json").colors, 0);
    }

    #[test]
    fn explains_files_that_are_not_images() {
        assert!(trace(b"not an image", &Options::default()).unwrap_err().starts_with("The image could not be read"));
    }
}
