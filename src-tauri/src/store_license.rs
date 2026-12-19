use serde::Serialize;

pub const MS_STORE_PRODUCT_ID: &str = "9NTMS5G47HLQ";
const WINDOWS_EPOCH_OFFSET_SECS: i64 = 11_644_473_600;
const TICKS_PER_SECOND: i64 = 10_000_000;
const TICKS_PER_DAY: i64 = 86_400 * TICKS_PER_SECOND;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreLicenseStatus {
    pub is_store_build: bool,
    pub status: String, // "full" | "trial" | "expired" | "unverified"
    pub is_trial: bool,
    pub is_active: bool,
    pub days_remaining: Option<i64>,
}

pub fn calc_days_remaining(expiration_ticks: i64, now_ticks: i64) -> i64 {
    let diff = expiration_ticks - now_ticks;
    if diff <= 0 {
        return 0;
    }
    (diff + TICKS_PER_DAY - 1) / TICKS_PER_DAY
}

fn now_filetime_ticks() -> i64 {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    (secs + WINDOWS_EPOCH_OFFSET_SECS) * TICKS_PER_SECOND
}

#[cfg(all(target_os = "windows", feature = "msstore"))]
fn unverified_status() -> StoreLicenseStatus {
    StoreLicenseStatus {
        is_store_build: true,
        status: "unverified".into(),
        is_trial: false,
        is_active: true,
        days_remaining: None,
    }
}

#[cfg(all(target_os = "windows", feature = "msstore"))]
fn init_store_context_for_hwnd(
    hwnd: isize,
) -> windows::core::Result<windows::Services::Store::StoreContext> {
    use windows::core::Interface;
    use windows::Services::Store::StoreContext;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_SINGLETHREADED};
    use windows::Win32::UI::Shell::IInitializeWithWindow;

    unsafe {
        let _ = RoInitialize(RO_INIT_SINGLETHREADED);
    }
    let ctx = StoreContext::GetDefault()?;
    let init: IInitializeWithWindow = ctx.cast()?;
    unsafe {
        init.Initialize(HWND(hwnd as *mut core::ffi::c_void))?;
    }
    Ok(ctx)
}

#[cfg(all(target_os = "windows", feature = "msstore"))]
pub async fn query_store_license(window: tauri::WebviewWindow) -> StoreLicenseStatus {
    use tokio::sync::oneshot;

    let Ok(hwnd) = window.hwnd().map(|h| h.0 as isize) else {
        return unverified_status();
    };

    let (tx, rx) = oneshot::channel();
    if window
        .run_on_main_thread(move || {
            let op = init_store_context_for_hwnd(hwnd).and_then(|ctx| ctx.GetAppLicenseAsync());
            let _ = tx.send(op);
        })
        .is_err()
    {
        return unverified_status();
    }

    let Ok(Ok(op)) = rx.await else {
        return unverified_status();
    };
    let Ok(license) = op.await else {
        return unverified_status();
    };

    let Ok(is_active) = license.IsActive() else {
        return unverified_status();
    };
    let Ok(is_trial) = license.IsTrial() else {
        return unverified_status();
    };

    let days_remaining = if is_trial {
        license
            .ExpirationDate()
            .ok()
            .map(|dt| calc_days_remaining(dt.UniversalTime, now_filetime_ticks()))
    } else {
        None
    };

    let status = if !is_active {
        "expired"
    } else if is_trial {
        "trial"
    } else {
        "full"
    };

    StoreLicenseStatus {
        is_store_build: true,
        status: status.into(),
        is_trial,
        is_active,
        days_remaining,
    }
}

#[cfg(not(all(target_os = "windows", feature = "msstore")))]
pub async fn query_store_license(_window: tauri::WebviewWindow) -> StoreLicenseStatus {
    let _ = now_filetime_ticks();
    StoreLicenseStatus {
        is_store_build: false,
        status: "full".into(),
        is_trial: false,
        is_active: true,
        days_remaining: None,
    }
}

#[cfg(all(target_os = "windows", feature = "msstore"))]
pub async fn purchase_store_license(window: tauri::WebviewWindow) -> Result<String, String> {
    use tokio::sync::oneshot;
    use windows::core::HSTRING;
    use windows::Services::Store::StorePurchaseStatus;

    let hwnd = window
        .hwnd()
        .map(|h| h.0 as isize)
        .map_err(|_| "Missing window handle for Microsoft Store dialog.".to_string())?;

    let (tx, rx) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            let op = init_store_context_for_hwnd(hwnd).and_then(|ctx| {
                ctx.RequestPurchaseAsync(&HSTRING::from(MS_STORE_PRODUCT_ID))
            });
            let _ = tx.send(op);
        })
        .map_err(|e| format!("Could not dispatch Microsoft Store dialog: {e}"))?;

    let op = rx
        .await
        .map_err(|_| "Microsoft Store purchase dialog did not start.".to_string())?
        .map_err(|e| format!("Microsoft Store unavailable: {e}"))?;

    let result = op
        .await
        .map_err(|e| format!("Microsoft Store purchase failed: {e}"))?;

    let status = result.Status().map_err(|e| e.to_string())?;
    match status {
        StorePurchaseStatus::Succeeded => Ok("purchased".into()),
        StorePurchaseStatus::AlreadyPurchased => Ok("already_owned".into()),
        StorePurchaseStatus::NotPurchased => Ok("cancelled".into()),
        _ => {
            if let Ok(ext) = result.ExtendedError() {
                if ext.is_err() {
                    return Err(format!("Microsoft Store purchase did not complete ({ext:?})."));
                }
            }
            Err("Microsoft Store could not complete purchase.".into())
        }
    }
}

#[cfg(not(all(target_os = "windows", feature = "msstore")))]
pub async fn purchase_store_license(_window: tauri::WebviewWindow) -> Result<String, String> {
    Err("Microsoft Store purchase is only available in the MS Store build.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_remaining_trial_days_cleanly() {
        let now = 100 * TICKS_PER_DAY;
        assert_eq!(calc_days_remaining(now - 1, now), 0);
        assert_eq!(calc_days_remaining(now, now), 0);
        assert_eq!(calc_days_remaining(now + TICKS_PER_SECOND, now), 1);
        assert_eq!(calc_days_remaining(now + 7 * TICKS_PER_DAY, now), 7);
    }
}
