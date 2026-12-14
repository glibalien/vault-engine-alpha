import { vaultSettingsFrom, type VaultSettings } from '@vault/settings-registry';
import type { TaskField, TaskSchema } from '../../src/engine/task-schema.js';

const field = (name: string, type: TaskField['type'], more: Partial<TaskField> = {}): TaskField =>
  ({ name, type, listItemType: null, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null, ...more });

/** A task kind as a vault that came from a task plugin has it: status and priority with defaults,
 *  project links, a context list, a required daily-note link, days, stamps, tags and blockers. */
export const TASK_SCHEMA: TaskSchema = {
  type: 'task',
  directory: 'Tasks',
  filenameTemplate: null,
  fields: [
    field('status', 'enum', { required: true, defaultValue: 'open', enumValues: ['open', 'in-progress', 'backlog', 'done', 'dropped'] }),
    field('priority', 'enum', { defaultValue: 'normal', enumValues: ['low', 'normal', 'high'] }),
    field('project', 'list', { listItemType: 'reference', referenceTarget: 'project' }),
    field('context', 'list', { listItemType: 'enum', enumValues: ['work', 'personal'] }),
    field('date', 'reference', { required: true, defaultValue: '$now:YYYY-MM-DD', referenceTarget: 'daily-note' }),
    field('scheduled', 'date', { defaultValue: '$now' }),
    field('due', 'date'),
    field('completedDate', 'date'),
    field('dateCreated', 'date', { defaultValue: '$now:YYYY-MM-DDTHH:mm:ss' }),
    field('tags', 'list', { listItemType: 'string' }),
    field('blockedBy', 'list', { listItemType: 'reference', referenceTarget: 'task' }),
  ],
};

/** The same kind as `describe-schema` answers it. */
export const DESCRIBE_TASK = {
  name: 'task', display_name: null, icon: null, filename_template: null, default_directory: 'Tasks', metadata: null,
  fields: [
    { name: 'status', type: 'enum', required: true, ai_guessable: false, default_value: 'open', enum_values: ['open', 'in-progress', 'backlog', 'done', 'dropped'], ui: null },
    { name: 'priority', type: 'enum', required: false, ai_guessable: false, default_value: 'normal', enum_values: ['low', 'normal', 'high'], ui: null },
    { name: 'project', type: 'list', required: false, ai_guessable: false, default_value: null, reference_target: 'project', list_item_type: 'reference', ui: null },
    { name: 'context', type: 'list', required: false, ai_guessable: false, default_value: null, enum_values: ['work', 'personal'], list_item_type: 'enum', ui: null },
    { name: 'date', type: 'reference', required: true, ai_guessable: false, default_value: '$now:YYYY-MM-DD', reference_target: 'daily-note', ui: null },
    { name: 'scheduled', type: 'date', required: false, ai_guessable: false, default_value: '$now', ui: null },
    { name: 'due', type: 'date', required: false, ai_guessable: false, default_value: null, ui: null },
    { name: 'completedDate', type: 'date', required: false, ai_guessable: false, default_value: null, ui: null },
    { name: 'dateCreated', type: 'date', required: false, ai_guessable: false, default_value: '$now:YYYY-MM-DDTHH:mm:ss', ui: null },
    { name: 'tags', type: 'list', required: false, ai_guessable: false, default_value: null, list_item_type: 'string', ui: null },
    { name: 'blockedBy', type: 'list', required: false, ai_guessable: false, default_value: null, reference_target: 'task', list_item_type: 'reference', ui: null },
  ],
};

/** The vault map of that vault: the defaults, with the three task fields named. */
export const VAULT: VaultSettings = {
  ...vaultSettingsFrom(undefined),
  taskProjectField: 'project', taskBlockedByField: 'blockedBy', taskCompletedField: 'completedDate',
};
