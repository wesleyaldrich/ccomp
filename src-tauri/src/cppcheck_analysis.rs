use quick_xml::de::from_str;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Clone)]
pub struct CppcheckIssue {
    pub id: String,

    #[serde(rename = "filePath")]
    pub file_path: String,

    pub line: u32,
    pub column: u32,
    pub severity: String,
    pub message: String,
    pub option: Option<String>,
    pub source: String,
    pub raw: String,
}

#[derive(Serialize)]
pub struct CppcheckOutcome {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub output: String,
    pub issues: Vec<CppcheckIssue>,
}

#[derive(Deserialize)]
#[serde(rename = "results")]
struct CppcheckResults {
    #[serde(rename = "errors", default)]
    errors: Option<CppcheckErrors>,
}

#[derive(Deserialize)]
struct CppcheckErrors {
    #[serde(rename = "error", default)]
    error: Vec<CppcheckError>,
}

#[derive(Deserialize)]
struct CppcheckError {
    #[serde(rename = "@id", default)]
    id: String,

    #[serde(rename = "@severity", default)]
    severity: String,

    #[serde(rename = "@msg", default)]
    msg: String,

    #[serde(rename = "@verbose", default)]
    verbose: String,

    #[serde(rename = "location", default)]
    location: Vec<CppcheckLocation>,
}

#[derive(Deserialize, Clone)]
struct CppcheckLocation {
    #[serde(rename = "@file", default)]
    file: String,

    #[serde(rename = "@line", default)]
    line: String,

    #[serde(rename = "@column", default)]
    column: String,
}

pub fn normalize_windows_path(path: PathBuf) -> PathBuf {
    let path_string = path.to_string_lossy();

    match path_string.strip_prefix(r"\\?\") {
        Some(normalized) => PathBuf::from(normalized),
        None => path,
    }
}

pub fn resolve_cppcheck_path(app: &AppHandle) -> Result<PathBuf, String> {
    let relative_cppcheck_path =
        "toolchains/windows-x86_64/mingw64/bin/cppcheck.exe";

    let cppcheck_path = app
        .path()
        .resolve(relative_cppcheck_path, BaseDirectory::Resource)
        .map_err(|error| format!("Failed to resolve Cppcheck: {}", error))?;

    let cppcheck_path = normalize_windows_path(cppcheck_path);

    if !cppcheck_path.is_file() {
        return Err(format!(
            "Cppcheck executable does not exist: {}",
            cppcheck_path.display()
        ));
    }

    Ok(cppcheck_path)
}

fn map_severity(severity: &str) -> String {
    match severity {
        "error" => "error".to_string(),
        "warning" => "warning".to_string(),
        "style" => "warning".to_string(),
        "performance" => "info".to_string(),
        "portability" => "info".to_string(),
        _ => "info".to_string(),
    }
}

pub fn parse_cppcheck_xml(xml: &str) -> Vec<CppcheckIssue> {
    let mut issues = Vec::new();

    let parsed: Result<CppcheckResults, _> = from_str(xml);

    let results = match parsed {
        Ok(value) => value,
        Err(_) => return issues,
    };

    let errors = match results.errors {
        Some(value) => value,
        None => return issues,
    };

    for (index, error) in errors.error.into_iter().enumerate() {
        let location = error.location.first().cloned();

        let (file_path, line, column) = match location {
            Some(location) => {
                let line = location.line.parse::<u32>().unwrap_or(1);
                let column = location.column.parse::<u32>().unwrap_or(1);

                (location.file, line, column)
            }
            None => (String::new(), 1, 1),
        };

        let message = if error.verbose.is_empty() {
            error.msg.clone()
        } else {
            error.verbose.clone()
        };

        let raw = format!(
            "[Cppcheck] {}:{}:{}: {}: {} [{}]",
            file_path, line, column, error.severity, message, error.id
        );

        issues.push(CppcheckIssue {
            id: format!("cppcheck-{}", index),
            file_path,
            line,
            column,
            severity: map_severity(&error.severity),
            message,
            option: Some(error.id),
            source: "cppcheck".to_string(),
            raw,
        });
    }

    issues
}

pub fn run_cppcheck(
    cppcheck_path: &Path,
    source: &Path,
) -> Result<CppcheckOutcome, String> {
    let output = Command::new(cppcheck_path)
        .arg("--enable=style,performance,portability")
        .arg("--std=c11")
        .arg("--xml")
        .arg("--xml-version=2")
        .arg(source)
        .output()
        .map_err(|error| format!("Failed to start Cppcheck: {}", error))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    // Cppcheck --xml biasanya menulis hasil XML ke stderr.
    let xml_output = if stderr.contains("<results") {
        &stderr
    } else if stdout.contains("<results") {
        &stdout
    } else {
        ""
    };

    let issues = if xml_output.is_empty() {
        Vec::new()
    } else {
        parse_cppcheck_xml(xml_output)
    };

    let combined_output = if stdout.is_empty() {
        stderr
    } else if stderr.is_empty() {
        stdout
    } else {
        format!("{}\n{}", stdout, stderr)
    };

    Ok(CppcheckOutcome {
        success: output.status.success(),
        exit_code: output.status.code(),
        output: combined_output,
        issues,
    })
}