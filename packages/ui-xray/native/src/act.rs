use crate::model::{Rect, UiElement};
use anyhow::{Context, Result};
use std::thread;
use std::time::Duration;
use windows::core::BSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, GetSystemMetrics, SetForegroundWindow, ShowWindow, ASFW_ANY,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_RESTORE,
};

#[derive(Debug, Clone)]
pub enum ActionKind {
    Click,
    DoubleClick,
    Type(String),
    Focus,
    Key(String),
    Select(String),
    Scroll(String),
}

pub struct ActionReport {
    pub method: &'static str,
    pub target: String,
}

pub fn execute_action(target: &UiElement, handle: Option<&IUIAutomationElement>, window: &Rect, hwnd: HWND, action: ActionKind) -> Result<ActionReport> {
    let summary = format!("[{}] {} \"{}\"", target.id, target.role, target.name);
    let mut fallback_point = (window.x + target.rect.x + target.rect.w / 2, window.y + target.rect.y + target.rect.h / 2);
    if let Some(element) = handle {
        unsafe {
            if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId) {
                let _ = pattern.ScrollIntoView();
            }
            if let Ok(rect) = element.CurrentBoundingRectangle() {
                fallback_point = ((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
            }
            match &action {
                ActionKind::Focus => {
                    if element.SetFocus().is_ok() {
                        return Ok(ActionReport { method: "uia:SetFocus", target: summary });
                    }
                }
                ActionKind::Click => {
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                        pattern.Invoke().context("UIA InvokePattern failed")?;
                        return Ok(ActionReport { method: "uia:InvokePattern", target: summary });
                    }
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
                        pattern.Toggle().context("UIA TogglePattern failed")?;
                        return Ok(ActionReport { method: "uia:TogglePattern", target: summary });
                    }
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                        pattern.Select().context("UIA SelectionItemPattern failed")?;
                        return Ok(ActionReport { method: "uia:SelectionItemPattern", target: summary });
                    }
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
                        pattern.Expand().context("UIA ExpandCollapsePattern failed")?;
                        return Ok(ActionReport { method: "uia:ExpandCollapsePattern", target: summary });
                    }
                }
                ActionKind::Type(text) => {
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                        let _ = element.SetFocus();
                        pattern.SetValue(&BSTR::from(text.as_str())).context("UIA ValuePattern failed")?;
                        return Ok(ActionReport { method: "uia:ValuePattern", target: summary });
                    }
                }
                ActionKind::Key(key) => {
                    element.SetFocus().context("UIA SetFocus failed")?;
                    send_key_sequence(key)?;
                    return Ok(ActionReport { method: "uia:SetFocus+win32:SendInput(key)", target: summary });
                }
                ActionKind::Select(value) => {
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                        element.SetFocus().context("UIA SetFocus failed")?;
                        pattern.SetValue(&BSTR::from(value.as_str())).context("UIA ValuePattern select failed")?;
                        return Ok(ActionReport { method: "uia:ValuePattern(select)", target: summary });
                    }
                }
                ActionKind::Scroll(_) => {
                    if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId) {
                        pattern.ScrollIntoView().context("UIA ScrollIntoView failed")?;
                        return Ok(ActionReport { method: "uia:ScrollIntoView", target: summary });
                    }
                }
                ActionKind::DoubleClick => {}
            }
        }
    }

    activate_target_window(hwnd)?;
    let (x, y) = fallback_point;
    match action {
        ActionKind::Click => {
            send_mouse_click(x, y, false)?;
            Ok(ActionReport { method: "win32:SendInput(click)", target: summary })
        }
        ActionKind::DoubleClick => {
            send_mouse_click(x, y, true)?;
            Ok(ActionReport { method: "win32:SendInput(double_click)", target: summary })
        }
        ActionKind::Focus => {
            send_mouse_click(x, y, false)?;
            Ok(ActionReport { method: "win32:SendInput(focus)", target: summary })
        }
        ActionKind::Type(text) => {
            send_mouse_click(x, y, false)?;
            thread::sleep(Duration::from_millis(30));
            send_select_all()?;
            send_unicode_text(&text)?;
            Ok(ActionReport { method: "win32:SendInput(type)", target: summary })
        }
        ActionKind::Key(key) => {
            send_mouse_click(x, y, false)?;
            thread::sleep(Duration::from_millis(30));
            send_key_sequence(&key)?;
            Ok(ActionReport { method: "win32:SendInput(key)", target: summary })
        }
        ActionKind::Select(value) => {
            send_mouse_click(x, y, false)?;
            thread::sleep(Duration::from_millis(30));
            send_select_all()?;
            send_unicode_text(&value)?;
            Ok(ActionReport { method: "win32:SendInput(select)", target: summary })
        }
        ActionKind::Scroll(value) => {
            let (direction, amount_text) = value.split_once(':').unwrap_or(("down", "240"));
            let amount: i32 = amount_text.parse().context("scroll amount must be numeric")?;
            let delta_x = if direction == "left" { -amount } else if direction == "right" { amount } else { 0 };
            let delta_y = if direction == "up" { -amount } else if direction == "down" { amount } else { 0 };
            if delta_x == 0 && delta_y == 0 {
                anyhow::bail!("unsupported scroll direction: {direction}");
            }
            send_mouse_wheel(x, y, delta_x, delta_y)?;
            Ok(ActionReport { method: "win32:SendInput(scroll)", target: summary })
        }
    }
}

fn activate_target_window(hwnd: HWND) -> Result<()> {
    if hwnd.0.is_null() {
        anyhow::bail!("target window handle is unavailable");
    }
    unsafe {
        let _ = ShowWindow(hwnd, SW_RESTORE);
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        if !SetForegroundWindow(hwnd).as_bool() {
            anyhow::bail!("could not activate the target window");
        }
    }
    thread::sleep(Duration::from_millis(30));
    Ok(())
}

fn send_mouse_click(x: i32, y: i32, double: bool) -> Result<()> {
    unsafe {
        let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2);
        let normalized_x = (((x - left) as i64 * 65535) / (width - 1) as i64).clamp(0, 65535) as i32;
        let normalized_y = (((y - top) as i64 * 65535) / (height - 1) as i64).clamp(0, 65535) as i32;
        let mut inputs = vec![
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT { dx: normalized_x, dy: normalized_y, dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ..Default::default() },
                },
            },
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: MOUSEEVENTF_LEFTDOWN, ..Default::default() } },
            },
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: MOUSEEVENTF_LEFTUP, ..Default::default() } },
            },
        ];
        if double {
            inputs.push(inputs[1]);
            inputs.push(inputs[2]);
        }
        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        if sent != inputs.len() as u32 {
            anyhow::bail!("SendInput injected {sent} of {} mouse events", inputs.len());
        }
    }
    Ok(())
}

fn send_select_all() -> Result<()> {
    let mut inputs = Vec::new();
    for (key, flags) in [
        (VK_CONTROL, KEYBD_EVENT_FLAGS(0)),
        (VIRTUAL_KEY(b'A' as u16), KEYBD_EVENT_FLAGS(0)),
        (VIRTUAL_KEY(b'A' as u16), KEYEVENTF_KEYUP),
        (VK_CONTROL, KEYEVENTF_KEYUP),
    ] {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key, dwFlags: flags, ..Default::default() } },
        });
    }
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != inputs.len() as u32 {
        anyhow::bail!("SendInput injected {sent} of {} select-all events", inputs.len());
    }
    Ok(())
}

fn key_to_virtual_key(key: &str) -> Result<VIRTUAL_KEY> {
    let normalized = key.to_ascii_lowercase();
    let code = match normalized.as_str() {
        "control" | "ctrl" => VK_CONTROL,
        "alt" => VK_MENU,
        "shift" => VK_SHIFT,
        "enter" | "return" => VK_RETURN,
        "tab" => VK_TAB,
        "escape" | "esc" => VK_ESCAPE,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "home" => VK_HOME,
        "end" => VK_END,
        "delete" => VK_DELETE,
        "backspace" => VK_BACK,
        "space" => VK_SPACE,
        _ => {
            let mut chars = key.chars();
            let Some(first) = chars.next() else { anyhow::bail!("key is empty") };
            if chars.next().is_some() || !first.is_ascii_alphanumeric() {
                anyhow::bail!("unsupported key: {key}");
            }
            VIRTUAL_KEY(first.to_ascii_uppercase() as u16)
        }
    };
    Ok(code)
}

fn send_key_sequence(value: &str) -> Result<()> {
    let keys: Vec<&str> = value.split('+').map(str::trim).filter(|key| !key.is_empty()).collect();
    if keys.is_empty() {
        anyhow::bail!("key action requires a key");
    }
    let mut inputs = Vec::new();
    for key in &keys {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key_to_virtual_key(key)?, dwFlags: KEYBD_EVENT_FLAGS(0), ..Default::default() } },
        });
    }
    for key in keys.into_iter().rev() {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key_to_virtual_key(key)?, dwFlags: KEYEVENTF_KEYUP, ..Default::default() } },
        });
    }
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != inputs.len() as u32 {
        anyhow::bail!("SendInput injected {sent} of {} key events", inputs.len());
    }
    Ok(())
}

fn send_mouse_wheel(x: i32, y: i32, delta_x: i32, delta_y: i32) -> Result<()> {
    send_mouse_move(x, y)?;
    let mut inputs = Vec::new();
    if delta_y != 0 {
        inputs.push(INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 { mi: MOUSEINPUT { mouseData: -delta_y as u32, dwFlags: MOUSEEVENTF_WHEEL, ..Default::default() } },
        });
    }
    if delta_x != 0 {
        inputs.push(INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 { mi: MOUSEINPUT { mouseData: delta_x as u32, dwFlags: MOUSEEVENTF_HWHEEL, ..Default::default() } },
        });
    }
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != inputs.len() as u32 {
        anyhow::bail!("SendInput injected {sent} of {} wheel events", inputs.len());
    }
    Ok(())
}

fn send_mouse_move(x: i32, y: i32) -> Result<()> {
    unsafe {
        let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2);
        let normalized_x = (((x - left) as i64 * 65535) / (width - 1) as i64).clamp(0, 65535) as i32;
        let normalized_y = (((y - top) as i64 * 65535) / (height - 1) as i64).clamp(0, 65535) as i32;
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT { dx: normalized_x, dy: normalized_y, dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ..Default::default() },
            },
        };
        if SendInput(&[input], std::mem::size_of::<INPUT>() as i32) != 1 {
            anyhow::bail!("SendInput could not move the pointer");
        }
    }
    Ok(())
}

fn send_unicode_text(text: &str) -> Result<()> {
    let mut inputs = Vec::new();
    for code_unit in text.encode_utf16() {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: code_unit, dwFlags: KEYEVENTF_UNICODE, ..Default::default() } },
        });
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: code_unit, dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, ..Default::default() } },
        });
    }
    if !inputs.is_empty() {
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent != inputs.len() as u32 {
            anyhow::bail!("SendInput injected {sent} of {} keyboard events", inputs.len());
        }
    }
    Ok(())
}
