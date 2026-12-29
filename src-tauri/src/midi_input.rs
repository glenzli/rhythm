use serde::Serialize;
use std::sync::Mutex;
use tauri::{ipc::Channel, State};
use tokio::sync::mpsc;

#[derive(Serialize)]
pub struct Device {
    id: u32,
    name: String,
}

#[derive(Clone, Copy, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum InputEvent {
    Midi {
        time_ms: f64,
        group: u8,
        status: u8,
        data1: u8,
        data2: u8,
    },
    Stop {
        time_ms: f64,
    },
    Interrupted {
        time_ms: f64,
    },
}

struct Session {
    id: String,
    sender: mpsc::Sender<InputEvent>,
    _port: platform::Port,
}

#[derive(Default)]
pub struct Input(Mutex<Option<Session>>);

#[tauri::command]
pub fn midi_devices() -> Result<Vec<Device>, String> {
    platform::devices()
}

#[tauri::command]
pub fn midi_connect(
    input: State<'_, Input>,
    device: u32,
    session: String,
    events: Channel<InputEvent>,
) -> Result<(), String> {
    let mut active = input.0.lock().map_err(|_| "MIDI input unavailable")?;
    let (sender, receiver) = mpsc::channel(1024);
    let port = platform::Port::connect(device, sender.clone(), receiver, events)?;
    *active = Some(Session {
        id: session,
        sender,
        _port: port,
    });
    Ok(())
}

#[tauri::command]
pub fn midi_disconnect(input: State<'_, Input>, session: String) {
    if let Ok(mut active) = input.0.lock() {
        if active.as_ref().is_some_and(|current| current.id == session) {
            *active = None;
        }
    }
}

#[tauri::command]
pub async fn midi_mark_stop(input: State<'_, Input>, session: String) -> Result<(), String> {
    let sender = input
        .0
        .lock()
        .map_err(|_| "MIDI input unavailable")?
        .as_ref()
        .filter(|current| current.id == session)
        .map(|current| current.sender.clone())
        .ok_or("MIDI input disconnected")?;
    // Use the same ordered channel as incoming keys and pedals, so the UI sees
    // events already queued before this boundary before it finalizes the take.
    sender
        .send(InputEvent::Stop {
            time_ms: platform::now_ms(),
        })
        .await
        .map_err(|_| "MIDI input disconnected".into())
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use block2::{Block, RcBlock};
    use std::{
        ffi::{c_char, c_void, CStr},
        ptr,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
    };

    type CfString = *const c_void;
    type ReceiveBlock = Block<dyn Fn(*const c_void, *mut c_void)>;

    const UTF8: u32 = 0x0800_0100;
    const MIDI_1_0: u32 = 1;

    #[repr(C)]
    struct EventList {
        protocol: u32,
        packet_count: u32,
    }

    #[link(name = "CoreMIDI", kind = "framework")]
    extern "C" {
        static kMIDIPropertyDisplayName: CfString;
        static kMIDIPropertyOffline: CfString;
        fn MIDIGetNumberOfSources() -> usize;
        fn MIDIGetSource(index: usize) -> u32;
        fn MIDIObjectGetStringProperty(object: u32, key: CfString, value: *mut CfString) -> i32;
        fn MIDIObjectGetIntegerProperty(object: u32, key: CfString, value: *mut i32) -> i32;
        fn MIDIClientCreate(
            name: CfString,
            notify: Option<extern "C" fn(*const c_void, *mut c_void)>,
            context: *mut c_void,
            client: *mut u32,
        ) -> i32;
        fn MIDIClientDispose(client: u32) -> i32;
        fn MIDIInputPortCreateWithProtocol(
            client: u32,
            name: CfString,
            protocol: u32,
            port: *mut u32,
            block: *const ReceiveBlock,
        ) -> i32;
        fn MIDIPortConnectSource(port: u32, source: u32, context: *mut c_void) -> i32;
        fn MIDIPortDispose(port: u32) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            allocator: *const c_void,
            text: *const c_char,
            encoding: u32,
        ) -> CfString;
        fn CFStringGetCString(
            string: CfString,
            buffer: *mut c_char,
            size: isize,
            encoding: u32,
        ) -> u8;
        fn CFRelease(object: *const c_void);
    }

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioGetCurrentHostTime() -> u64;
        fn AudioConvertHostTimeToNanos(timestamp: u64) -> u64;
    }

    fn host_ms(timestamp: u64) -> f64 {
        unsafe { AudioConvertHostTimeToNanos(timestamp) as f64 / 1e6 }
    }
    pub fn now_ms() -> f64 {
        host_ms(unsafe { AudioGetCurrentHostTime() })
    }

    fn check(status: i32) -> Result<(), String> {
        if status == 0 {
            Ok(())
        } else {
            Err(format!("CoreMIDI ({status})"))
        }
    }

    fn endpoints() -> impl Iterator<Item = u32> {
        (0..unsafe { MIDIGetNumberOfSources() })
            .map(|index| unsafe { MIDIGetSource(index) })
            .filter(|&endpoint| {
                if endpoint == 0 {
                    return false;
                }
                let mut offline = 0;
                unsafe {
                    MIDIObjectGetIntegerProperty(endpoint, kMIDIPropertyOffline, &mut offline)
                };
                offline == 0
            })
    }

    fn device_name(id: u32) -> Option<String> {
        unsafe {
            let mut name = ptr::null();
            if MIDIObjectGetStringProperty(id, kMIDIPropertyDisplayName, &mut name) != 0
                || name.is_null()
            {
                return None;
            }
            let mut buffer = [0 as c_char; 1024];
            let copied = CFStringGetCString(name, buffer.as_mut_ptr(), buffer.len() as isize, UTF8);
            CFRelease(name);
            if copied == 0 {
                return None;
            }
            Some(
                CStr::from_ptr(buffer.as_ptr())
                    .to_string_lossy()
                    .into_owned(),
            )
        }
    }

    pub fn devices() -> Result<Vec<Device>, String> {
        Ok(endpoints()
            .map(|id| Device {
                id,
                name: device_name(id)
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| format!("MIDI {id}")),
            })
            .collect())
    }

    pub struct Port {
        client: u32,
        port: u32,
        relay: Option<tauri::async_runtime::JoinHandle<()>>,
    }

    impl Port {
        pub fn connect(
            device: u32,
            sender: mpsc::Sender<InputEvent>,
            mut receiver: mpsc::Receiver<InputEvent>,
            events: Channel<InputEvent>,
        ) -> Result<Self, String> {
            if !endpoints().any(|id| id == device) {
                return Err("MIDI input disconnected".into());
            }
            let mut connection = Self {
                client: 0,
                port: 0,
                relay: None,
            };
            let lost_events = Arc::new(AtomicBool::new(false));
            let overflow = lost_events.clone();
            let block = RcBlock::new(move |list: *const c_void, _: *mut c_void| {
                if !list.is_null() {
                    // The packet memory belongs to CoreMIDI and is valid for this callback.
                    unsafe {
                        read_events(list.cast(), |event| {
                            if sender.try_send(event).is_err() {
                                overflow.store(true, Ordering::Release);
                            }
                        });
                    }
                }
            });
            unsafe {
                let name = CFStringCreateWithCString(ptr::null(), c"Rhythm MIDI".as_ptr(), UTF8);
                if name.is_null() {
                    return Err("CoreMIDI name could not be allocated".into());
                }
                let result = check(MIDIClientCreate(
                    name,
                    None,
                    ptr::null_mut(),
                    &mut connection.client,
                ))
                .and_then(|()| {
                    check(MIDIInputPortCreateWithProtocol(
                        connection.client,
                        name,
                        MIDI_1_0,
                        &mut connection.port,
                        RcBlock::as_ptr(&block),
                    ))
                });
                CFRelease(name);
                result?;
                check(MIDIPortConnectSource(
                    connection.port,
                    device,
                    ptr::null_mut(),
                ))?;
            }
            // Keep WebView IPC and serialization off CoreMIDI's receive thread.
            connection.relay = Some(tauri::async_runtime::spawn(async move {
                while let Some(event) = receiver.recv().await {
                    if lost_events.swap(false, Ordering::AcqRel)
                        && events
                            .send(InputEvent::Interrupted { time_ms: now_ms() })
                            .is_err()
                    {
                        break;
                    }
                    if events.send(event).is_err() {
                        break;
                    }
                }
            }));
            Ok(connection)
        }
    }

    impl Drop for Port {
        fn drop(&mut self) {
            if let Some(relay) = self.relay.take() {
                relay.abort();
            }
            unsafe {
                if self.port != 0 {
                    MIDIPortDispose(self.port);
                }
                if self.client != 0 {
                    MIDIClientDispose(self.client);
                }
            }
        }
    }

    fn read_words(words: &[u32], time_ms: f64, mut receive: impl FnMut(InputEvent)) {
        // UMP sizes in 32-bit words by message type. Skip system, MIDI 2 and SysEx.
        const WORD_COUNTS: [usize; 16] = [1, 1, 1, 2, 2, 4, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4];
        let mut index = 0;
        while let Some(&word) = words.get(index) {
            let ty = (word >> 28) as usize;
            index += WORD_COUNTS[ty];
            if ty != 2 {
                continue;
            }
            let status = (word >> 16) as u8;
            let data1 = ((word >> 8) as u8) & 127;
            let data2 = (word as u8) & 127;
            if matches!(status >> 4, 8 | 9)
                || (status >> 4 == 11 && matches!(data1, 64 | 120 | 121 | 123))
            {
                receive(InputEvent::Midi {
                    time_ms,
                    group: ((word >> 24) as u8) & 15,
                    status,
                    data1,
                    data2,
                });
            }
        }
    }

    unsafe fn read_events(list: *const EventList, mut receive: impl FnMut(InputEvent)) {
        // The SDK packs each variable-length packet to four-byte alignment.
        // Its header is an eight-byte host timestamp and a four-byte word count.
        let mut packet = list.add(1).cast::<u8>();
        for _ in 0..(*list).packet_count {
            let timestamp = ptr::read_unaligned(packet.cast::<u64>());
            let count = ptr::read_unaligned(packet.add(8).cast::<u32>()) as usize;
            let words = packet.add(12).cast::<u32>();
            let time_ms = if timestamp == 0 {
                now_ms()
            } else {
                host_ms(timestamp)
            };
            read_words(
                std::slice::from_raw_parts(words, count),
                time_ms,
                &mut receive,
            );
            packet = words.add(count).cast();
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn filters_messages_and_keeps_group_channel_and_order() {
            let mut received = Vec::new();
            let words = [
                0x4020_0000,
                0x2090_2001,
                0x2392_3c50,
                0x23b2_407f,
                0x2382_3c00,
                0x23b2_0a40,
            ];
            read_words(&words, 125., |event| received.push(event));
            assert_eq!(received.len(), 3);
            assert!(matches!(
                received[0],
                InputEvent::Midi {
                    time_ms: 125.,
                    group: 3,
                    status: 0x92,
                    data1: 60,
                    data2: 80
                }
            ));
            assert!(matches!(
                received[1],
                InputEvent::Midi {
                    status: 0xb2,
                    data1: 64,
                    data2: 127,
                    ..
                }
            ));
            assert!(matches!(
                received[2],
                InputEvent::Midi {
                    status: 0x82,
                    data1: 60,
                    ..
                }
            ));
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::*;
    pub struct Port;
    pub fn now_ms() -> f64 {
        0.
    }
    pub fn devices() -> Result<Vec<Device>, String> {
        Ok(Vec::new())
    }
    impl Port {
        pub fn connect(
            _: u32,
            _: mpsc::Sender<InputEvent>,
            _: mpsc::Receiver<InputEvent>,
            _: Channel<InputEvent>,
        ) -> Result<Self, String> {
            Err("MIDI input requires macOS".into())
        }
    }
}
