#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod runtime;
mod waveform;
mod worker_group;

use rfd::AsyncFileDialog;
use runtime::{Runtime, SETUP_HINT};
use serde::Serialize;
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use tempfile::{Builder as TempBuilder, NamedTempFile, TempDir};
use worker_group::WorkerGroup;

type AppResult<T> = Result<T, String>;
const AUDIO_TYPES: &[&str] = &[
    "mp3", "wav", "m4a", "aac", "flac", "aif", "aiff", "ogg", "opus",
];

#[derive(Default)]
struct Media {
    current: Mutex<Option<Arc<Song>>>,
    sequence: AtomicU64,
}

struct Song {
    dir: TempDir,
    id: String,
    source: PathBuf,
    duration: f64,
    edits: Mutex<Edits>,
}

struct Render {
    dir: TempDir,
    label: &'static str,
    job_id: String,
}

const CANCELLED: &str = "작업을 취소했어요.";

struct Job {
    id: String,
    group: Option<WorkerGroup>,
    cancelled: bool,
}

#[derive(Default)]
struct Edits {
    active: Option<Job>,
    early_cancel: Option<String>,
    last_finished: Option<String>,
    result: Option<Arc<Render>>,
}

impl Edits {
    fn begin(&mut self, job_id: String) -> AppResult<()> {
        if self.active.is_some() {
            return Err("이전 작업을 마무리하는 중이에요. 잠시 후 다시 시도해 주세요.".into());
        }
        if self.early_cancel.take().as_ref() == Some(&job_id) {
            self.last_finished = Some(job_id);
            return Err(CANCELLED.into());
        }
        self.active = Some(Job {
            id: job_id,
            group: None,
            cancelled: false,
        });
        Ok(())
    }

    fn cancel(&mut self, requested: Option<&str>) -> bool {
        let Some(job) = &mut self.active else {
            // Tauri can dispatch a quick cancel before the async start command.
            // Retain only the next cancellation for this song, keyed to its unique job.
            if let Some(id) = requested {
                if self.last_finished.as_deref() != Some(id) {
                    self.early_cancel = Some(id.to_owned());
                    return true;
                }
            }
            return false;
        };
        if requested.is_some_and(|id| id != job.id) {
            return false;
        }
        if !job.cancelled {
            job.cancelled = true;
            if let Some(group) = &job.group {
                group.stop();
            }
        }
        true
    }

    fn finish(&mut self, outcome: AppResult<(Render, Output)>) -> AppResult<Output> {
        let job = self.active.take().expect("only a reserved job can finish");
        self.last_finished = Some(job.id);
        if job.cancelled {
            return Err(CANCELLED.into());
        }
        let (render, output) = outcome?;
        self.result = Some(Arc::new(render));
        Ok(output)
    }
}

impl Song {
    fn audio(&self) -> PathBuf {
        self.dir.path().join("original.wav")
    }
}
impl Render {
    fn audio(&self) -> PathBuf {
        self.dir.path().join("mix.wav")
    }
}

impl Media {
    fn song(&self, id: &str) -> AppResult<Arc<Song>> {
        self.current
            .lock()
            .unwrap()
            .as_ref()
            .filter(|song| song.id == id)
            .cloned()
            .ok_or_else(|| "곡이 바뀌었어요. 다시 시도해 주세요.".into())
    }

    fn replace(&self, next: Option<Arc<Song>>, order: Option<u64>) -> AppResult<()> {
        let mut current = self.current.lock().unwrap();
        if order.is_some_and(|n| self.sequence.load(Ordering::SeqCst) != n) {
            return Err("다른 음원을 여는 중이에요.".into());
        }
        if let Some(previous) = current.as_ref() {
            previous.edits.lock().unwrap().cancel(None);
        }
        *current = next;
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioInfo {
    id: String,
    name: String,
    duration: f64,
    peaks: Vec<f32>,
    audio_url: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Output {
    audio_url: PathBuf,
    start: Option<f64>,
    end: Option<f64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    id: &'a str,
    job_id: &'a str,
    fraction: f64,
    message: &'a str,
}

#[tauri::command]
async fn pick_audio() -> Option<PathBuf> {
    AsyncFileDialog::new()
        .set_title("음원 열기")
        .add_filter("음원", AUDIO_TYPES)
        .pick_file()
        .await
        .map(|file| file.path().to_owned())
}

fn ffmpeg(path: &Path) -> Command {
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.args(["-hide_banner", "-nostdin", "-v", "error", "-y"]);
    cmd
}

fn run_ffmpeg(cmd: &mut Command) -> AppResult<()> {
    let output = cmd.output().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("FFmpeg을 찾을 수 없어요. {SETUP_HINT}"),
        _ => format!("FFmpeg을 실행할 수 없어요: {e}"),
    })?;
    if output.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    Err(format!(
        "음원을 변환할 수 없어요. {}",
        detail.trim().chars().take(500).collect::<String>()
    ))
}

fn decode_audio(runtime: &Runtime, source: &Path, wav: &Path) -> AppResult<(f64, Vec<f32>)> {
    run_ffmpeg(
        ffmpeg(&runtime.ffmpeg)
            .args(["-protocol_whitelist", "file,pipe", "-i"])
            .arg(source)
            .args([
                "-map",
                "0:a:0",
                "-vn",
                "-map_metadata",
                "-1",
                "-ac",
                "2",
                "-ar",
                "44100",
                "-c:a",
                "pcm_f32le",
            ])
            .arg(wav),
    )?;
    waveform::analyze(wav)
}

fn load(app: AppHandle, path: PathBuf, order: u64) -> AppResult<AudioInfo> {
    let source = dunce::canonicalize(path).map_err(|e| format!("파일을 열 수 없어요: {e}"))?;
    if !source.is_file()
        || !source
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| AUDIO_TYPES.contains(&ext.to_ascii_lowercase().as_str()))
    {
        return Err("지원하는 음원 파일을 선택해 주세요.".into());
    }
    let media = app.state::<Media>();
    let folder = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("media");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    // The asset protocol exposes only the preview WAV files in these directories.
    let dir = TempBuilder::new()
        .prefix("song-")
        .tempdir_in(folder)
        .map_err(|e| e.to_string())?;
    let wav = dir.path().join("original.wav");
    let runtime = Runtime::resolve(&app)?;
    let (duration, peaks) = decode_audio(&runtime, &source, &wav)?;
    let id = dir
        .path()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let name = source.file_name().unwrap().to_string_lossy().into_owned();
    let song = Arc::new(Song {
        dir,
        source,
        duration,
        id: id.clone(),
        edits: Mutex::default(),
    });
    media.replace(Some(song), Some(order))?;
    Ok(AudioInfo {
        id,
        name,
        duration,
        peaks,
        audio_url: wav,
    })
}

#[tauri::command]
async fn load_audio(app: AppHandle, path: PathBuf) -> AppResult<AudioInfo> {
    let order = app.state::<Media>().sequence.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || load(app, path, order))
        .await
        .map_err(|e| e.to_string())?
}

fn target_label(target: &str) -> Option<&'static str> {
    match target {
        "electric" => Some("일렉기타"),
        "lead" => Some("리드 기타"),
        "rhythm" => Some("리듬 기타"),
        "vocals" => Some("보컬"),
        "bass" => Some("베이스"),
        "drums" => Some("드럼"),
        _ => None,
    }
}

fn validate_options(
    target: &str,
    mode: &str,
    start: Option<f64>,
    end: Option<f64>,
    duration: f64,
) -> AppResult<Option<(f64, f64)>> {
    if target_label(target).is_none() {
        return Err("악기를 다시 선택해 주세요.".into());
    }
    match mode {
        "full" => Ok(None),
        "solo" if target == "lead" => Ok(None),
        "range" => match (start, end) {
            (Some(a), Some(b))
                if a.is_finite() && b.is_finite() && a >= 0. && b > a && b <= duration + 0.001 =>
            {
                Ok(Some((a, b.min(duration))))
            }
            _ => Err("시작과 끝을 곡 길이 안에서 지정해 주세요.".into()),
        },
        _ => Err("이 악기에 사용할 구간을 다시 선택해 주세요.".into()),
    }
}

fn read_worker(
    mut child: Child,
    mut on_progress: impl FnMut(f64, &str),
) -> AppResult<(Option<f64>, Option<f64>)> {
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    // Always drain both pipes. The ML runtime may log extensively on first load.
    let errors = std::thread::spawn(move || {
        let mut tail = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let line = line.chars().take(1200).collect::<String>();
            if tail.len() + line.len() > 4000 {
                tail.clear();
            }
            tail.push_str(&line);
            tail.push('\n');
        }
        tail
    });
    let mut done = None;
    let mut reported_error = None;
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        match msg["type"].as_str() {
            Some("progress") => {
                on_progress(
                    msg["fraction"].as_f64().unwrap_or(0.).clamp(0., 1.),
                    msg["message"].as_str().unwrap_or(""),
                );
            }
            Some("done") => {
                done = Some((msg["start"].as_f64(), msg["end"].as_f64()));
            }
            Some("error") => {
                reported_error = msg["message"].as_str().map(str::to_owned);
            }
            _ => {}
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let diagnostics = errors.join().unwrap_or_default();
    if !status.success() {
        let text = reported_error.or_else(|| {
            diagnostics
                .lines()
                .rfind(|s| !s.trim().is_empty())
                .map(str::to_owned)
        });
        return Err(text.unwrap_or_else(|| "분리 작업이 중단됐어요.".into()));
    }
    done.ok_or_else(|| "분리 엔진이 결과를 반환하지 않았어요.".into())
}

fn spawn_worker(
    runtime: &Runtime,
    song: &Song,
    output: &Path,
    target: &str,
    mode: &str,
    range: Option<(f64, f64)>,
) -> AppResult<(Child, WorkerGroup)> {
    let mut cmd = runtime.engine()?;
    cmd.arg("separate")
        .arg("--input")
        .arg(song.audio())
        .arg("--output")
        .arg(output)
        .arg("--cache-dir")
        .arg(song.dir.path().join("stems"))
        .arg("--target")
        .arg(target)
        .arg("--mode")
        .arg(mode)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some((a, b)) = range {
        cmd.arg("--start")
            .arg(a.to_string())
            .arg("--end")
            .arg(b.to_string());
    }
    WorkerGroup::spawn(&mut cmd).map_err(|e| format!("분리 엔진을 실행할 수 없어요: {e}"))
}

fn render(
    runtime: &Runtime,
    song: &Song,
    job_id: String,
    target: &str,
    mode: &str,
    range: Option<(f64, f64)>,
    on_progress: impl FnMut(f64, &str),
) -> AppResult<(Render, Output)> {
    let rendered = Render {
        dir: TempBuilder::new()
            .prefix("mix-")
            .tempdir_in(song.dir.path())
            .map_err(|e| e.to_string())?,
        label: if mode == "solo" {
            "기타 솔로"
        } else {
            target_label(target).unwrap()
        },
        job_id,
    };
    let output = rendered.audio();
    let child = {
        // Cancellation must see either an unstarted job or its live process group.
        let mut edits = song.edits.lock().unwrap();
        let job = edits
            .active
            .as_mut()
            .filter(|job| !job.cancelled)
            .ok_or(CANCELLED)?;
        let (child, group) = spawn_worker(runtime, song, &output, target, mode, range)?;
        job.group = Some(group);
        child
    };
    let (start, end) = read_worker(child, on_progress)?;
    if !output.is_file() {
        return Err("결과 음원 파일을 찾지 못했어요.".into());
    }
    Ok((
        rendered,
        Output {
            audio_url: output,
            start,
            end,
        },
    ))
}

#[tauri::command]
async fn separate_audio(
    app: AppHandle,
    id: String,
    job_id: String,
    target: String,
    mode: String,
    start: Option<f64>,
    end: Option<f64>,
) -> AppResult<Output> {
    let media = app.state::<Media>();
    let (song, range) = {
        let current = media.current.lock().unwrap();
        let song = current
            .as_ref()
            .filter(|s| s.id == id)
            .ok_or("곡이 바뀌었어요.")?;
        let range = validate_options(&target, &mode, start, end, song.duration)?;
        song.edits.lock().unwrap().begin(job_id.clone())?;
        (song.clone(), range)
    };
    let working = song.clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        let report = |fraction: f64, message: &str| {
            let _ = app.emit(
                "job-progress",
                Progress {
                    id: &id,
                    job_id: &job_id,
                    fraction,
                    message,
                },
            );
        };
        report(0., "분리 작업을 준비하는 중");
        let runtime = Runtime::resolve(&app)?;
        render(
            &runtime,
            &working,
            job_id.clone(),
            &target,
            &mode,
            range,
            report,
        )
    });
    let outcome = task.await.map_err(|e| e.to_string()).and_then(|res| res);
    let mut edits = song.edits.lock().unwrap();
    edits.finish(outcome)
}

#[tauri::command]
fn cancel_separation(app: AppHandle, id: String, job_id: String) -> bool {
    app.state::<Media>()
        .song(&id)
        .is_ok_and(|song| song.edits.lock().unwrap().cancel(Some(&job_id)))
}

#[derive(Serialize)]
struct EngineStatus {
    ready: bool,
    message: String,
}

#[tauri::command]
async fn open_engine_setup(app: AppHandle) -> AppResult<()> {
    let folder = app.path().resource_dir().map_err(|e| e.to_string())?;
    // Only open the setup program bundled with this app. No path comes from the webview.
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .args(["-a", "Terminal"])
            .arg(folder.join("setup-engine.command"))
            .status()
            .map_err(|_| SETUP_HINT)?;
        if !status.success() {
            return Err(SETUP_HINT.into());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE;

        if !folder.join("setup-engine.cmd").is_file() {
            return Err(SETUP_HINT.into());
        }
        let mut child = Command::new("cmd.exe")
            .current_dir(folder)
            .args(["/d", "/c", "setup-engine.cmd"])
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(|_| SETUP_HINT)?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    Ok(())
}

#[tauri::command]
async fn engine_status(app: AppHandle) -> EngineStatus {
    match Runtime::resolve(&app).and_then(|runtime| runtime.check_installation()) {
        Ok(()) => EngineStatus {
            ready: true,
            message: "분리 엔진이 준비됐어요.".to_owned(),
        },
        Err(message) => EngineStatus {
            ready: false,
            message,
        },
    }
}

fn encode_mp3(runtime: &Runtime, source: &Path, path: &Path) -> AppResult<()> {
    let file = NamedTempFile::new_in(path.parent().ok_or("저장 위치를 찾을 수 없어요.")?)
        .map_err(|e| e.to_string())?
        .into_temp_path();
    run_ffmpeg(
        ffmpeg(&runtime.ffmpeg)
            .arg("-i")
            .arg(source)
            .args([
                "-map",
                "0:a:0",
                "-map_metadata",
                "-1",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "320k",
                "-f",
                "mp3",
            ])
            .arg(&file),
    )?;
    file.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

#[tauri::command]
async fn export_audio(app: AppHandle, id: String, job_id: Option<String>) -> AppResult<bool> {
    let song = app.state::<Media>().song(&id)?;
    let rendered = song
        .edits
        .lock()
        .unwrap()
        .result
        .as_ref()
        .filter(|render| job_id.as_ref().is_none_or(|id| id == &render.job_id))
        .cloned()
        .ok_or("먼저 제거 작업을 완료해 주세요.")?;
    let stem = song
        .source
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let name = format!("{stem} - {} 제거.mp3", rendered.label);
    let Some(file) = AsyncFileDialog::new()
        .set_title("MP3 저장")
        .set_file_name(name)
        .add_filter("MP3", &["mp3"])
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let mut path = file.path().to_owned();
    if path.extension().is_none() {
        path.set_extension("mp3");
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("mp3"))
    {
        return Err("MP3 확장자로 저장해 주세요.".into());
    }
    if dunce::canonicalize(&path).ok().as_ref() == Some(&song.source) {
        return Err("원본과 다른 이름으로 저장해 주세요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = Runtime::resolve(&app)?;
        encode_mp3(&runtime, &rendered.audio(), &path)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .on_page_load(|view, page| {
            if view.label() == "main" && page.event() == tauri::webview::PageLoadEvent::Finished {
                let window = view.window();
                let _ = window.show();
                let _ = window.set_focus();
            }
        })
        .manage(Media::default())
        .invoke_handler(tauri::generate_handler![
            pick_audio,
            load_audio,
            separate_audio,
            cancel_separation,
            open_engine_setup,
            engine_status,
            export_audio
        ])
        .build(tauri::generate_context!())
        .expect("Han-gyeop startup failed")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let media = app.state::<Media>();
                let _ = media.replace(None, None);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_only_affects_the_requested_job() {
        let mut edits = Edits::default();
        assert!(edits.cancel(Some("before")));
        assert_eq!(edits.begin("before".into()).unwrap_err(), CANCELLED);
        assert!(!edits.cancel(Some("before")));

        edits.begin("queued".into()).unwrap();
        assert!(!edits.cancel(Some("before")));
        assert!(edits.cancel(Some("queued")));
        assert!(edits.begin("overlap".into()).is_err());
        assert_eq!(
            edits.finish(Err("interrupted".into())).err().unwrap(),
            CANCELLED
        );
        assert!(!edits.cancel(Some("queued")));

        edits.begin("retry".into()).unwrap();
        assert!(!edits.cancel(Some("queued")));
        assert_eq!(
            edits.finish(Err("unavailable".into())).err().unwrap(),
            "unavailable"
        );
    }

    #[test]
    fn validate_range_and_guitar_solo() {
        assert_eq!(
            validate_options("lead", "range", Some(0.), Some(3.), 3.).unwrap(),
            Some((0., 3.))
        );
        assert!(validate_options("vocals", "range", Some(0.), Some(4.), 3.).is_err());
        assert!(validate_options("lead", "range", Some(f64::NAN), Some(2.), 3.).is_err());
        assert!(validate_options("drums", "solo", None, None, 3.).is_err());
        assert!(validate_options("lead", "solo", None, None, 3.).is_ok());
    }

    #[test]
    #[ignore = "requires FFmpeg on PATH or HAN_GYEOP_FFMPEG"]
    fn export_replaces_a_file_only_after_encoding_succeeds() -> AppResult<()> {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::from_paths(dir.path(), dir.path())?;
        let source = dir.path().join("테스트 원본.wav");
        let destination = dir.path().join("한겹 결과.mp3");
        fs::write(&destination, b"previous export").unwrap();
        assert!(encode_mp3(&runtime, &source, &destination).is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"previous export");

        run_ffmpeg(
            ffmpeg(&runtime.ffmpeg)
                .args(["-f", "lavfi", "-i", "sine=frequency=330:duration=1"])
                .arg(&source),
        )?;
        encode_mp3(&runtime, &source, &destination)?;
        let (duration, peaks) = decode_audio(&runtime, &destination, &dir.path().join("검사.wav"))?;
        assert!((duration - 1.).abs() < 0.035);
        assert!(peaks.iter().any(|&p| p > 0.01));
        Ok(())
    }

    /// Opt in after installing the engine with its model files.
    /// Runtime env overrides are the same as in the desktop app.
    #[test]
    #[ignore = "requires the local audio worker and model weights"]
    fn native_audio_flow() -> AppResult<()> {
        let scratch = tempfile::tempdir().unwrap();
        let runtime = Runtime::from_paths(
            scratch.path(),
            Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap(),
        )?;
        let source = scratch.path().join("한겹 원본.mp3");
        let mut clip = ffmpeg(&runtime.ffmpeg);
        if let Some(user_file) = std::env::var_os("HAN_GYEOP_SMOKE_SOURCE") {
            clip.arg("-i").arg(user_file);
        } else {
            clip.args(["-f", "lavfi", "-i", "sine=frequency=345:duration=4"]);
        }
        run_ffmpeg(clip.args(["-t", "4", "-c:a", "libmp3lame"]).arg(&source))?;
        let dir = TempBuilder::new()
            .prefix("song-")
            .tempdir_in(scratch.path())
            .unwrap();
        let (duration, peaks) = decode_audio(&runtime, &source, &dir.path().join("original.wav"))?;
        assert!((duration - 4.0).abs() < 0.035);
        assert_eq!(peaks.len(), 640);
        assert!(peaks.iter().any(|&p| p > 0.01));
        let song = Song {
            dir,
            source,
            duration,
            id: "test".to_owned(),
            edits: Mutex::default(),
        };
        runtime.check_installation()?;
        song.edits.lock().unwrap().begin("first".into())?;
        let mut last = 0.;
        let outcome = render(
            &runtime,
            &song,
            "first".into(),
            "drums",
            "range",
            Some((1., 3.)),
            |fraction, _| {
                assert!(fraction >= last);
                last = fraction;
            },
        );
        let Output {
            audio_url: output,
            start,
            end,
        } = song.edits.lock().unwrap().finish(outcome)?;
        assert_eq!((start, end), (Some(1.), Some(3.)));
        assert!(last >= 0.95);
        song.edits.lock().unwrap().begin("second".into())?;
        let interrupted = render(
            &runtime,
            &song,
            "second".into(),
            "bass",
            "full",
            None,
            |_, _| {
                assert!(song.edits.lock().unwrap().cancel(Some("second")));
            },
        );
        {
            let mut edits = song.edits.lock().unwrap();
            assert!(interrupted.is_err());
            assert_eq!(edits.finish(interrupted).err().unwrap(), CANCELLED);
            assert_eq!(edits.result.as_ref().unwrap().audio(), output);
        }
        let (mix_duration, mix_peaks) = waveform::analyze(&output)?;
        assert_eq!(duration, mix_duration);
        assert_eq!(&mix_peaks[..150], &peaks[..150]);
        assert_eq!(&mix_peaks[490..], &peaks[490..]);
        let mp3 = scratch.path().join("테스트 - 드럼 제거.mp3");
        encode_mp3(&runtime, &output, &mp3)?;
        assert!(mp3.metadata().unwrap().len() > 150_000);
        let (export_duration, _) =
            decode_audio(&runtime, &mp3, &scratch.path().join("export.wav"))?;
        assert!((export_duration - duration).abs() < 0.035);
        Ok(())
    }
}
