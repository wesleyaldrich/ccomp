
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

// Remove Windows extended-length path prefix when present.
fn normalize_windows_path(path: PathBuf) -> PathBuf {
    let path_string = path.to_string_lossy();

    match path_string.strip_prefix(r"\\?\") {
        Some(normalized) => PathBuf::from(normalized),
        None => path,
    }
}

#[tauri::command]
pub async fn run_code(
    file_path: String,
    compiler_path: String,
) -> Result<String, String> {
    let source = PathBuf::from(&file_path);

    // Validate source file
    if !source.is_file() {
        return Err("Source file does not exist.".to_string());
    }

    if !source
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ext.eq_ignore_ascii_case("c")
                || ext.eq_ignore_ascii_case("cpp")
        })
    {
        return Err("Only C and C++ source files are supported.".to_string());
    }

    // Resolve compiler executable
    let compiler_path =
        normalize_windows_path(PathBuf::from(compiler_path));

    if !compiler_path.is_file() {
        return Err(format!(
            "Compiler executable does not exist: {}",
            compiler_path.display()
        ));
    }

    let executable = source.with_extension("exe");

    let working_dir = source
        .parent()
        .unwrap_or(Path::new("."))
        .to_path_buf();

    // Perform compilation and execution outside the main thread.
    tauri::async_runtime::spawn_blocking(move || {
        let bin_dir = compiler_path
            .parent()
            .ok_or("Invalid compiler installation directory.")?;

        let existing_path = std::env::var("PATH").unwrap_or_default();

        let compiler_env_path =
            format!("{};{}", bin_dir.display(), existing_path);

        const CREATE_NO_WINDOW: u32 = 0x08000000;

        // Compile
        let output = Command::new(&compiler_path)
            .arg(&source)
            .arg("-std=gnu11")
            .arg("-O2")
            .arg("-Wall")
            .arg("-Wextra")
            .arg("-o")
            .arg(&executable)
            .env("PATH", compiler_env_path)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| {
                format!("Failed to start compiler: {}", e)
            })?;

        if !output.status.success() {
            return Err(
                String::from_utf8_lossy(&output.stderr).to_string()
            );
        }

        // Launch executable in a new CMD window.
        const CREATE_NEW_CONSOLE: u32 = 0x00000010;

        let command = format!("\"{}\"", executable.display());

        Command::new("cmd.exe")
            .arg("/K")
            .raw_arg(command)
            .current_dir(&working_dir)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(|e| {
                format!("Failed to launch executable: {}", e)
            })?;

        Ok(format!(
            "Compilation successful: {}",
            executable.display()
        ))
    })
    .await
    .map_err(|e| format!("Compilation task failed: {}", e))?
}