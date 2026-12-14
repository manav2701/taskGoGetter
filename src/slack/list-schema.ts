import type { WebClient } from '@slack/web-api';
import {
  COMPANIES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskPriority,
  type TaskStatus,
} from '../types/domain.js';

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
  companyColId: string | null;
  priorityColId: string | null;
  statusLabelToValue: Map<TaskStatus, string>;
  statusValueToLabel: Map<string, TaskStatus>;
  companyLabelToValue: Map<string, string>;
  companyValueToLabel: Map<string, string>;
  priorityLabelToValue: Map<TaskPriority, string>;
  priorityValueToLabel: Map<string, TaskPriority>;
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
  },
  {
    key: 'due',
    name: 'Due',
    type: 'date',
  },
  {
    key: 'status',
    name: 'Status',
    type: 'select',
    options: {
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
    key: 'company',
    name: 'Company',
    type: 'select',
    options: {
      choices: [
        { value: 'fcb_academy_uae', label: 'FCB Academy UAE', color: 'red' },
        { value: 'esqyre', label: 'Esqyre', color: 'blue' },
        { value: 'fractur', label: 'Fractur', color: 'green' },
      ],
    },
  },
  {
    key: 'priority',
    name: 'Priority',
    type: 'select',
    options: {
      choices: [
        { value: 'urgent', label: 'Urgent', color: 'red' },
        { value: 'high', label: 'High', color: 'yellow' },
        { value: 'normal', label: 'Normal', color: 'blue' },
        { value: 'low', label: 'Low', color: 'gray' },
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

const COMPANY_ALIASES: Record<string, string[]> = {
  'FCB Academy UAE': ['fcb academy uae', 'fcb academy', 'fcb', 'fcpathway'],
  Esqyre: ['esqyre', 'esquire'],
  Fractur: ['fractur', 'fracture'],
};

const PRIORITY_ALIASES: Record<TaskPriority, string[]> = {
  urgent: ['urgent', 'p0', 'critical'],
  high: ['high', 'p1'],
  normal: ['normal', 'medium', 'p2'],
  low: ['low', 'p3'],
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
  const proofCol =
    findColumn(rawColumns, ['Proof', 'Attachments', 'Attachment', 'Files', 'Deliverable', 'Work'], [
      'attachment',
    ]) ?? rawColumns.find((c) => c.type === 'attachment' || c.type === 'file');
  const proofLinkCol =
    findColumn(rawColumns, ['Proof link', 'Link', 'URL', 'Proof URL'], ['link']) ??
    rawColumns.find((c) => c.type === 'link');
  const companyCol = findColumn(rawColumns, ['Company', 'Entity', 'Brand', 'Client'], ['select']);
  const priorityCol = findColumn(rawColumns, ['Priority', 'Urgency'], ['select']);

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

  const companyLabelToValue = new Map<string, string>();
  const companyValueToLabel = new Map<string, string>();
  for (const choice of companyCol?.choices ?? []) {
    const choiceLabelNorm = norm(choice.label);
    const choiceValNorm = norm(choice.value);
    let matchedCanonical: string | null = null;
    for (const canonical of COMPANIES) {
      const aliases = (COMPANY_ALIASES[canonical] ?? [canonical]).map((a) => norm(a));
      if (aliases.includes(choiceLabelNorm) || aliases.includes(choiceValNorm)) {
        matchedCanonical = canonical;
        break;
      }
    }
    const label = matchedCanonical ?? choice.label;
    if (!companyLabelToValue.has(label)) {
      companyLabelToValue.set(label, choice.value);
    }
    companyValueToLabel.set(choice.value, label);
    companyValueToLabel.set(choice.label, label);
  }

  const priorityLabelToValue = new Map<TaskPriority, string>();
  const priorityValueToLabel = new Map<string, TaskPriority>();
  for (const choice of priorityCol?.choices ?? []) {
    const choiceLabelNorm = norm(choice.label);
    const choiceValNorm = norm(choice.value);
    for (const canonical of TASK_PRIORITIES) {
      const aliases = PRIORITY_ALIASES[canonical].map((a) => norm(a));
      if (aliases.includes(choiceLabelNorm) || aliases.includes(choiceValNorm)) {
        if (!priorityLabelToValue.has(canonical)) {
          priorityLabelToValue.set(canonical, choice.value);
        }
        priorityValueToLabel.set(choice.value, canonical);
        priorityValueToLabel.set(choice.label, canonical);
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
    companyColId: companyCol?.id ?? null,
    priorityColId: priorityCol?.id ?? null,
    statusLabelToValue,
    statusValueToLabel,
    companyLabelToValue,
    companyValueToLabel,
    priorityLabelToValue,
    priorityValueToLabel,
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

    const fileRes = await this.web.files.info({ file: listId });
    let rawSchema = fileRes.file?.list_metadata?.schema;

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
