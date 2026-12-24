pub fn watch(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    macos::watch(app.clone());
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        ffi::c_void,
        mem::size_of,
        ptr::{null, null_mut},
    };
    use tauri::Emitter;
    use tokio::sync::Notify;

    const SYSTEM_OBJECT: u32 = 1;
    const GLOBAL: u32 = u32::from_be_bytes(*b"glob");
    const OUTPUT: u32 = u32::from_be_bytes(*b"outp");
    const DEFAULT_OUTPUT: PropertyAddress = PropertyAddress::new(*b"dOut", GLOBAL);
    const DEVICE_PROPERTIES: [PropertyAddress; 5] = [
        PropertyAddress::new(*b"ssrc", OUTPUT), // Data source (e.g. speakers or wired headphones).
        PropertyAddress::new(*b"jack", OUTPUT), // Jack connection on the same device.
        PropertyAddress::new(*b"slay", OUTPUT), // Output stream/channel configuration.
        PropertyAddress::new(*b"nsrt", GLOBAL), // Nominal sample rate.
        PropertyAddress::new(*b"livn", GLOBAL), // Device availability.
    ];
    static CHANGED: Notify = Notify::const_new();

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    impl PropertyAddress {
        const fn new(selector: [u8; 4], scope: u32) -> Self {
            Self {
                selector: u32::from_be_bytes(selector),
                scope,
                element: 0, // kAudioObjectPropertyElementMain
            }
        }
    }

    type PropertyListener = extern "C" fn(u32, u32, *const PropertyAddress, *mut c_void) -> i32;

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectHasProperty(object: u32, address: *const PropertyAddress) -> u8;
        fn AudioObjectGetPropertyData(
            object: u32,
            address: *const PropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            size: *mut u32,
            data: *mut c_void,
        ) -> i32;
        fn AudioObjectAddPropertyListener(
            object: u32,
            address: *const PropertyAddress,
            listener: PropertyListener,
            client_data: *mut c_void,
        ) -> i32;
        fn AudioObjectRemovePropertyListener(
            object: u32,
            address: *const PropertyAddress,
            listener: PropertyListener,
            client_data: *mut c_void,
        ) -> i32;
    }

    extern "C" fn property_changed(
        _object: u32,
        _count: u32,
        _addresses: *const PropertyAddress,
        _client_data: *mut c_void,
    ) -> i32 {
        // Leave Core Audio's callback thread immediately; the Tauri task emits the event.
        CHANGED.notify_one();
        0
    }

    struct Listener {
        object: u32,
        address: PropertyAddress,
    }

    impl Listener {
        fn register(object: u32, address: PropertyAddress) -> Option<Self> {
            let status = unsafe {
                if AudioObjectHasProperty(object, &address) == 0 {
                    return None;
                }
                AudioObjectAddPropertyListener(object, &address, property_changed, null_mut())
            };
            (status == 0).then(|| Self { object, address })
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            unsafe {
                AudioObjectRemovePropertyListener(
                    self.object,
                    &self.address,
                    property_changed,
                    null_mut(),
                );
            }
        }
    }

    fn default_device() -> Option<u32> {
        let mut device = 0u32;
        let mut size = size_of::<u32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                SYSTEM_OBJECT,
                &DEFAULT_OUTPUT,
                0,
                null(),
                &mut size,
                (&mut device as *mut u32).cast(),
            )
        };
        (status == 0 && size as usize == size_of::<u32>() && device != 0).then_some(device)
    }

    fn device_listeners(device: Option<u32>) -> Vec<Listener> {
        device
            .into_iter()
            .flat_map(|id| {
                DEVICE_PROPERTIES
                    .into_iter()
                    .filter_map(move |address| Listener::register(id, address))
            })
            .collect()
    }

    pub(super) fn watch(app: tauri::AppHandle) {
        tauri::async_runtime::spawn(async move {
            let Some(_system_listener) = Listener::register(SYSTEM_OBJECT, DEFAULT_OUTPUT) else {
                eprintln!("Rhythm: Core Audio output change listener is unavailable");
                return;
            };
            let mut device = default_device();
            let mut listeners = device_listeners(device);
            loop {
                CHANGED.notified().await;
                let current = default_device();
                if current != device {
                    listeners.clear();
                    device = current;
                    listeners = device_listeners(device);
                }
                let _ = app.emit("audio-output-changed", ());
            }
        });
    }
}
