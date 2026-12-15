import type { WebClient } from '@slack/web-api';
import type { RichTextBlock } from '@slack/types';
import type { TaskPriority, TaskStatus, UpsertTaskInput } from '../types/domain.js';
import type { PulseSlackClient } from './client.js';
import type { ListSchemaCache, ListSchemaMap } from './list-schema.js';

type CreateItemsArgs = NonNullable<Parameters<WebClient['slackLists']['items']['create']>[0]>;
type UpdateItemsArgs = NonNullable<Parameters<WebClient['slackLists']['items']['update']>[0]>;
type SlackListsItemField = NonNullable<CreateItemsArgs['initial_fields']>[number];
type SlackListsItemCellUpdate = UpdateItemsArgs['cells'][number];

interface SlackListsItemFieldAttachment {
  column_id: string;
  attachment: string[];
}
interface SlackListsItemFieldDate {
  column_id: string;
  date: string[];
}
interface SlackListsItemFieldLink {
  column_id: string;
  link: Array<{ original_url: string; display_as_url: boolean; display_name: string }>;
}
interface SlackListsItemFieldRichText {
  column_id: string;
  rich_text: RichTextBlock[];
}
interface SlackListsItemFieldSelect {
  column_id: string;
  select: string[];
}
interface SlackListsItemFieldUser {
  column_id: string;
  user: string[];
}

interface RawSlackField {
  column_id?: string;
  key?: string;
  text?: string;
  value?: unknown;
  user?: string[];
  date?: string[] | string;
  select?: string[];
  attachment?: Array<string | { id?: string; file_id?: string }>;
  link?: Array<{ original_url?: string; display_name?: string }> | string;
  rich_text?: Array<{
    elements?: Array<{
      elements?: Array<{ text?: string; url?: string; user_id?: string; type?: string }>;
    }>;
  }>;
}

interface RawSlackItem {
  id?: string;
  list_id?: string;
  created_by?: string;
  fields?: RawSlackField[];
}

export function extractRichTextString(field: RawSlackField | undefined): string {
  if (!field) return '';
  if (typeof field.text === 'string' && field.text.trim().length > 0) {
    return field.text.trim();
  }
  if (typeof field.value === 'string' && field.value.trim().length > 0) {
    return field.value.trim();
  }
  if (Array.isArray(field.rich_text)) {
    const parts: string[] = [];
    for (const block of field.rich_text) {
      for (const sec of block.elements ?? []) {
        for (const el of sec.elements ?? []) {
          if (typeof el.text === 'string') parts.push(el.text);
          else if (typeof el.url === 'string') parts.push(el.url);
          else if (typeof el.user_id === 'string') parts.push(`<@${el.user_id}>`);
        }
      }
    }
    return parts.join('').trim();
  }
  return '';
}

function extractDateString(field: RawSlackField | undefined): string | null {
  if (!field) return null;
  if (Array.isArray(field.date) && typeof field.date[0] === 'string') {
    return field.date[0].slice(0, 10);
  }
  if (typeof field.date === 'string' && field.date.length >= 10) {
    return field.date.slice(0, 10);
  }
  if (typeof field.value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(field.value)) {
    return field.value.slice(0, 10);
  }
  return null;
}

function extractSelectCandidates(field: RawSlackField | undefined): string[] {
  if (!field) return [];
  const candidates: string[] = [];
  if (Array.isArray(field.select)) candidates.push(...field.select);
  if (typeof field.value === 'string') candidates.push(field.value);
  if (typeof field.text === 'string') candidates.push(field.text);
  return candidates;
}

function extractSelectStatus(
  field: RawSlackField | undefined,
  schema: ListSchemaMap,
): TaskStatus {
  for (const cand of extractSelectCandidates(field)) {
    const mapped = schema.statusValueToLabel.get(cand);
    if (mapped) return mapped;
  }
  return 'Not started';
}

function extractProofLink(field: RawSlackField | undefined): string | null {
  if (!field) return null;
  if (Array.isArray(field.link) && field.link[0]?.original_url) {
    return field.link[0].original_url;
  }
  if (typeof field.link === 'string' && field.link.trim().length > 0) {
    return field.link.trim();
  }
  if (typeof field.value === 'string' && field.value.startsWith('http')) {
    return field.value;
  }
  return null;
}

function extractAttachmentIds(field: RawSlackField | undefined): string[] {
  if (!field) return [];
  const rawList: Array<string | { id?: string; file_id?: string; file?: { id?: string } }> = [];
  if (Array.isArray(field.attachment)) rawList.push(...field.attachment);
  const filesArr = (field as { files?: unknown }).files;
  if (Array.isArray(filesArr)) rawList.push(...filesArr);

  const ids: string[] = [];
  for (const item of rawList) {
    if (typeof item === 'string' && item.trim()) {
      ids.push(item.trim());
    } else if (item && typeof item === 'object') {
      const id = item.file_id ?? item.id ?? item.file?.id;
      if (typeof id === 'string' && id.trim()) ids.push(id.trim());
    }
  }
  return ids;
}

export function parseSlackListItem(
  item: RawSlackItem,
  listId: string,
  schema: ListSchemaMap,
): UpsertTaskInput | null {
  if (!item.id) return null;
  const fieldByCol = new Map<string, RawSlackField>();
  for (const f of item.fields ?? []) {
    if (f.column_id) fieldByCol.set(f.column_id, f);
  }

  const title = extractRichTextString(fieldByCol.get(schema.taskColId));
  if (!title) return null;

  const ownerField = fieldByCol.get(schema.ownerColId);
  const ownerSlackId =
    Array.isArray(ownerField?.user) && typeof ownerField.user[0] === 'string'
      ? ownerField.user[0]
      : null;

  const dueDate = extractDateString(fieldByCol.get(schema.dueColId));
  const status = extractSelectStatus(fieldByCol.get(schema.statusColId), schema);
  const doneWhenRaw = extractRichTextString(fieldByCol.get(schema.doneWhenColId));

  // Collect attachments from primary proof column PLUS any other attachment field on the row
  // so files attached directly anywhere on a Slack List row are always discovered.
  const attachmentSet = new Set<string>(
    schema.proofColId ? extractAttachmentIds(fieldByCol.get(schema.proofColId)) : [],
  );
  for (const f of item.fields ?? []) {
    for (const id of extractAttachmentIds(f)) {
      attachmentSet.add(id);
    }
  }
  const proofFileIds = Array.from(attachmentSet);

  let proofLink = schema.proofLinkColId
    ? extractProofLink(fieldByCol.get(schema.proofLinkColId))
    : null;
  if (!proofLink) {
    for (const f of item.fields ?? []) {
      const link = extractProofLink(f);
      if (link) {
        proofLink = link;
        break;
      }
    }
  }

  let company: string | null | undefined = undefined;
  if (schema.companyColId) {
    for (const cand of extractSelectCandidates(fieldByCol.get(schema.companyColId))) {
      const mapped = schema.companyValueToLabel.get(cand);
      if (mapped) {
        company = mapped;
        break;
      }
    }
  }

  let priority: TaskPriority | undefined = undefined;
  if (schema.priorityColId) {
    for (const cand of extractSelectCandidates(fieldByCol.get(schema.priorityColId))) {
      const mapped = schema.priorityValueToLabel.get(cand);
      if (mapped) {
        priority = mapped;
        break;
      }
    }
  }

  return {
    slackListId: item.list_id ?? listId,
    slackItemId: item.id,
    title,
    ownerSlackId,
    dueDate,
    status,
    doneWhen: doneWhenRaw || null,
    ...(company !== undefined ? { company } : {}),
    ...(priority !== undefined ? { priority } : {}),
    proofLink,
    proofFileIds,
    createdBy: item.created_by ?? null,
  };
}

export function makeRichTextField(columnId: string, text: string): SlackListsItemFieldRichText {
  const richBlock: RichTextBlock = {
    type: 'rich_text',
    elements: [
      {
        type: 'rich_text_section',
        elements: [{ type: 'text', text }],
      },
    ],
  };
  return { column_id: columnId, rich_text: [richBlock] };
}

export function makeUserField(columnId: string, userId: string | null): SlackListsItemFieldUser {
  return { column_id: columnId, user: userId ? [userId] : [] };
}

export function makeDateField(columnId: string, yyyyMmDd: string): SlackListsItemFieldDate {
  return { column_id: columnId, date: [yyyyMmDd] };
}

export function makeSelectField(
  columnId: string,
  status: TaskStatus,
  schema: ListSchemaMap,
): SlackListsItemFieldSelect {
  const optionVal = schema.statusLabelToValue.get(status);
  if (!optionVal) {
    throw new Error(`Status "${status}" not found in Slack List ${schema.listId} select choices`);
  }
  return { column_id: columnId, select: [optionVal] };
}

export function makeAttachmentField(
  columnId: string,
  fileIds: string[],
): SlackListsItemFieldAttachment {
  return { column_id: columnId, attachment: fileIds };
}

export function makeLinkField(
  columnId: string,
  url: string,
  displayName?: string,
): SlackListsItemFieldLink {
  return {
    column_id: columnId,
    link: [
      {
        original_url: url,
        display_as_url: true,
        display_name: displayName ?? url,
      },
    ],
  };
}

export class SlackListRepo {
  constructor(
    private readonly slack: PulseSlackClient,
    private readonly schemaCache: ListSchemaCache,
  ) {}

  async fetchAllItems(listId: string): Promise<{ schema: ListSchemaMap; items: UpsertTaskInput[] }> {
    const schema = await this.schemaCache.getSchema(listId);
    const items: UpsertTaskInput[] = [];
    let cursor: string | undefined;

    do {
      const res = await this.slack.withRateLimitRetry('slackLists.items.list', () =>
        this.slack.web.slackLists.items.list({
          list_id: listId,
          limit: 100,
          archived: false,
          cursor,
        }),
      );

      for (const rawItem of res.items ?? []) {
        const parsed = parseSlackListItem(rawItem as RawSlackItem, listId, schema);
        if (parsed) items.push(parsed);
      }

      const nextCursor = res.response_metadata?.next_cursor?.trim();
      cursor = nextCursor && nextCursor.length > 0 ? nextCursor : undefined;
    } while (cursor);

    return { schema, items };
  }

  async createTaskRow(
    listId: string,
    input: {
      title: string;
      ownerSlackId: string | null;
      dueDate: string;
      doneWhen: string;
      status?: TaskStatus;
      company?: string | null;
      priority?: TaskPriority;
    },
  ): Promise<string> {
    const schema = await this.schemaCache.getSchema(listId);
    const initialFields: SlackListsItemField[] = [
      makeRichTextField(schema.taskColId, input.title),
      makeDateField(schema.dueColId, input.dueDate),
      makeSelectField(schema.statusColId, input.status ?? 'Not started', schema),
      makeRichTextField(schema.doneWhenColId, input.doneWhen),
    ];
    if (input.ownerSlackId) {
      initialFields.push(makeUserField(schema.ownerColId, input.ownerSlackId));
    }
    if (input.company && schema.companyColId) {
      const val = schema.companyLabelToValue.get(input.company);
      if (val) initialFields.push({ column_id: schema.companyColId, select: [val] });
    }
    if (input.priority && schema.priorityColId) {
      const val = schema.priorityLabelToValue.get(input.priority);
      if (val) initialFields.push({ column_id: schema.priorityColId, select: [val] });
    }

    const res = await this.slack.withRateLimitRetry('slackLists.items.create', () =>
      this.slack.web.slackLists.items.create({
        list_id: listId,
        initial_fields: initialFields,
      }),
    );

    if (!res.ok || !res.item?.id) {
      throw new Error(`slackLists.items.create failed: ${res.error ?? 'unknown error'}`);
    }
    return res.item.id;
  }

  async updateTaskCells(
    listId: string,
    rowId: string,
    patch: {
      title?: string;
      doneWhen?: string;
      status?: TaskStatus;
      dueDate?: string;
      ownerSlackId?: string | null;
      company?: string | null;
      priority?: TaskPriority;
      attachmentFileIds?: string[];
      proofLink?: string;
    },
  ): Promise<void> {
    const schema = await this.schemaCache.getSchema(listId);
    const cells: SlackListsItemCellUpdate[] = [];

    if (patch.title !== undefined) {
      cells.push({
        row_id: rowId,
        ...makeRichTextField(schema.taskColId, patch.title),
      });
    }
    if (patch.doneWhen !== undefined) {
      cells.push({
        row_id: rowId,
        ...makeRichTextField(schema.doneWhenColId, patch.doneWhen),
      });
    }
    if (patch.status !== undefined) {
      cells.push({
        row_id: rowId,
        ...makeSelectField(schema.statusColId, patch.status, schema),
      });
    }
    if (patch.dueDate !== undefined) {
      cells.push({
        row_id: rowId,
        ...makeDateField(schema.dueColId, patch.dueDate),
      });
    }
    if (patch.ownerSlackId !== undefined) {
      cells.push({
        row_id: rowId,
        ...makeUserField(schema.ownerColId, patch.ownerSlackId),
      });
    }
    if (patch.company !== undefined && schema.companyColId) {
      const val = patch.company ? schema.companyLabelToValue.get(patch.company) : undefined;
      cells.push({
        row_id: rowId,
        column_id: schema.companyColId,
        select: val ? [val] : [],
      });
    }
    if (patch.priority !== undefined && schema.priorityColId) {
      const val = schema.priorityLabelToValue.get(patch.priority);
      if (val) {
        cells.push({
          row_id: rowId,
          column_id: schema.priorityColId,
          select: [val],
        });
      }
    }
    if (patch.attachmentFileIds !== undefined && schema.proofColId) {
      cells.push({
        row_id: rowId,
        ...makeAttachmentField(schema.proofColId, patch.attachmentFileIds),
      });
    }
    if (patch.proofLink !== undefined && schema.proofLinkColId) {
      cells.push({
        row_id: rowId,
        ...makeLinkField(schema.proofLinkColId, patch.proofLink),
      });
    }

    if (cells.length === 0) return;

    const res = await this.slack.withRateLimitRetry('slackLists.items.update', () =>
      this.slack.web.slackLists.items.update({
        list_id: listId,
        cells,
      }),
    );

    if (!res.ok) {
      throw new Error(`slackLists.items.update failed: ${res.error ?? 'unknown error'}`);
    }
  }

  async deleteTaskRow(listId: string, rowId: string): Promise<void> {
    try {
      const res = await this.slack.withRateLimitRetry('slackLists.items.delete', () =>
        this.slack.web.slackLists.items.delete({
          list_id: listId,
          id: rowId,
        }),
      );
      if (!res.ok && res.error !== 'not_found' && res.error !== 'item_not_found') {
        throw new Error(`slackLists.items.delete failed: ${res.error ?? 'unknown error'}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/item_not_found|not_found/i.test(msg)) {
        return;
      }
      throw error;
    }
  }
}
