use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

use crate::cppcheck_analysis::{self, CppcheckIssue};


#[derive(Serialize)]
pub struct AnalysisResult {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub gcc_output: String,
    pub cppcheck_output: String,
    pub cppcheck_exit_code: Option<i32>,
    pub cppcheck_success: bool,
    pub cppcheck_issues: Vec<CppcheckIssue>,
}

struct GccOutcome {
    success: bool,
    exit_code: Option<i32>,
    output: String,
}

fn normalize_windows_path(path: PathBuf) -> PathBuf {
    let path_string = path.to_string_lossy();

    match path_string.strip_prefix(r"\\?\") {
        Some(normalized) => PathBuf::from(normalized),
        None => path,
    }
}

fn create_temp_output_path(source: &Path) -> PathBuf {
    let file_stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("analysis");

    let unique_suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();

    std::env::temp_dir().join(format!(
        "codeeditor-static-analysis-{}-{}.o",
        file_stem, unique_suffix
    ))
}

fn gcc_command(gcc_path: &Path) -> Command {
    let existing_path = std::env::var("PATH").unwrap_or_default();


    let compiler_path = match gcc_path.parent() {
        Some(bin_dir) if !bin_dir.as_os_str().is_empty() => {
            format!("{};{}", bin_dir.display(), existing_path)
        }
        _ => existing_path,
    };


    let mut command = Command::new(gcc_path);
    command.env("PATH", compiler_path).env("LC_ALL", "C");
    command
}

fn resolve_gcc_path(app: &AppHandle) -> Result<PathBuf, String> {
    let relative_gcc_path = "toolchains/windows-x86_64/mingw64/bin/gcc.exe";


    if let Ok(resolved) = app
        .path()
        .resolve(relative_gcc_path, BaseDirectory::Resource)
    {
        let bundled = normalize_windows_path(resolved);


        if bundled.is_file() {
            return Ok(bundled);
        }
    }


    let system_gcc = Command::new("gcc").arg("--version").output();


    match system_gcc {
        Ok(output) if output.status.success() => Ok(PathBuf::from("gcc")),
        _ => Err(
            "GCC tidak ditemukan. Install ulang CComp dan centang GCC Toolchain, \
             atau install GCC dan tambahkan ke PATH."
                .to_string(),
        ),
    }
}


fn gcc_major_version(gcc_path: &Path) -> Option<u32> {
    let output = gcc_command(gcc_path).arg("-dumpversion").output().ok()?;


    if !output.status.success() {
        return None;
    }

    String::from_utf8_lossy(&output.stdout)
        .trim()
        .split('.')
        .next()?
        .parse()
        .ok()
}

fn run_gcc(gcc_path: PathBuf, source: PathBuf) -> Result<GccOutcome, String> {
    let temp_output_path = create_temp_output_path(&source);


    let supports_analyzer = gcc_major_version(&gcc_path)
        .map(|major| major >= 10)
        .unwrap_or(false);

    let mut command = gcc_command(&gcc_path);

    command
        .arg(&source)
        .arg("-std=gnu11")
        .arg("-Wall")
        .arg("-Wextra");

    if supports_analyzer {
        command.arg("-fanalyzer");
    }

    let output = command
        .arg("-O0")
        .arg("-c")
        .arg("-o")
        .arg(&temp_output_path)
        .output()
        .map_err(|error| format!("Failed to start GCC: {}", error))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    let combined_output = if stdout.is_empty() {
        stderr
    } else if stderr.is_empty() {
        stdout
    } else {
        format!("{}\n{}", stdout, stderr)
    };

    let result = GccOutcome {
        success: output.status.success(),
        exit_code: output.status.code(),
        output: combined_output,
    };

    let _ = std::fs::remove_file(&temp_output_path);

    Ok(result)
}

#[tauri::command]
pub async fn analyze_file(
    app: AppHandle,
    file_path: String,
) -> Result<AnalysisResult, String> {
    let source = PathBuf::from(&file_path);

    if !source.is_file() {
        return Err("Source file does not exist.".to_string());
    }

    let is_c_file = source
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("c"));

    if !is_c_file {
        return Err("Only C source files are supported.".to_string());
    }

    let gcc_path = resolve_gcc_path(&app)?;
    let cppcheck_path = cppcheck_analysis::resolve_cppcheck_path(&app)?;


    let source_for_gcc = source.clone();
    let source_for_cppcheck = source.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let gcc_handle = std::thread::spawn(move || {
            run_gcc(gcc_path, source_for_gcc)
        });

        let cppcheck_handle = std::thread::spawn(move || {
            cppcheck_analysis::run_cppcheck(
                &cppcheck_path,
                &source_for_cppcheck,
            )
        });

        let gcc_result = gcc_handle
            .join()
            .map_err(|error| format!("GCC analysis task failed: {:?}", error))??;

        let cppcheck_result = cppcheck_handle
            .join()
            .map_err(|error| {
                format!("Cppcheck analysis task failed: {:?}", error)
            })??;

        Ok(AnalysisResult {
            success: gcc_result.success,
            exit_code: gcc_result.exit_code,
            gcc_output: gcc_result.output,
            cppcheck_output: cppcheck_result.output,
            cppcheck_exit_code: cppcheck_result.exit_code,
            cppcheck_success: cppcheck_result.success,
            cppcheck_issues: cppcheck_result.issues,
        })
    })
    .await
    .map_err(|error| format!("Analysis task failed: {}", error))?
}