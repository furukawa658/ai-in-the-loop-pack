#![allow(non_upper_case_globals)]

use crate::model::{Rect, UiElement};
use anyhow::{Context, Result};
use serde::Serialize;
use std::collections::HashMap;
use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetForegroundWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible};

#[derive(Debug, Clone, Serialize)]
pub struct WindowInfo {
    pub title: String,
    pub process: Option<String>,
    pub rect: Rect,
    pub focused: bool,
}

pub struct WindowScan {
    pub hwnd: HWND,
    pub title: String,
    pub window_rect: Rect,
    pub elements: Vec<UiElement>,
    pub handles: HashMap<usize, IUIAutomationElement>,
    pub ocr_regions: Vec<Rect>,
}

pub struct UiaScanner {
    automation: IUIAutomation,
    cache_request: IUIAutomationCacheRequest,
}

impl UiaScanner {
    pub fn new() -> Result<Self> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .context("failed to create IUIAutomation")?;
            let cache_request = automation.CreateCacheRequest()?;
            cache_request.AddProperty(UIA_NamePropertyId)?;
            cache_request.AddProperty(UIA_ControlTypePropertyId)?;
            cache_request.AddProperty(UIA_BoundingRectanglePropertyId)?;
            cache_request.AddProperty(UIA_IsEnabledPropertyId)?;
            cache_request.AddProperty(UIA_HasKeyboardFocusPropertyId)?;
            cache_request.AddProperty(UIA_IsOffscreenPropertyId)?;
            cache_request.AddProperty(UIA_ValueValuePropertyId)?;
            cache_request.SetTreeScope(TreeScope_Subtree)?;
            cache_request.SetTreeFilter(&automation.ControlViewCondition()?)?;
            Ok(Self { automation, cache_request })
        }
    }

    pub fn scan(&self, title: Option<&str>, process: Option<&str>) -> Result<WindowScan> {
        let hwnd = resolve_target_hwnd(title, process)?;
        unsafe {
            let title_buffer = &mut [0u16; 512];
            let title_length = GetWindowTextW(hwnd, title_buffer);
            let window_title = String::from_utf16_lossy(&title_buffer[..title_length as usize]);
            let root = self.automation.ElementFromHandleBuildCache(hwnd, &self.cache_request)?;
            let mut native_rect = windows::Win32::Foundation::RECT::default();
            GetWindowRect(hwnd, &mut native_rect)?;
            let window_rect = Rect {
                x: native_rect.left,
                y: native_rect.top,
                w: (native_rect.right - native_rect.left).max(0),
                h: (native_rect.bottom - native_rect.top).max(0),
            };
            let mut scan = WindowScan {
                hwnd,
                title: window_title,
                window_rect,
                elements: Vec::new(),
                handles: HashMap::new(),
                ocr_regions: Vec::new(),
            };
            self.walk(&root, &mut scan, &mut 1)?;
            Ok(scan)
        }
    }

    unsafe fn walk(&self, element: &IUIAutomationElement, scan: &mut WindowScan, next_id: &mut usize) -> Result<()> {
        if element.CachedIsOffscreen()?.as_bool() {
            return Ok(());
        }
        let cached = element.CachedBoundingRectangle()?;
        let absolute = Rect {
            x: cached.left,
            y: cached.top,
            w: (cached.right - cached.left).max(0),
            h: (cached.bottom - cached.top).max(0),
        };
        if absolute.w <= 2 || absolute.h <= 2 {
            return Ok(());
        }
        let control_type = element.CachedControlType()?;
        let name = element.CachedName()?.to_string().trim().to_string();
        let (role, interactive, canvas_like) = classify(control_type);
        let rect = Rect {
            x: absolute.x - scan.window_rect.x,
            y: absolute.y - scan.window_rect.y,
            w: absolute.w,
            h: absolute.h,
        };
        let outside = rect.x + rect.w < 0 || rect.y + rect.h < 0 || rect.x > scan.window_rect.w || rect.y > scan.window_rect.h;
        if !outside {
            if interactive || (role == "Text" && !name.is_empty()) {
                let id = *next_id;
                *next_id += 1;
                let value = if control_type == UIA_EditControlTypeId || control_type == UIA_ComboBoxControlTypeId {
                    element.GetCachedPropertyValue(UIA_ValueValuePropertyId).ok().map(|value| value.to_string()).filter(|value| !value.is_empty())
                } else {
                    None
                };
                let item = UiElement {
                    id,
                    fp: UiElement::compute_fingerprint(role, &name, &rect),
                    role: role.to_string(),
                    name,
                    value,
                    rect,
                    enabled: element.CachedIsEnabled()?.as_bool(),
                    focused: element.CachedHasKeyboardFocus()?.as_bool(),
                    source: "uia".to_string(),
                };
                scan.elements.push(item);
                scan.handles.insert(id, element.clone());
            } else if canvas_like && name.is_empty() && rect.w >= 40 && rect.h >= 20 {
                scan.ocr_regions.push(rect);
            }
        }
        let children = element.GetCachedChildren()?;
        for index in 0..children.Length()? {
            if let Ok(child) = children.GetElement(index) {
                let _ = self.walk(&child, scan, next_id);
            }
        }
        Ok(())
    }
}

fn classify(control_type: UIA_CONTROLTYPE_ID) -> (&'static str, bool, bool) {
    match control_type {
        UIA_ButtonControlTypeId => ("Button", true, false),
        UIA_EditControlTypeId => ("Input", true, false),
        UIA_CheckBoxControlTypeId => ("Checkbox", true, false),
        UIA_RadioButtonControlTypeId => ("Radio", true, false),
        UIA_ComboBoxControlTypeId => ("Select", true, false),
        UIA_HyperlinkControlTypeId => ("Link", true, false),
        UIA_MenuItemControlTypeId => ("MenuItem", true, false),
        UIA_TabItemControlTypeId => ("Tab", true, false),
        UIA_ListItemControlTypeId => ("ListItem", true, false),
        UIA_TreeItemControlTypeId => ("TreeItem", true, false),
        UIA_SliderControlTypeId => ("Slider", true, false),
        UIA_TextControlTypeId | UIA_HeaderItemControlTypeId => ("Text", false, false),
        UIA_DocumentControlTypeId | UIA_CustomControlTypeId | UIA_PaneControlTypeId => ("Canvas", false, true),
        _ => ("Other", false, false),
    }
}

struct WindowQuery {
    title: Option<String>,
    process: Option<String>,
    found: Option<HWND>,
}

unsafe extern "system" fn enumerate(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
        return BOOL(1);
    }
    let query = &mut *(lparam.0 as *mut WindowQuery);
    let title_buffer = &mut [0u16; 512];
    let length = GetWindowTextW(hwnd, title_buffer);
    let title = String::from_utf16_lossy(&title_buffer[..length as usize]);
    let title_matches = query.title.as_ref().map(|value| title.to_lowercase().contains(&value.to_lowercase())).unwrap_or(true);
    let process_matches = if let Some(expected) = &query.process {
        let mut process_id = 0u32;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut process_id));
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id) else { return BOOL(1) };
        let mut path_buffer = [0u16; 1024];
        let mut size = path_buffer.len() as u32;
        let success = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(path_buffer.as_mut_ptr()),
            &mut size,
        ).is_ok();
        let _ = windows::Win32::Foundation::CloseHandle(process);
        success && String::from_utf16_lossy(&path_buffer[..size as usize]).to_lowercase().contains(&expected.to_lowercase())
    } else {
        true
    };
    if !title.is_empty() && title_matches && process_matches {
        query.found = Some(hwnd);
        return BOOL(0);
    }
    BOOL(1)
}

struct WindowListQuery {
    foreground: HWND,
    windows: Vec<WindowInfo>,
}

unsafe extern "system" fn enumerate_list(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
        return BOOL(1);
    }
    let query = &mut *(lparam.0 as *mut WindowListQuery);
    let title_buffer = &mut [0u16; 512];
    let title_length = GetWindowTextW(hwnd, title_buffer);
    let title = String::from_utf16_lossy(&title_buffer[..title_length as usize]);
    if title.trim().is_empty() {
        return BOOL(1);
    }
    let mut process_id = 0u32;
    let _ = GetWindowThreadProcessId(hwnd, Some(&mut process_id));
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id)
        .ok()
        .and_then(|process| {
            let mut path_buffer = [0u16; 1024];
            let mut size = path_buffer.len() as u32;
            let result = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(path_buffer.as_mut_ptr()),
                &mut size,
            );
            let _ = windows::Win32::Foundation::CloseHandle(process);
            result.ok().map(|_| String::from_utf16_lossy(&path_buffer[..size as usize]).to_string())
        });
    let mut rect = windows::Win32::Foundation::RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return BOOL(1);
    }
    query.windows.push(WindowInfo {
        title,
        process,
        rect: Rect { x: rect.left, y: rect.top, w: (rect.right - rect.left).max(0), h: (rect.bottom - rect.top).max(0) },
        focused: hwnd == query.foreground,
    });
    BOOL(1)
}

pub fn list_windows() -> Result<Vec<WindowInfo>> {
    let mut query = WindowListQuery { foreground: unsafe { GetForegroundWindow() }, windows: Vec::new() };
    unsafe {
        let _ = EnumWindows(Some(enumerate_list), LPARAM(&mut query as *mut _ as isize));
    }
    query.windows.sort_by(|left, right| left.title.to_lowercase().cmp(&right.title.to_lowercase()));
    Ok(query.windows)
}

pub fn resolve_target_hwnd(title: Option<&str>, process: Option<&str>) -> Result<HWND> {
    if title.is_none() && process.is_none() {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            anyhow::bail!("no foreground window found");
        }
        return Ok(hwnd);
    }
    let mut query = WindowQuery { title: title.map(str::to_string), process: process.map(str::to_string), found: None };
    unsafe {
        let _ = EnumWindows(Some(enumerate), LPARAM(&mut query as *mut _ as isize));
    }
    query.found.context("target window was not found")
}
