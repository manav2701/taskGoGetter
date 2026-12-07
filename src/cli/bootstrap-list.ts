import 'dotenv/config';
import { WebClient } from '@slack/web-api';
import { createCanonicalPulseList, ListSchemaCache } from '../slack/list-schema.js';

async function main(): Promise<void> {
  const botToken = process.env.SLACK_BOT_TOKEN;
  if (!botToken) {
    throw new Error('SLACK_BOT_TOKEN is required');
  }

  const web = new WebClient(botToken);
  const args = process.argv.slice(2);
  const createIdx = args.indexOf('--create');

  if (createIdx !== -1) {
    const listName = args[createIdx + 1] || 'Project Pulse Tasks';
    const { listId, schemaMap } = await createCanonicalPulseList(web, listName);
    console.info(`Created Slack List "${listName}"`);
    console.info(`PULSE_LIST_ID=${listId}`);
    console.info(
      'Columns:',
      schemaMap.rawColumns.map((c) => `${c.name} (${c.id}:${c.type})`).join(', '),
    );
    return;
  }

  const listId = process.env.PULSE_LIST_ID;
  if (!listId) {
    throw new Error(
      'Pass --create "List Name" to create a new Slack List, or set PULSE_LIST_ID to inspect an existing one.',
    );
  }

  const cache = new ListSchemaCache(web);
  const schemaMap = await cache.getSchema(listId, true);
  console.info(`Verified Slack List ${listId}`);
  console.info('Mapped columns:', {
    taskColId: schemaMap.taskColId,
    ownerColId: schemaMap.ownerColId,
    dueColId: schemaMap.dueColId,
    statusColId: schemaMap.statusColId,
    doneWhenColId: schemaMap.doneWhenColId,
    proofColId: schemaMap.proofColId,
    proofLinkColId: schemaMap.proofLinkColId,
  });
  console.info('Status choices:', Object.fromEntries(schemaMap.statusLabelToValue.entries()));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
