use crate::model::{Rect, UiElement};
use anyhow::{Context, Result};
use std::thread;
use std::time::Duration;
use windows::core::BSTR;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

#[derive(Debug, Clone)]
pub enum ActionKind {
    Click,
    DoubleClick,
    Type(String),
    Focus,
}

pub struct ActionReport {
    pub method: &'static str,
    pub target: String,
}

pub fn execute_action(target: &UiElement, handle: Option<&IUIAutomationElement>, window: &Rect, action: ActionKind) -> Result<ActionReport> {
    let summary = format!("[{}] {} \"{}\"", target.id, target.role, target.name);
    if let Some(element) = handle {
        unsafe {
            if let Ok(pattern) = element.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId) {
                let _ = pattern.ScrollIntoView();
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
                ActionKind::DoubleClick => {}
            }
        }
    }

    let x = window.x + target.rect.x + target.rect.w / 2;
    let y = window.y + target.rect.y + target.rect.h / 2;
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
            send_unicode_text(&text)?;
            Ok(ActionReport { method: "win32:SendInput(type)", target: summary })
        }
    }
}

fn send_mouse_click(x: i32, y: i32, double: bool) -> Result<()> {
    unsafe {
        let width = GetSystemMetrics(SM_CXSCREEN).max(1);
        let height = GetSystemMetrics(SM_CYSCREEN).max(1);
        let normalized_x = ((x as i64 * 65535) / width as i64) as i32;
        let normalized_y = ((y as i64 * 65535) / height as i64) as i32;
        let mut inputs = vec![
            INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT { dx: normalized_x, dy: normalized_y, dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, ..Default::default() },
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
