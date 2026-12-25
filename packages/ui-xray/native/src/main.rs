use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};
use ui_xray::act::{execute_action, ActionKind};
use ui_xray::capture::capture_window;
use ui_xray::diff::ScanDiff;
use ui_xray::model::{ScanResult, UiIdRegistry};
use ui_xray::ocr::scan_regions;
use ui_xray::som::render_set_of_mark;
use ui_xray::uia::{list_windows, UiaScanner};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::IUIAutomationElement;

#[derive(Parser)]
#[command(name = "ui-xray", about = "Deterministic Windows UI parser and actor")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    Scan {
        #[arg(long)]
        json: bool,
        #[arg(long)]
        window: Option<String>,
        #[arg(long)]
        process: Option<String>,
        #[arg(long)]
        som_out: Option<PathBuf>,
        #[arg(long, default_value_t = true, action = clap::ArgAction::Set)]
        ocr_fallback: bool,
    },
    Mcp,
}

#[derive(Clone, Default)]
struct ScanOptions {
    window_title: Option<String>,
    process_name: Option<String>,
    som_out: Option<PathBuf>,
    ocr_fallback: bool,
}

struct SessionState {
    last_scan: Option<ScanResult>,
    handles: HashMap<usize, IUIAutomationElement>,
    options: ScanOptions,
    ids: UiIdRegistry,
    hwnd: HWND,
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Commands::Scan { json, window, process, som_out, ocr_fallback } => {
            let (scan, _, _) = run_scan(ScanOptions {
                window_title: window,
                process_name: process,
                som_out,
                ocr_fallback,
            })?;
            if json {
                println!("{}", serde_json::to_string_pretty(&scan)?);
            } else {
                println!("{}", scan.to_compact_text());
            }
        }
        Commands::Mcp => run_mcp_stdio()?,
    }
    Ok(())
}

fn run_scan(options: ScanOptions) -> Result<(ScanResult, HashMap<usize, IUIAutomationElement>, HWND)> {
    let started = Instant::now();
    let scanner = UiaScanner::new()?;
    let mut window = scanner.scan(options.window_title.as_deref(), options.process_name.as_deref())?;
    let needs_image = options.som_out.is_some() || (options.ocr_fallback && !window.ocr_regions.is_empty());
    let mut image = if needs_image {
        Some(capture_window(window.hwnd, &window.window_rect)?)
    } else {
        None
    };
    if options.ocr_fallback {
        if let Some(image) = &image {
            if let Ok(mut ocr_elements) = scan_regions(image, &window.ocr_regions, window.elements.len() + 1) {
                window.elements.append(&mut ocr_elements);
            }
        }
    }
    if let (Some(path), Some(image)) = (options.som_out, image.as_mut()) {
        render_set_of_mark(image, &window.elements);
        image.save(path)?;
    }
    let result = ScanResult {
        window_title: window.title,
        window_rect: window.window_rect,
        elapsed_ms: started.elapsed().as_millis(),
        elements: window.elements,
    };
    let hwnd = window.hwnd;
    Ok((result, window.handles, hwnd))
}

fn run_mcp_stdio() -> Result<()> {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut state = SessionState { last_scan: None, handles: HashMap::new(), options: ScanOptions::default(), ids: UiIdRegistry::default(), hwnd: HWND::default() };
    for line in stdin.lock().lines() {
        let request: serde_json::Value = match serde_json::from_str(&line?) {
            Ok(request) => request,
            Err(_) => continue,
        };
        let id = request.get("id").cloned();
        if id.is_none() {
            continue;
        }
        let method = request["method"].as_str().unwrap_or("");
        let response = match method {
            "initialize" => serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "ui-xray", "version": env!("CARGO_PKG_VERSION") }
                }
            }),
            "tools/list" => serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tool_definitions() }
            }),
            "tools/call" => {
                let params = request.get("params").cloned().unwrap_or(serde_json::Value::Null);
                let tool = params["name"].as_str().unwrap_or("");
                let arguments = params.get("arguments").cloned().unwrap_or(serde_json::Value::Null);
                let result = match tool {
                    "ui_scan" => handle_scan(&mut state, &arguments),
                    "ui_act" => handle_act(&mut state, &arguments),
                    "ui_windows" => serde_json::to_string(&list_windows()?).map_err(Into::into),
                    _ => Err(anyhow::anyhow!("Unknown tool: {tool}")),
                };
                match result {
                    Ok(text) => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "content": [{ "type": "text", "text": text }] }
                    }),
                    Err(error) => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "isError": true, "content": [{ "type": "text", "text": format!("UI-X-RAY error: {error}") }] }
                    }),
                }
            }
            _ => serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            }),
        };
        writeln!(stdout, "{}", serde_json::to_string(&response)?)?;
        stdout.flush()?;
    }
    Ok(())
}

fn stabilize_scan_ids(scan: &mut ScanResult, handles: HashMap<usize, IUIAutomationElement>, ids: &mut UiIdRegistry) -> HashMap<usize, IUIAutomationElement> {
    let remapped_ids = ids.reconcile(&mut scan.elements);
    handles.into_iter().filter_map(|(old_id, handle)| remapped_ids.get(&old_id).map(|id| (*id, handle))).collect()
}

fn handle_scan(state: &mut SessionState, arguments: &serde_json::Value) -> Result<String> {
    let options = ScanOptions {
        window_title: arguments.get("window_title").and_then(|value| value.as_str()).map(str::to_string),
        process_name: arguments.get("process_name").and_then(|value| value.as_str()).map(str::to_string),
        som_out: arguments.get("som_out").and_then(|value| value.as_str()).map(PathBuf::from),
        ocr_fallback: arguments.get("ocr_fallback").and_then(|value| value.as_bool()).unwrap_or(true),
    };
    let return_json = arguments.get("return_json").and_then(|value| value.as_bool()).unwrap_or(false);
    let (mut scan, handles, hwnd) = run_scan(options.clone())?;
    state.ids = UiIdRegistry::default();
    let handles = stabilize_scan_ids(&mut scan, handles, &mut state.ids);
    let text = if return_json {
        serde_json::to_string(&scan)?
    } else {
        scan.to_compact_text()
    };
    state.last_scan = Some(scan);
    state.handles = handles;
    state.options = options;
    state.hwnd = hwnd;
    Ok(text)
}

fn handle_act(state: &mut SessionState, arguments: &serde_json::Value) -> Result<String> {
    let previous = state.last_scan.as_ref().context("No active UI snapshot. Call ui_scan first.")?;
    let id = arguments["id"].as_u64().context("Missing id")? as usize;
    let action_name = arguments["action"].as_str().context("Missing action")?;
    let target = previous.elements.iter().find(|element| element.id == id).with_context(|| format!("Element [{id}] was not found"))?;
    let action = match action_name {
        "click" => ActionKind::Click,
        "double_click" => ActionKind::DoubleClick,
        "focus" => ActionKind::Focus,
        "type" => ActionKind::Type(arguments["text"].as_str().context("Missing text for type action")?.to_string()),
        "key" => ActionKind::Key(arguments["text"].as_str().context("Missing key for key action")?.to_string()),
        "select" => ActionKind::Select(arguments["text"].as_str().context("Missing value for select action")?.to_string()),
        "scroll" => ActionKind::Scroll(arguments["text"].as_str().unwrap_or("down:240").to_string()),
        other => anyhow::bail!("Unsupported action: {other}"),
    };
    let handle = state.handles.get(&id);
    let report = execute_action(target, handle, &previous.window_rect, state.hwnd, action)?;
    let wait_ms = arguments.get("wait_ms").and_then(|value| value.as_u64()).unwrap_or(120);
    thread::sleep(Duration::from_millis(wait_ms));
    let (mut current, handles, hwnd) = run_scan(state.options.clone())?;
    let handles = stabilize_scan_ids(&mut current, handles, &mut state.ids);
    let patch = ScanDiff::compute(previous, &current).to_compact_patch(&current);
    state.last_scan = Some(current);
    state.handles = handles;
    state.hwnd = hwnd;
    Ok(format!("# Executed: {} via {}\n{}", report.target, report.method, patch))
}

fn tool_definitions() -> serde_json::Value {
    serde_json::json!([
        {
            "name": "ui_scan",
            "description": "Scan a Windows UI into a compact deterministic AST and optional Set-of-Mark PNG.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "window_title": { "type": "string" },
                    "process_name": { "type": "string" },
                    "som_out": { "type": "string" },
                    "ocr_fallback": { "type": "boolean", "default": true }
                }
            }
        },
        {
            "name": "ui_act",
            "description": "Act on an element from the latest ui_scan and return only the compact UI diff.",
            "inputSchema": {
                "type": "object",
                "required": ["id", "action"],
                "properties": {
                    "id": { "type": "integer" },
                    "action": { "type": "string", "enum": ["click", "double_click", "type", "focus", "key", "select", "scroll"] },
                    "text": { "type": "string" },
                    "wait_ms": { "type": "integer", "default": 120 }
                }
            }
        },
        {
            "name": "ui_windows",
            "description": "List visible Windows UIA targets with title, process, bounds, and foreground state.",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}
