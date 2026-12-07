import type { WebClient } from '@slack/web-api';
import { TASK_STATUSES, type TaskStatus } from '../types/domain.js';

type CreateListArgs = NonNullable<Parameters<WebClient['slackLists']['create']>[0]>;
type SlackListsSchemaColumn = NonNullable<CreateListArgs['schema']>[number];

export interface SchemaColumnInfo {
  id: string;
  key: string;
  name: string;
  type: string;
  choices?: Array<{ value: string; label: string; color?: string }>;
}

export interface ListSchemaMap {
  listId: string;
  taskColId: string;
  ownerColId: string;
  dueColId: string;
  statusColId: string;
  doneWhenColId: string;
  proofColId: string | null;
  proofLinkColId: string | null;
  statusLabelToValue: Map<TaskStatus, string>;
  statusValueToLabel: Map<string, TaskStatus>;
  rawColumns: SchemaColumnInfo[];
}

export const CANONICAL_PULSE_LIST_SCHEMA: SlackListsSchemaColumn[] = [
  {
    key: 'task',
    name: 'Task',
    type: 'text',
    is_primary_column: true,
  },
  {
    key: 'owner',
    name: 'Owner',
    type: 'user',
    options: {
      show_member_name: true,
      notify_users: false,
    },
  },
  {
    key: 'due',
    name: 'Due',
    type: 'date',
    options: {
      date_format: 'YYYY-MM-DD',
    },
  },
  {
    key: 'status',
    name: 'Status',
    type: 'select',
    options: {
      format: 'single_select',
      choices: [
        { value: 'not_started', label: 'Not started', color: 'gray' },
        { value: 'in_progress', label: 'In progress', color: 'blue' },
        { value: 'submitted', label: 'Submitted', color: 'yellow' },
        { value: 'done', label: 'Done', color: 'green' },
        { value: 'blocked', label: 'Blocked', color: 'red' },
      ],
    },
  },
  {
    key: 'done_when',
    name: 'Done when',
    type: 'text',
  },
  {
    key: 'proof',
    name: 'Proof',
    type: 'attachment',
  },
  {
    key: 'proof_link',
    name: 'Proof link',
    type: 'link',
  },
];

function norm(s: string | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

function findColumn(
  cols: SchemaColumnInfo[],
  aliases: string[],
  expectedTypes?: string[],
): SchemaColumnInfo | undefined {
  const normalizedAliases = aliases.map((a) => norm(a));
  for (const alias of normalizedAliases) {
    const match = cols.find(
      (c) =>
        (norm(c.name) === alias || norm(c.key) === alias) &&
        (!expectedTypes || expectedTypes.includes(c.type)),
    );
    if (match) return match;
  }
  return cols.find(
    (c) =>
      normalizedAliases.includes(norm(c.name)) || normalizedAliases.includes(norm(c.key)),
  );
}

const STATUS_ALIASES: Record<TaskStatus, string[]> = {
  'Not started': ['not started', 'todo', 'to do', 'open', 'backlog', 'not_started'],
  'In progress': ['in progress', 'doing', 'working', 'active', 'in_progress'],
  Submitted: ['submitted', 'in review', 'pending review', 'review'],
  Done: ['done', 'completed', 'complete', 'closed'],
  Blocked: ['blocked', 'stuck', 'waiting'],
};

export function buildListSchemaMap(listId: string, rawColumns: SchemaColumnInfo[]): ListSchemaMap {
  const taskCol =
    findColumn(rawColumns, ['Task', 'Title', 'Task Name', 'Item'], ['text', 'rich_text']) ??
    rawColumns.find((c) => c.type === 'text');
  const ownerCol = findColumn(rawColumns, ['Owner', 'Assignee', 'Assigned to'], ['user']);
  const dueCol = findColumn(rawColumns, ['Due', 'Due date', 'Deadline'], ['date']);
  const statusCol = findColumn(rawColumns, ['Status', 'State'], ['select']);
  const doneWhenCol = findColumn(
    rawColumns,
    ['Done when', 'Definition of done', 'Acceptance criteria', 'Criteria'],
    ['text', 'rich_text'],
  );
  const proofCol = findColumn(rawColumns, ['Proof', 'Attachments', 'Attachment', 'Files'], [
    'attachment',
  ]);
  const proofLinkCol = findColumn(rawColumns, ['Proof link', 'Link', 'URL', 'Proof URL'], [
    'link',
  ]);

  const missing: string[] = [];
  if (!taskCol) missing.push('Task (text)');
  if (!ownerCol) missing.push('Owner (user)');
  if (!dueCol) missing.push('Due (date)');
  if (!statusCol) missing.push('Status (select)');
  if (!doneWhenCol) missing.push('Done when (text)');

  if (missing.length > 0) {
    throw new Error(
      `Slack List ${listId} is missing required columns: ${missing.join(', ')}. Found columns: ${rawColumns
        .map((c) => `${c.name}[${c.type}]`)
        .join(', ')}`,
    );
  }

  const statusLabelToValue = new Map<TaskStatus, string>();
  const statusValueToLabel = new Map<string, TaskStatus>();

  for (const choice of statusCol!.choices ?? []) {
    const choiceLabelNorm = norm(choice.label);
    const choiceValNorm = norm(choice.value);
    for (const canonical of TASK_STATUSES) {
      const aliases = STATUS_ALIASES[canonical].map((a) => norm(a));
      if (aliases.includes(choiceLabelNorm) || aliases.includes(choiceValNorm)) {
        if (!statusLabelToValue.has(canonical)) {
          statusLabelToValue.set(canonical, choice.value);
        }
        statusValueToLabel.set(choice.value, canonical);
        statusValueToLabel.set(choice.label, canonical);
      }
    }
  }

  return {
    listId,
    taskColId: taskCol!.id,
    ownerColId: ownerCol!.id,
    dueColId: dueCol!.id,
    statusColId: statusCol!.id,
    doneWhenColId: doneWhenCol!.id,
    proofColId: proofCol?.id ?? null,
    proofLinkColId: proofLinkCol?.id ?? null,
    statusLabelToValue,
    statusValueToLabel,
    rawColumns,
  };
}

function normalizeSchemaColumns(schema: Array<{
  id?: string;
  key?: string;
  name?: string;
  type?: string;
  options?: {
    choices?: Array<{ value?: string; label?: string; color?: string }>;
  };
}>): SchemaColumnInfo[] {
  return schema
    .filter((c): c is Required<Pick<typeof c, 'id'>> & typeof c => Boolean(c.id))
    .map((c) => ({
      id: c.id,
      key: c.key ?? c.name ?? c.id,
      name: c.name ?? c.key ?? c.id,
      type: c.type ?? 'text',
      choices: c.options?.choices
        ?.filter((ch): ch is { value: string; label: string; color?: string } =>
          Boolean(ch.value && ch.label),
        )
        .map((ch) => ({ value: ch.value, label: ch.label, color: ch.color })),
    }));
}

export class ListSchemaCache {
  private readonly cache = new Map<string, ListSchemaMap>();

  constructor(private readonly web: WebClient) {}

  async getSchema(listId: string, forceRefresh = false): Promise<ListSchemaMap> {
    if (!forceRefresh) {
      const hit = this.cache.get(listId);
      if (hit) return hit;
    }

    // 1. Primary path: files.info returns list_metadata.schema even when list is empty
    const fileRes = await this.web.files.info({ file: listId });
    let rawSchema = fileRes.file?.list_metadata?.schema;

    // 2. Fallback: fetch first item via items.list -> items.info
    if (!rawSchema || rawSchema.length === 0) {
      const itemsRes = await this.web.slackLists.items.list({ list_id: listId, limit: 1 });
      const firstId = itemsRes.items?.[0]?.id;
      if (firstId) {
        const infoRes = await this.web.slackLists.items.info({
          list_id: listId,
          id: firstId,
        });
        rawSchema = infoRes.list?.list_metadata?.schema;
      }
    }

    if (!rawSchema || rawSchema.length === 0) {
      throw new Error(
        `Unable to read schema for Slack List ${listId}. Ensure the bot has lists:read & files:read scopes and access to the list.`,
      );
    }

    const map = buildListSchemaMap(listId, normalizeSchemaColumns(rawSchema));
    this.cache.set(listId, map);
    return map;
  }

  clear(listId?: string): void {
    if (listId) {
      this.cache.delete(listId);
    } else {
      this.cache.clear();
    }
  }
}

export async function createCanonicalPulseList(
  web: WebClient,
  name: string,
): Promise<{ listId: string; schemaMap: ListSchemaMap }> {
  const res = await web.slackLists.create({
    name,
    todo_mode: false,
    schema: CANONICAL_PULSE_LIST_SCHEMA,
  });

  if (!res.ok || !res.list_id) {
    throw new Error(`slackLists.create failed: ${res.error ?? 'unknown error'}`);
  }

  const rawSchema = res.list_metadata?.schema ?? [];
  const schemaMap = buildListSchemaMap(res.list_id, normalizeSchemaColumns(rawSchema));
  return { listId: res.list_id, schemaMap };
}
