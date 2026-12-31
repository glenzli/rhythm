import { afterEach, describe, expect, it, vi } from 'vitest';
import { capturePassage, passageScope, passageScopeKey } from '../music/passageVersions';
import { ProjectPersistence, type SaveStatus } from './persistence';
import { encodeProject, initialProject, withRecentProject, type Project, type ProjectWorkspace } from './storage';

afterEach(() => { vi.useRealTimers(); });

function edited(project: Project, title: string): Project { return { ...project, score: { ...project.score, title } }; }

describe('Rhythm project saving', () => {
  it('remembers the existing file and coalesces edits into a versioned automatic save', async () => {
    vi.useFakeTimers();
    const project = initialProject();
    const file = { path: '/tmp/乐谱.rhythm', revision: 'old' };
    const states: SaveStatus[] = [];
    const recover = vi.fn(async (_workspace: ProjectWorkspace) => {});
    const write = vi.fn(async (path: string, _project: Project, _expected?: string) => ({ path, revision: 'next' }));
    const saver = new ProjectPersistence(state => states.push(state), { recover, write }, 50);
    saver.reset({ project, file, dirty: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(write).not.toHaveBeenCalled();
    saver.update(edited(project, 'A'));
    await vi.advanceTimersByTimeAsync(20);
    saver.update(edited(project, 'B'));
    await vi.advanceTimersByTimeAsync(20);
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toBe(file.path);
    expect(write.mock.calls[0][1].score.title).toBe('B');
    expect(write.mock.calls[0][2]).toBe('old');
    expect(states.at(-1)).toMatchObject({ phase: 'saved', dirty: false, file: { path: file.path, revision: 'next' } });
    expect(recover.mock.calls.at(-1)?.[0]).toMatchObject({ dirty: false, file: { path: file.path, revision: 'next' } });
    await saver.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('never lets a completed older write mark a newer edit saved', async () => {
    vi.useFakeTimers();
    const project = initialProject();
    const file = { path: '/tmp/test.rhythm', revision: '0' };
    const states: SaveStatus[] = [];
    let complete: (() => void) | undefined;
    let writeCount = 0;
    const recover = vi.fn(async (_workspace: ProjectWorkspace) => {});
    const write = vi.fn(async (path: string, _project: Project, _expected?: string) => {
      const revision = String(++writeCount);
      if (revision === '1') await new Promise<void>(resolve => { complete = resolve; });
      return { path, revision };
    });
    const saver = new ProjectPersistence(state => states.push(state), { recover, write }, 50);
    saver.reset({ project, file, dirty: false });
    await vi.advanceTimersByTimeAsync(0);
    saver.update(edited(project, 'First edit'));
    await vi.advanceTimersByTimeAsync(50);
    expect(write).toHaveBeenCalledTimes(1);
    saver.update(edited(project, 'Later edit'));
    complete!();
    await saver.flush();
    expect(write.mock.calls.map(([, snapshot, revision]) => [snapshot.score.title, revision])).toEqual([
      ['First edit', '0'], ['Later edit', '1'],
    ]);
    expect(states.at(-1)).toMatchObject({ phase: 'saved', dirty: false });
  });

  it('saves a different passage continuation even when the score and conversation are unchanged', async () => {
    vi.useFakeTimers();
    const base = initialProject();
    const barIds = base.score.tracks[0].measures.map((_, bar) => String(bar));
    const range = { startBar: 0, endBar: 0, trackIds: [base.score.tracks[0].id] };
    const scope = passageScope(base.score, barIds, range);
    const original = capturePassage(base.score, range, 'original');
    const passage = { id: passageScopeKey(scope), scope, versions: [original, { ...original, id: 'later' }], workingId: 'later' };
    const project = { ...base, barIds, passages: [passage] };
    const latest = { ...project, passages: [{ ...passage, workingId: original.id }] };
    const file = { path: '/tmp/test.rhythm', revision: '0' };
    const recover = vi.fn(async (_workspace: ProjectWorkspace) => {});
    const write = vi.fn(async (path: string, _project: Project, _expected?: string) => ({ path, revision: '1' }));
    const saver = new ProjectPersistence(() => {}, { recover, write }, 50);
    saver.reset({ project, file, dirty: false });
    await vi.advanceTimersByTimeAsync(0);
    saver.update(latest);
    await vi.advanceTimersByTimeAsync(50);
    expect(write).toHaveBeenCalledExactlyOnceWith(file.path, latest, '0');
    expect(recover.mock.calls.at(-1)?.[0].project).toBe(latest);
  });

  it('keeps an externally changed file intact and allows saving the recovered draft elsewhere', async () => {
    vi.useFakeTimers();
    const project = initialProject();
    const file = { path: '/tmp/existing.rhythm', revision: '0' };
    const recover = vi.fn(async (_workspace: ProjectWorkspace) => {});
    const write = vi.fn(async (path: string, _project: Project, _expected?: string) => {
      if (path === file.path) throw '原项目文件已在外部更改或移动，请另存为项目文件';
      return { path, revision: 'new' };
    });
    const states: SaveStatus[] = [];
    const saver = new ProjectPersistence(state => states.push(state), { recover, write });
    saver.reset({ project, file, dirty: false });
    saver.update(edited(project, 'Recovered'));
    expect(await saver.flush()).toBe(true);
    expect(saver.location).toBe(null);
    expect(states.at(-1)).toMatchObject({ phase: 'error', dirty: true, recoverySaved: true });
    expect(await saver.saveTo('/tmp/recovered.rhythm')).toBe(true);
    expect(saver.location?.path).toBe('/tmp/recovered.rhythm');
    expect(saver.dirty).toBe(false);
  });

  it('encodes a portable project with unchanged media in one UTF-8 buffer', () => {
    const project = initialProject();
    const materials = [{ id: 'demo', name: '旋律.mp3', mime: 'audio/mpeg', size: 3, dataUrl: 'data:audio/mpeg;base64,YWJj' }];
    const first = { ...project, materials };
    const second = edited(first, '新标题');
    for (const snapshot of [first, second]) {
      expect(JSON.parse(new TextDecoder().decode(encodeProject(snapshot)))).toEqual(snapshot);
    }
  });

  it('keeps the most recently opened files in order without duplicates', () => {
    let projects = Array.from({ length: 10 }, (_, index) => ({ path: `/tmp/${index}.rhythm`, name: String(index), lastOpened: 10 - index }));
    projects = withRecentProject(projects, '/tmp/5.rhythm', 'Renamed', 11);
    expect(projects).toHaveLength(10);
    expect(projects[0]).toEqual({ path: '/tmp/5.rhythm', name: 'Renamed', lastOpened: 11 });
    expect(projects.filter(project => project.path === '/tmp/5.rhythm')).toHaveLength(1);
    projects = withRecentProject(projects, '/tmp/new.rhythm', 'New', 12);
    expect(projects).toHaveLength(10);
    expect(projects[0].path).toBe('/tmp/new.rhythm');
    expect(projects.some(project => project.path === '/tmp/9.rhythm')).toBe(false);
  });

  it('leaves a flushed local recovery alone while the recent-project screen is open', async () => {
    vi.useFakeTimers();
    const project = initialProject();
    const recover = vi.fn(async (_workspace: ProjectWorkspace) => {});
    const write = vi.fn(async (path: string) => ({ path, revision: 'saved' }));
    const saver = new ProjectPersistence(() => {}, { recover, write });
    saver.reset({ project, file: null, dirty: true });
    await saver.flush();
    expect(recover).toHaveBeenCalledTimes(1);
    saver.suspend();
    saver.update(edited(project, 'Inactive'));
    await vi.runAllTimersAsync();
    expect(await saver.flush()).toBe(true);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });
});
