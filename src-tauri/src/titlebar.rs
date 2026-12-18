#[tauri::command]
pub async fn align_native_titlebar(window: tauri::WebviewWindow) -> Result<Option<f64>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSView, NSWindow, NSWindowButton, NSWindowStyleMask};

        // The 49-point editor header includes a one-point bottom border.
        const HEADER_CENTER_Y: f64 = 24.0;

        let (sender, receiver) = tokio::sync::oneshot::channel();
        // with_webview runs on the main thread, where AppKit views can be repositioned.
        window
            .with_webview(move |webview| {
                let right_edge = (|| {
                    let native = unsafe { &*webview.ns_window().cast::<NSWindow>() };
                    let view = unsafe { &*webview.inner().cast::<NSView>() };
                    if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
                        return None;
                    }

                    let bounds = view.bounds();
                    let target_y = if view.isFlipped() {
                        bounds.origin.y + HEADER_CENTER_Y
                    } else {
                        bounds.origin.y + bounds.size.height - HEADER_CENTER_Y
                    };
                    #[cfg(debug_assertions)]
                    let mut centers = Vec::with_capacity(3);
                    #[cfg(debug_assertions)]
                    let mut initial_centers = Vec::with_capacity(3);
                    let mut controls_right = 0.0_f64;
                    for kind in [
                        NSWindowButton::CloseButton,
                        NSWindowButton::MiniaturizeButton,
                        NSWindowButton::ZoomButton,
                    ] {
                        let button = native.standardWindowButton(kind)?;
                        let parent = unsafe { button.superview() }?;
                        let rect = button.convertRect_toView(button.bounds(), Some(view));
                        if rect.size.height <= 0.0 || rect.size.width <= 0.0 {
                            return None;
                        }

                        #[cfg(debug_assertions)]
                        {
                            let distance = rect.origin.y + rect.size.height / 2.0 - target_y;
                            initial_centers.push(HEADER_CENTER_Y + if view.isFlipped() {
                                distance
                            } else {
                                -distance
                            });
                        }

                        // AppKit may restore the default titlebar geometry when the
                        // window is moved, resized, or activated. Align the real buttons
                        // to the editor's fixed center using the superview's coordinates.
                        let mut target = rect.origin;
                        target.x += rect.size.width / 2.0;
                        target.y = target_y;
                        let target = view.convertPoint_toView(target, Some(&parent));
                        let frame = button.frame();
                        let mut origin = frame.origin;
                        origin.y = target.y - frame.size.height / 2.0;
                        if (origin.y - frame.origin.y).abs() > 0.25 {
                            button.setFrameOrigin(origin);
                        }

                        let rect = button.convertRect_toView(button.bounds(), Some(view));
                        #[cfg(debug_assertions)]
                        {
                            let distance = rect.origin.y + rect.size.height / 2.0 - target_y;
                            centers.push(HEADER_CENTER_Y + if view.isFlipped() {
                                distance
                            } else {
                                -distance
                            });
                        }
                        controls_right =
                            controls_right.max(rect.origin.x + rect.size.width - bounds.origin.x);
                    }
                    #[cfg(debug_assertions)]
                    eprintln!(
                        "Rhythm titlebar: button centers {initial_centers:?} -> {centers:?}; right={controls_right}"
                    );
                    controls_right.is_finite().then_some(controls_right)
                })();
                let _ = sender.send(right_edge);
            })
            .map_err(|error| error.to_string())?;
        receiver.await.map_err(|error| error.to_string())
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(None)
    }
}
