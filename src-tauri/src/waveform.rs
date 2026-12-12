use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

/// Read an ffmpeg-generated 44.1 kHz stereo float32 WAV in bounded memory.
pub fn analyze(path: &Path) -> Result<(f64, Vec<f32>), String> {
    let mut input = BufReader::new(File::open(path).map_err(|e| e.to_string())?);
    analyze_wave(&mut input).map_err(|e| format!("파형을 읽지 못했어요: {e}"))
}

fn analyze_wave(input: &mut (impl Read + Seek)) -> io::Result<(f64, Vec<f32>)> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "지원하지 않는 PCM 데이터");
    let mut header = [0; 12];
    input.read_exact(&mut header)?;
    if &header[..4] != b"RIFF" || &header[8..] != b"WAVE" {
        return Err(invalid());
    }
    let mut format_ok = false;
    let bytes = loop {
        let mut chunk = [0; 8];
        input.read_exact(&mut chunk)?;
        let len = u32::from_le_bytes(chunk[4..].try_into().unwrap()) as u64;
        let next = input.stream_position()? + len + (len % 2);
        match &chunk[..4] {
            b"fmt " if len >= 16 => {
                let mut fmt = [0; 16];
                input.read_exact(&mut fmt)?;
                let mut sample_format = u16::from_le_bytes([fmt[0], fmt[1]]);
                if sample_format == 0xfffe && len >= 40 {
                    let mut extended = [0u8; 24];
                    input.read_exact(&mut extended)?;
                    sample_format = u16::from_le_bytes([extended[8], extended[9]]);
                }
                format_ok = sample_format == 3
                    && u16::from_le_bytes([fmt[2], fmt[3]]) == 2
                    && u32::from_le_bytes(fmt[4..8].try_into().unwrap()) == 44100
                    && u16::from_le_bytes([fmt[14], fmt[15]]) == 32;
            }
            b"data" if format_ok && len >= 8 && len.is_multiple_of(8) => break len,
            b"data" => return Err(invalid()),
            _ => {}
        }
        input.seek(SeekFrom::Start(next))?;
    };
    let frames = bytes / 8;
    let bins = frames.min(640);
    let mut envelope = vec![Amplitude::default(); bins as usize];
    let mut frame = 0u64;
    let mut buffer = [0u8; 65536];
    while frame < frames {
        let n = ((frames - frame).min((buffer.len() / 8) as u64) * 8) as usize;
        input.read_exact(&mut buffer[..n])?;
        for pair in buffer[..n].as_chunks::<8>().0 {
            let left = f32::from_le_bytes(pair[..4].try_into().unwrap()).abs();
            let right = f32::from_le_bytes(pair[4..8].try_into().unwrap()).abs();
            let bin = (frame * bins / frames) as usize;
            let bucket = &mut envelope[bin];
            bucket.peak = bucket.peak.max(left).max(right);
            bucket.energy += f64::from(left).powi(2) + f64::from(right).powi(2);
            bucket.samples += 2;
            frame += 1;
        }
    }
    let heights = envelope.into_iter().map(Amplitude::height).collect();
    Ok((frames as f64 / 44100., heights))
}

#[derive(Clone, Default)]
struct Amplitude {
    peak: f32,
    energy: f64,
    samples: usize,
}

impl Amplitude {
    fn height(self) -> f32 {
        // Show changes in sustained level even when the peaks all reach full scale.
        let rms = (self.energy / self.samples as f64).sqrt() as f32;
        (0.9 * rms + 0.1 * self.peak).min(1.)
    }
}

#[cfg(test)]
mod tests {
    use super::Amplitude;

    #[test]
    fn sustained_audio_is_taller_than_a_single_hit_with_the_same_peak() {
        let height = |peak, energy| {
            Amplitude {
                peak,
                energy,
                samples: 100,
            }
            .height()
        };
        assert_eq!(height(0., 0.), 0.);
        let hit = height(1., 1.);
        let sustained = height(1., 100.);
        assert!(hit > 0. && hit < sustained);
        assert_eq!(sustained, 1.);
        assert_eq!(height(1.2, 144.), 1.);
    }
}
