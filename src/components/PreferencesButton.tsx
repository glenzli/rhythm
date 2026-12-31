import { useId, useState } from 'react';
import { Settings } from 'lucide-react';
import { usePreferences } from '../preferences';
import PreferencesDialog from './PreferencesDialog';

export default function PreferencesButton() {
  const { t } = usePreferences();
  const [open, setOpen] = useState(false);
  const id = useId();
  const label = t('设置');
  return <div className="menu-anchor preferences-anchor" data-tauri-drag-region="false">
    <button className={open ? 'icon-button active' : 'icon-button'} type="button" aria-label={label} title={label}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(true)}>
      <Settings size={17} aria-hidden="true"/>
    </button>
    {open && <PreferencesDialog id={id} onClose={() => setOpen(false)}/>}
  </div>;
}
