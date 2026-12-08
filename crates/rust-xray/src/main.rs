use rust_xray::healer::heal_path_with_options;
use rust_xray::scanner::{scan_path_with_options, ScanOptions};
use serde_json::{json, Value};
use std::env;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

fn main() {
    let arguments = env::args().collect::<Vec<_>>();
    if arguments.len() < 2 {
        usage();
        std::process::exit(1);
    }
    match arguments[1].as_str() {
        "scan" => cli_scan(&arguments[2..]),
        "heal" => cli_heal(&arguments[2..]),
        "mcp" | "--mcp" => mcp_server(),
        "-h" | "--help" => usage(),
        command => {
            eprintln!("Unknown command: {command}");
            usage();
            std::process::exit(1);
        }
    }
}

fn usage() {
    eprintln!(
        "rust-xray {} - deterministic Rust scanner and guarded repair\n\nUSAGE:\n  rust-xray scan <path> [--fail-on-error] [--add-missing-deps]\n  rust-xray heal <path> [--rules RUST-001,RUST-009] [--add-missing-deps]\n  rust-xray mcp",
        env!("CARGO_PKG_VERSION")
    );
}

fn options(arguments: &[String]) -> ScanOptions {
    ScanOptions {
        add_missing_deps: arguments
            .iter()
            .any(|argument| argument == "--add-missing-deps"),
    }
}

fn target(arguments: &[String]) -> PathBuf {
    arguments
        .iter()
        .find(|argument| !argument.starts_with('-'))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn cli_scan(arguments: &[String]) {
    match scan_path_with_options(&target(arguments), &options(arguments)) {
        Ok(report) => {
            let has_error = report
                .diagnostics
                .iter()
                .any(|item| item.severity == "error");
            println!(
                "{}",
                serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string())
            );
            if has_error
                && arguments
                    .iter()
                    .any(|argument| argument == "--fail-on-error")
            {
                std::process::exit(1);
            }
        }
        Err(error) => fail(&error),
    }
}

fn cli_heal(arguments: &[String]) {
    let rules = arguments
        .windows(2)
        .find(|pair| pair[0] == "--rules")
        .map(|pair| {
            pair[1]
                .split(',')
                .map(str::trim)
                .filter(|rule| !rule.is_empty())
                .map(str::to_string)
                .collect::<Vec<_>>()
        });
    match heal_path_with_options(&target(arguments), rules.as_deref(), &options(arguments)) {
        Ok(result) => println!(
            "{}",
            serde_json::to_string_pretty(&result).unwrap_or_else(|_| "{}".to_string())
        ),
        Err(error) => fail(&error),
    }
}

fn fail(error: &str) {
    eprintln!("{}", json!({ "error": error }));
    std::process::exit(2);
}

fn mcp_server() {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(value) if !value.trim().is_empty() => value,
            Ok(_) => continue,
            Err(_) => break,
        };
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let identifier = request.get("id").cloned().unwrap_or(Value::Null);
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        let response = match method {
            "initialize" => Some(json!({
                "jsonrpc": "2.0",
                "id": identifier,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "rust-xray", "version": env!("CARGO_PKG_VERSION") }
                }
            })),
            "notifications/initialized" => None,
            "tools/list" => Some(json!({
                "jsonrpc": "2.0",
                "id": identifier,
                "result": { "tools": [
                    {
                        "name": "rust_scan",
                        "description": "Scan Rust files for RUST-001 through RUST-015 and return compact JSON diagnostics.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" },
                                "addMissingDeps": { "type": "boolean", "default": false }
                            },
                            "required": ["path"]
                        }
                    },
                    {
                        "name": "rust_heal",
                        "description": "Apply guarded deterministic Rust TextEdit repairs and rescan the target.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" },
                                "rules": { "type": "array", "items": { "type": "string" } },
                                "addMissingDeps": { "type": "boolean", "default": false }
                            },
                            "required": ["path"]
                        }
                    }
                ] }
            })),
            "tools/call" => Some(handle_tool_call(request, identifier)),
            _ if identifier.is_null() => None,
            _ => Some(json!({
                "jsonrpc": "2.0",
                "id": identifier,
                "error": { "code": -32601, "message": "Method not found" }
            })),
        };
        if let Some(response) = response {
            if writeln!(stdout, "{response}").is_err() {
                break;
            }
            let _ = stdout.flush();
        }
    }
}

fn handle_tool_call(request: Value, identifier: Value) -> Value {
    let parameters = request.get("params").cloned().unwrap_or_else(|| json!({}));
    let name = parameters.get("name").and_then(Value::as_str).unwrap_or("");
    let input = parameters
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let path = input
        .get("path")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let scan_options = ScanOptions {
        add_missing_deps: input
            .get("addMissingDeps")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };
    let text = match name {
        "rust_scan" => scan_path_with_options(&path, &scan_options)
            .map(|report| {
                serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string())
            })
            .unwrap_or_else(|error| json!({ "error": error }).to_string()),
        "rust_heal" => {
            let rules = input.get("rules").and_then(Value::as_array).map(|values| {
                values
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            });
            heal_path_with_options(&path, rules.as_deref(), &scan_options)
                .map(|result| {
                    serde_json::to_string_pretty(&result).unwrap_or_else(|_| "{}".to_string())
                })
                .unwrap_or_else(|error| json!({ "error": error }).to_string())
        }
        _ => json!({ "error": format!("Unknown tool: {name}") }).to_string(),
    };
    json!({
        "jsonrpc": "2.0",
        "id": identifier,
        "result": { "content": [{ "type": "text", "text": text }] }
    })
}
