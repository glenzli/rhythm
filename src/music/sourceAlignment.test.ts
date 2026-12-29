import { describe, expect, it } from 'vitest';
import { mergeSourceReferences, type SourceReference } from '../codex/client';
import { validateProject } from '../project/storage';
import { barTicks, blankScore } from './score';
import {
  estimateSourceReference, moveSourceAnchor, sourceAlignment, sourceReferenceFor, toggleSourceAnchor, validSourceAnchors,
} from './sourceAlignment';

const manual: SourceReference = {
  materialId: 'recording', startBar: 0, barCount: 3, sourceStartSeconds: 1, sourceEndSeconds: 9,
  bpm: 120, meter: '4/4', manual: true, anchors: [{ barOffset: 1, seconds: 3 }],
};

describe('source recording alignment', () => {
  it('maps in both directions between the recording and a score with tempo changes', () => {
    const ticks = barTicks('4/4');
    const score = { ...blankScore(), bpm: 120, tempoChanges: [{ tick: ticks, bpm: 60 }] };
    const clock = sourceAlignment(score, manual);
    expect(clock.secondsAt(0)).toBe(1);
    expect(clock.secondsAt(ticks)).toBe(3);
    expect(clock.secondsAt(2 * ticks)).toBe(6);
    expect(clock.secondsAt(3 * ticks)).toBe(9);
    expect(clock.tickAt(4.5)).toBe(1.5 * ticks);
    expect(clock.tickAt(20)).toBe(3 * ticks);
  });

  it('preserves a manual alignment when Codex compares the same passage again', () => {
    const estimated = {
      ...manual, manual: undefined, anchors: undefined, sourceStartSeconds: 2, sourceFingerprint: 'a'.repeat(64),
    };
    const adjusted = { ...manual, sourceStartSeconds: 1.5 };
    const references = mergeSourceReferences([manual, estimated], [adjusted, estimated]);
    expect(references).toEqual([estimated, adjusted]);
    expect(sourceReferenceFor(references, { startBar: 1, endBar: 2 }, '4/4', 'recording')).toBe(adjusted);
    expect(sourceReferenceFor(references, { startBar: 2, endBar: 3 }, '4/4')).toBeUndefined();
  });

  it('adds and moves an intermediate bar anchor without crossing neighbors', () => {
    const score = { ...blankScore(), bpm: 120 };
    const pinned = toggleSourceAnchor(score, manual, 2);
    expect(pinned.anchors).toEqual([{ barOffset: 1, seconds: 3 }, { barOffset: 2, seconds: 6 }]);
    const moved = moveSourceAnchor(pinned, 1, 12, 11);
    expect(moved.anchors?.[0].seconds).toBeCloseTo(5.99);
    expect(moved.sourceEndSeconds).toBe(9);
    expect(validSourceAnchors(moved)).toBe(true);
    expect(toggleSourceAnchor(score, moved, 2).anchors).toHaveLength(1);
    expect(validSourceAnchors({ ...manual, anchors: [{ barOffset: 1, seconds: 20 }] })).toBe(false);
  });

  it('estimates a playable interval for a score passage beyond a short recording', () => {
    const score = { ...blankScore(), bpm: 120 };
    const reference = estimateSourceReference(score, 'recording', { startBar: 3, endBar: 3 }, 4);
    expect(reference).toMatchObject({ startBar: 3, barCount: 1, sourceStartSeconds: 2, sourceEndSeconds: 4 });
  });

  it('retains manual and legacy references on project reload and rejects invalid anchors', () => {
    const legacy = { ...manual, manual: undefined, anchors: undefined, sourceFingerprint: 'b'.repeat(64) };
    const invalid = { ...manual, anchors: [{ barOffset: 3, seconds: 7 }] };
    const project = validateProject({
      version: 1, score: blankScore(),
      materials: [{ id: 'recording', name: 'reference.wav', mime: 'audio/wav', size: 1, dataUrl: 'data:audio/wav;base64,AA==' }],
      sourceReferences: [legacy, manual, invalid],
    });
    expect(project.sourceReferences).toEqual([legacy, manual]);
  });
});
