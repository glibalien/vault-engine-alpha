import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW_VOCABULARY, type TaskFacts, type ViewVocabulary } from '@vault/viz-ui';
import { buildRelations, compareCompleted, compareTasks, groupNotes, linkedNotes, linkFieldsOf, related, taskGroup, type TaskNote } from '../../src/related/relations.js';
import { MEETING, PERSON, PROJECT, TYPES } from '../tasks/fixtures.js';

const V: ViewVocabulary = { ...DEFAULT_VIEW_VOCABULARY, taskProjectField: 'project', taskBlockedByField: 'blockedBy', taskCompletedField: 'completedDate' };
const task = (path: string, fields: Record<string, unknown> = {}): TaskNote => ({ path, facts: { types: ['task'], fields: { status: 'open', ...fields } } });
const other = (path: string, types: string[] = ['project']): TaskNote => ({ path, facts: { types, fields: {} } });

/** Links resolve by note name, as Obsidian's do; a path resolves to itself. */
function resolver(notes: TaskNote[]) {
  return (link: string): string | null => {
    const name = link.replace(/[#^].*$/, '');
    return notes.find(n => n.path === name || n.path === `${name}.md` || n.path.replace(/^.*\//, '').replace(/\.md$/, '') === name)?.path ?? null;
  };
}
const relationsOf = (notes: TaskNote[], v: ViewVocabulary = V) => buildRelations(notes, resolver(notes), v);

describe('buildRelations: which tasks belong to which note, and which wait on which (#814)', () => {
  const notes = [
    other('Projects/Project Alpha.md'), other('Projects/Project Beta.md'), other('People/Avery.md', ['person']),
    task('Tasks/Organise the launch.md', { project: ['[[Project Alpha]]', '[[Project Beta]]'] }),
    task('Tasks/Book the room.md', { project: '[[Organise the launch]]', blockedBy: ['[[Order the cake]]', '[[Tasks/Send invites|the invites]]'] }),
    task('Tasks/Order the cake.md', { project: [['Organise the launch']], blockedBy: '[[Nobody at all]]' }),
    task('Tasks/Send invites.md', { project: ['[[Project Alpha#Outreach]]'], blockedBy: ['[[Send invites]]', '[[Avery]]'] }),
  ];
  const r = relationsOf(notes);

  it('keeps every task and no other note', () => {
    expect([...r.tasks.keys()]).toEqual(['Tasks/Organise the launch.md', 'Tasks/Book the room.md', 'Tasks/Order the cake.md', 'Tasks/Send invites.md']);
  });

  it("lists a note's tasks by the project field: a task in two projects is in both, a heading link counts", () => {
    expect(related(r.tasksOf, 'Projects/Project Alpha.md')).toEqual(['Tasks/Organise the launch.md', 'Tasks/Send invites.md']);
    expect(related(r.tasksOf, 'Projects/Project Beta.md')).toEqual(['Tasks/Organise the launch.md']);
  });

  it("lists a task's subtasks the same way: the tasks whose project field links to it, quoted or not", () => {
    expect(related(r.tasksOf, 'Tasks/Organise the launch.md')).toEqual(['Tasks/Book the room.md', 'Tasks/Order the cake.md']);
    expect(related(r.tasksOf, 'Tasks/Book the room.md')).toEqual([]);
  });

  it('reads blockers both ways, by link or aliased path, to a task or to any note', () => {
    expect(related(r.blockersOf, 'Tasks/Book the room.md')).toEqual(['Tasks/Order the cake.md', 'Tasks/Send invites.md']);
    expect(related(r.blocking, 'Tasks/Order the cake.md')).toEqual(['Tasks/Book the room.md']);
    expect(related(r.blocking, 'Tasks/Send invites.md')).toEqual(['Tasks/Book the room.md']);
    expect(related(r.blocking, 'People/Avery.md')).toEqual(['Tasks/Send invites.md']);
  });

  it('relates nothing through a link that opens no note, or a task to itself', () => {
    expect(related(r.blockersOf, 'Tasks/Order the cake.md')).toEqual([]);
    expect(related(r.blockersOf, 'Tasks/Send invites.md')).toEqual(['People/Avery.md']);
  });

  it('has no relationships for a field the vault map leaves unnamed', () => {
    const none = relationsOf(notes, { ...V, taskProjectField: null, taskBlockedByField: null });
    expect(none.tasks.size).toBe(4);
    expect(none.tasksOf.size + none.blockersOf.size + none.blocking.size).toBe(0);
    const projectsOnly = relationsOf(notes, { ...V, taskBlockedByField: null });
    expect(projectsOnly.tasksOf.size).toBe(3);
    expect(projectsOnly.blocking.size).toBe(0);
  });

  it('works through three thousand tasks among twenty thousand notes in a moment', () => {
    const many: TaskNote[] = [];
    for (let i = 0; i < 17_000; i++) many.push(other(`Notes/Note ${i}.md`, ['note']));
    for (let i = 0; i < 3_000; i++) many.push(task(`Tasks/Task ${i}.md`, { project: [`[[Notes/Note ${i % 200}]]`], blockedBy: i > 0 ? [`[[Tasks/Task ${i - 1}]]`] : [] }));
    const byPath = new Set(many.map(n => n.path));
    const started = performance.now();
    const big = buildRelations(many, (link: string) => byPath.has(`${link}.md`) ? `${link}.md` : null, V);
    const took = performance.now() - started;
    expect(big.tasks.size).toBe(3_000);
    expect(related(big.tasksOf, 'Notes/Note 7.md')).toHaveLength(15);
    expect(took).toBeLessThan(1_000);       // a generous bound; it takes a few tens of milliseconds
  });
});

describe('taskGroup and the order of tasks in a list', () => {
  const facts = (fields: Record<string, unknown>): TaskFacts => ({ types: ['task'], fields });
  const t = (title: string, fields: Record<string, unknown>) => ({ title, facts: facts(fields) });

  it('groups by what the status means: to do, for later, finished with', () => {
    expect(['open', 'in-progress', 'blocked', 'waiting', ''].map(status => taskGroup(facts({ status }), V))).toEqual(['open', 'open', 'open', 'open', 'open']);
    expect(taskGroup(facts({ status: 'backlog' }), V)).toBe('backlog');
    expect(['done', 'dropped'].map(status => taskGroup(facts({ status }), V))).toEqual(['closed', 'closed']);
    expect(taskGroup(facts({}), { ...V, taskStatusField: null })).toBe('open');
  });

  it('puts overdue first, then due day, scheduled day, priority, title', () => {
    const list = [
      t('G no days, no priority', {}),
      t('F no days, low', { priority: 'low' }),
      t('E no days, high', { priority: 'high' }),
      t('D scheduled only', { scheduled: '2026-12-14' }),
      t('C due next week', { due: '2026-12-20' }),
      t('B due tomorrow', { due: '2026-12-14', priority: 'low' }),
      t('A overdue', { due: '2026-12-01' }),
      t('A2 overdue earlier', { due: '2026-11-20' }),
      t('Aa same as G', {}),
    ];
    expect([...list].sort((a, b) => compareTasks(a, b, V, '2026-12-13', 'UTC')).map(x => x.title)).toEqual([
      'A2 overdue earlier', 'A overdue', 'B due tomorrow', 'C due next week', 'D scheduled only',
      'E no days, high', 'Aa same as G', 'G no days, no priority', 'F no days, low',
    ]);
  });

  it('orders finished tasks most recently completed first, undated ones last', () => {
    const list = [t('Old', { completedDate: '2026-11-01' }), t('Undated', {}), t('New', { completedDate: '2026-12-10' }), t('Also undated', {})];
    expect([...list].sort((a, b) => compareCompleted(a, b, V, 'UTC')).map(x => x.title)).toEqual(['New', 'Old', 'Also undated', 'Undated']);
  });
});

describe('linkedNotes: every note linked to or from a note (#870)', () => {
  const index = {
    'Projects/Alpha.md': { 'People/Avery.md': 2, 'Files/Plan.pdf': 1, 'Projects/Alpha.md': 1 },
    'Meetings/Kickoff.md': { 'Projects/Alpha.md': 1, 'People/Avery.md': 1 },
    'Notes/Ideas.md': { 'People/Avery.md': 1 },
    'People/Avery.md': { 'Projects/Alpha.md': 1 },
  };
  const none = buildRelations([], () => null, V);

  it('is the links of both directions, each note once, without itself, other files and links of links', () => {
    expect(linkedNotes('Projects/Alpha.md', index, none)).toEqual(['People/Avery.md', 'Meetings/Kickoff.md']);
    expect(linkedNotes('Notes/Nothing.md', index, none)).toEqual([]);
  });

  it("adds what a link field names without a link, which Obsidian's index does not have", () => {
    const notes: TaskNote[] = [
      other('Projects/Alpha.md'), { path: 'Projects/Beta.md', facts: { types: ['project'], fields: { people: ['Avery', '[[Blake]]', 7], tags: ['Alpha'] } } },
      other('People/Avery.md', ['person']), other('People/Blake.md', ['person']),
      { path: 'Meetings/Standup.md', facts: { types: ['meeting'], fields: { project: 'Alpha', date: '[[2026-12-13]]' } } },
      task('Tasks/Call.md', { project: 'Alpha', blockedBy: ['Standup'] }),
    ];
    const r = buildRelations(notes, resolver(notes), V, linkFieldsOf(new Map(TYPES.map(type => [type.name, type]))));
    // A written link is the index's to give, and a list of words (tags) links to nothing.
    expect([...r.named.get('Projects/Beta.md')!]).toEqual(['People/Avery.md']);
    expect(linkedNotes('People/Avery.md', {}, r)).toEqual(['Projects/Beta.md']);
    expect(linkedNotes('Projects/Alpha.md', {}, r)).toEqual(['Meetings/Standup.md', 'Tasks/Call.md']);
    expect(linkedNotes('Meetings/Standup.md', {}, r)).toEqual(['Projects/Alpha.md', 'Tasks/Call.md']);
  });

  it('takes in twenty thousand notes that name the same one in a moment', () => {
    const notes: TaskNote[] = [other('Daily/2026-12-13.md', ['daily-note'])];
    for (let i = 0; i < 20_000; i++) notes.push({ path: `Meetings/Meeting ${i}.md`, facts: { types: ['meeting'], fields: { date: '2026-12-13' } } });
    const fields = linkFieldsOf(new Map(TYPES.map(type => [type.name, type])));
    const started = performance.now();
    const r = buildRelations(notes, name => `Daily/${name}.md`, V, fields);
    expect(performance.now() - started).toBeLessThan(500);      // a generous bound; it takes about ten milliseconds
    expect(linkedNotes('Daily/2026-12-13.md', {}, r)).toHaveLength(20_000);
  });

  it('finds the links to a note among twenty thousand in a moment', () => {
    const big: Record<string, Record<string, number>> = {};
    for (let i = 0; i < 20_000; i++) big[`Notes/Note ${i}.md`] = { [`Notes/Note ${(i * 7) % 20_000}.md`]: 1, ...(i % 16 === 0 ? { 'People/Avery.md': 1 } : {}) };
    const started = performance.now();
    expect(linkedNotes('People/Avery.md', big, none)).toHaveLength(1_250);
    expect(performance.now() - started).toBeLessThan(300);      // a generous bound; it takes a few milliseconds
  });
});

describe('groupNotes: one list for each type (#870)', () => {
  const types = new Map([{ ...PERSON, label: 'Contact' }, MEETING, PROJECT].map(type => [type.name, type]));
  const facts: Record<string, TaskFacts> = {
    'M/Standup.md': { types: ['meeting'], fields: { date: '[[2026-12-13]]' } }, 'M/Kickoff.md': { types: ['meeting'], fields: { date: '2026-12-15' } },
    'M/Undated.md': { types: ['meeting'], fields: {} }, 'M/Also undated.md': { types: ['meeting'], fields: { date: 'soon' } },
    'P/Blake.md': { types: ['jotting', 'person', 'meeting'], fields: {} }, 'P/Avery.md': { types: ['person'], fields: {} },
    'N/Jotting.md': { types: ['jotting'], fields: {} }, 'N/Bare.md': { types: [], fields: {} }, 'Pr/Alpha.md': { types: ['project'], fields: {} },
  };

  it('is in order of the types\' names, the notes of no defined type last; dated notes newest first, the rest by title', () => {
    const groups = groupNotes(['N/Gone.md', ...Object.keys(facts)], path => facts[path] ?? null, types, V, 'UTC');
    expect(groups.map(group => [group.type?.label ?? null, group.paths])).toEqual([
      // Of several types, the first one the vault defines.
      ['Contact', ['P/Avery.md', 'P/Blake.md']],
      ['Meeting', ['M/Kickoff.md', 'M/Standup.md', 'M/Also undated.md', 'M/Undated.md']],
      ['Project', ['Pr/Alpha.md']],
      [null, ['N/Bare.md', 'N/Gone.md', 'N/Jotting.md']],
    ]);
  });

  it('goes by title alone when the vault names no date field', () => {
    const groups = groupNotes(['M/Standup.md', 'M/Kickoff.md'], path => facts[path] ?? null, types, { ...V, dateField: null }, 'UTC');
    expect(groups[0]!.paths).toEqual(['M/Kickoff.md', 'M/Standup.md']);
  });
});
