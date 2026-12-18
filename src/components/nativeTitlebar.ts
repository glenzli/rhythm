import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useState, type CSSProperties } from 'react';

const integrated = isTauri() && /Macintosh|Mac OS X/.test(navigator.userAgent);

export function useNativeTitlebar() {
  const [controlsRight, setControlsRight] = useState<number | null>(null);
  useEffect(() => {
    if (!integrated) return;

    let cancelled = false;
    let frame = 0;
    let settleTimer = 0;
    let sequence = 0;
    const align = () => {
      if (cancelled) return;
      const current = ++sequence;
      void invoke<number | null>('align_native_titlebar')
        .then(value => {
          if (!cancelled && current === sequence) setControlsRight(value);
        })
        .catch(() => {
          if (!cancelled && current === sequence) setControlsRight(null);
        });
    };
    const schedule = () => {
      if (cancelled) return;
      cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
      frame = requestAnimationFrame(align);
      // AppKit can finish the titlebar layout after the window event arrives.
      settleTimer = window.setTimeout(align, 150);
    };

    const nativeWindow = getCurrentWindow();
    const subscriptions = [
      nativeWindow.onMoved(schedule),
      nativeWindow.onResized(schedule),
      nativeWindow.onFocusChanged(schedule),
      nativeWindow.onScaleChanged(schedule),
    ];
    const unlisten: Array<() => void> = [];
    for (const subscription of subscriptions) {
      void subscription.then(dispose => {
        if (cancelled) dispose();
        else unlisten.push(dispose);
      }).catch(() => {});
    }

    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', schedule);
      for (const dispose of unlisten) dispose();
    };
  }, []);

  // The DOM layout is always vertically centered by the header grid.
  const style = controlsRight === null ? undefined : {
    '--native-titlebar-leading': `${Math.max(83, Math.ceil(controlsRight))}px`,
  } as CSSProperties;
  return { integrated, style };
}
