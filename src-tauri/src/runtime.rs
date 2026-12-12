use serde::Deserialize;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
pub const SETUP_HINT: &str =
    "시작 메뉴의 ‘한겹 엔진 설정’ 또는 설치 폴더의 setup-engine.cmd를 실행해 주세요.";
#[cfg(not(windows))]
pub const SETUP_HINT: &str = "맥용 압축 파일에 들어 있는 ‘한겹 엔진 설정.command’를 열어 주세요.";

#[cfg(windows)]
const VENV_PYTHON: &str = "Scripts/python.exe";
#[cfg(not(windows))]
const VENV_PYTHON: &str = "bin/python";

#[derive(Default, Deserialize)]
struct Settings {
    python: Option<PathBuf>,
    ffmpeg: Option<PathBuf>,
    assets: Option<PathBuf>,
}

pub struct Runtime {
    pub ffmpeg: PathBuf,
    python: PathBuf,
    assets: PathBuf,
    script: PathBuf,
}

fn configured_path(variable: &str, setting: Option<PathBuf>) -> Option<PathBuf> {
    env::var_os(variable).map(PathBuf::from).or(setting)
}

impl Runtime {
    pub fn resolve(app: &AppHandle) -> Result<Self, String> {
        let home = app.path().app_config_dir().map_err(|e| e.to_string())?;
        let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
        Self::from_paths(&home, &resources)
    }

    pub fn from_paths(home: &Path, resources: &Path) -> Result<Self, String> {
        let config_path = home.join("runtime.json");
        let config: Settings = match fs::read(&config_path) {
            Ok(data) => serde_json::from_slice(&data).map_err(|e| {
                format!(
                    "실행 환경 설정을 읽지 못했어요 ({}): {e}",
                    config_path.display()
                )
            })?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
            Err(e) => return Err(e.to_string()),
        };
        let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let local_script = checkout.join("engine/main.py");
        let script = if cfg!(debug_assertions) && local_script.is_file() {
            local_script
        } else {
            resources.join("engine/main.py")
        };
        let python = configured_path("HAN_GYEOP_PYTHON", config.python).unwrap_or_else(|| {
            let venv = checkout.join(".venv").join(VENV_PYTHON);
            if cfg!(debug_assertions) && venv.is_file() {
                venv
            } else {
                home.join("runtime").join(VENV_PYTHON)
            }
        });
        let assets = configured_path("HAN_GYEOP_ASSETS", config.assets)
            .unwrap_or_else(|| home.join("models"));
        let ffmpeg = configured_path("HAN_GYEOP_FFMPEG", config.ffmpeg).unwrap_or_else(|| {
            let exe = format!("ffmpeg{}", env::consts::EXE_SUFFIX);
            let bundled = resources.join("bin").join(&exe);
            if bundled.is_file() {
                return bundled;
            }
            #[cfg(target_os = "macos")]
            for path in ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"] {
                if Path::new(path).is_file() {
                    return PathBuf::from(path);
                }
            }
            PathBuf::from(exe)
        });
        Ok(Self {
            python,
            ffmpeg,
            assets,
            script,
        })
    }

    fn check_worker(&self) -> Result<(), String> {
        if !self.python.is_file() {
            return Err(format!(
                "처음 사용할 때 분리 엔진을 설치해 주세요. {SETUP_HINT}"
            ));
        }
        if !self.script.is_file() {
            return Err("앱에 포함된 분리 코드가 없어요. 한겹을 다시 설치해 주세요.".into());
        }
        Ok(())
    }

    pub fn check_installation(&self) -> Result<(), String> {
        self.check_worker()?;
        let ffmpeg_found = if self.ffmpeg.components().count() == 1 {
            env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .any(|dir| dir.join(&self.ffmpeg).is_file())
        } else {
            self.ffmpeg.is_file()
        };
        if !ffmpeg_found {
            return Err(format!(
                "음원 변환에 필요한 FFmpeg를 찾지 못했어요. {SETUP_HINT}"
            ));
        }
        // setup_engine.py checks the full hashes once. Avoid reading gigabytes on startup.
        for file in [
            "mega.ckpt",
            "lead.ckpt",
            "solo-detection/segment_guitar_cls_mjn.ckpt",
        ] {
            if !self
                .assets
                .join(file)
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
            {
                return Err(format!("모델 파일이 모두 설치되지 않았어요. {SETUP_HINT}"));
            }
        }
        Ok(())
    }

    pub fn engine(&self) -> Result<Command, String> {
        self.check_worker()?;
        let mut cmd = Command::new(&self.python);
        cmd.arg("-u")
            .arg(&self.script)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .env("PYTORCH_ENABLE_MPS_FALLBACK", "1")
            .env("HAN_GYEOP_ASSETS", &self.assets)
            .env("HAN_GYEOP_FFMPEG", &self.ffmpeg);
        if let Some(dir) = self.ffmpeg.parent().filter(|p| !p.as_os_str().is_empty()) {
            let mut paths = vec![dir.to_owned()];
            paths.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
            if let Ok(joined) = env::join_paths(paths) {
                cmd.env("PATH", joined);
            }
        }
        Ok(cmd)
    }
}
