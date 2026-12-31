import { invoke } from '@tauri-apps/api/core';
import type { Material } from './storage';

export interface RecordingClip { startMs: number; endMs: number; dataUrl: string; size: number }
export interface FinishedRecording { materialId: string; transcript: string; clips: RecordingClip[]; warning?: string | null }
export interface ComposerRecording { id: string; transcript: string; melodyIds: string[] }

export function extractRecording(attachment: Material, locale: string) {
  return invoke<FinishedRecording>('extract_recording', { attachment, locale });
}

export const prepareVoiceClassifier = (sessionId: string) => invoke('prepare_voice_classifier', { sessionId });
export const releaseVoiceClassifier = (sessionId: string) => invoke('release_voice_classifier', { sessionId });
export function qualifyVoicePhrase(sessionId: string, attachment: Material) {
  return invoke<boolean>('qualify_voice_phrase', { sessionId, attachment });
}
