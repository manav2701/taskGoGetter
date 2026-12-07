import { describe, expect, it } from 'vitest';
import {
  makeAttachmentField,
  makeDateField,
  makeLinkField,
  makeSelectField,
  parseSlackListItem,
} from '../src/slack/list-repo.js';
import {
  buildListSchemaMap,
  CANONICAL_PULSE_LIST_SCHEMA,
} from '../src/slack/list-schema.js';

describe('Slack Lists schema mapping and field serialization', () => {
  it('defines explicit colors on all canonical Status choices', () => {
    const statusCol = CANONICAL_PULSE_LIST_SCHEMA.find((c) => c.key === 'status');
    const choices = statusCol?.options?.choices ?? [];
    expect(choices).toHaveLength(5);
    for (const c of choices) {
      expect(c.color).toBeTruthy();
    }
  });

  it('maps arbitrary Slack column_ids and select option IDs without hardcoding', () => {
    const schema = buildListSchemaMap('F_LIST_1', [
      { id: 'Col_T', key: 'task', name: 'Task', type: 'text' },
      { id: 'Col_O', key: 'owner', name: 'Owner', type: 'user' },
      { id: 'Col_D', key: 'due', name: 'Due Date', type: 'date' },
      {
        id: 'Col_S',
        key: 'status',
        name: 'Status',
        type: 'select',
        options: undefined,
        choices: [
          { value: 'Opt_NS', label: 'Not started', color: 'gray' },
          { value: 'Opt_IP', label: 'In progress', color: 'blue' },
          { value: 'Opt_SUB', label: 'Submitted', color: 'yellow' },
          { value: 'Opt_DONE', label: 'Done', color: 'green' },
          { value: 'Opt_BLK', label: 'Blocked', color: 'red' },
        ],
      } as never,
      { id: 'Col_DW', key: 'done_when', name: 'Done when', type: 'text' },
      { id: 'Col_PR', key: 'proof', name: 'Proof', type: 'attachment' },
      { id: 'Col_PL', key: 'proof_link', name: 'Proof link', type: 'link' },
    ]);

    expect(schema.taskColId).toBe('Col_T');
    expect(schema.dueColId).toBe('Col_D');
    expect(schema.statusLabelToValue.get('Submitted')).toBe('Opt_SUB');

    const parsed = parseSlackListItem(
      {
        id: 'Rec101',
        list_id: 'F_LIST_1',
        created_by: 'U_MGR',
        fields: [
          {
            column_id: 'Col_T',
            rich_text: [
              { elements: [{ elements: [{ type: 'text', text: 'Board deck' }] }] },
            ],
          },
          { column_id: 'Col_O', user: ['U_OMAR'] },
          { column_id: 'Col_D', date: ['2026-12-15'] },
          { column_id: 'Col_S', select: ['Opt_IP'] },
          { column_id: 'Col_DW', text: 'PDF uploaded' },
          { column_id: 'Col_PR', attachment: ['F_PROOF_1'] },
          { column_id: 'Col_PL', link: [{ original_url: 'https://github.com/org/repo/pull/9' }] },
        ],
      },
      'F_LIST_1',
      schema,
    );

    expect(parsed).toEqual({
      slackListId: 'F_LIST_1',
      slackItemId: 'Rec101',
      title: 'Board deck',
      ownerSlackId: 'U_OMAR',
      dueDate: '2026-12-15',
      status: 'In progress',
      doneWhen: 'PDF uploaded',
      proofLink: 'https://github.com/org/repo/pull/9',
      proofFileIds: ['F_PROOF_1'],
      createdBy: 'U_MGR',
    });

    expect(makeDateField(schema.dueColId, '2026-12-16')).toEqual({
      column_id: 'Col_D',
      date: ['2026-12-16'],
    });
    expect(makeSelectField(schema.statusColId, 'Done', schema)).toEqual({
      column_id: 'Col_S',
      select: ['Opt_DONE'],
    });
    expect(makeAttachmentField(schema.proofColId!, ['F_A'])).toEqual({
      column_id: 'Col_PR',
      attachment: ['F_A'],
    });
    expect(makeLinkField(schema.proofLinkColId!, 'https://example.com')).toEqual({
      column_id: 'Col_PL',
      link: [
        {
          original_url: 'https://example.com',
          display_as_url: true,
          display_name: 'https://example.com',
        },
      ],
    });
  });
});
