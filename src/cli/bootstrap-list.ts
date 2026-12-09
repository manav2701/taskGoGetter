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
    const nameTokens: string[] = [];
    for (let i = createIdx + 1; i < args.length; i += 1) {
      if (args[i]!.startsWith('--')) break;
      nameTokens.push(args[i]!);
    }
    const listName = nameTokens.join(' ').trim() || 'Project Pulse Tasks';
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
      'Pass --create "List Name" to create a new Slack List, or set PULSE_LIST_ID to inspect/share an existing one.',
    );
  }

  const shareUserIdx = args.indexOf('--share-user');
  if (shareUserIdx !== -1) {
    const userIds = (args[shareUserIdx + 1] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (userIds.length === 0) {
      throw new Error('Usage: npm run list:bootstrap -- --share-user U123[,U456]');
    }
    const notUsers = userIds.filter((id) => !/^[UW][A-Z0-9]+$/.test(id));
    if (notUsers.length > 0) {
      throw new Error(
        `Not a Slack user id: ${notUsers.join(', ')}. User ids start with U or W (profile -> More -> Copy member ID); D... is a DM channel.`,
      );
    }
    // Slack accepts a single user per call, so grant one at a time.
    for (const userId of userIds) {
      await web.slackLists.access.set({
        list_id: listId,
        access_level: 'write',
        user_ids: [userId],
      });
      console.info(`Granted write access on ${listId} to user ${userId}`);
    }
  }

  const shareChannelIdx = args.indexOf('--share-channel');
  if (shareChannelIdx !== -1) {
    const channelIds = (args[shareChannelIdx + 1] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (channelIds.length === 0) {
      throw new Error('Usage: npm run list:bootstrap -- --share-channel C123[,C456]');
    }
    for (const channelId of channelIds) {
      await web.slackLists.access.set({
        list_id: listId,
        access_level: 'write',
        channel_ids: [channelId],
      });
      console.info(`Granted write access on ${listId} to channel ${channelId}`);
    }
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

main().catch((err: unknown) => {
  console.error(err);
  const data = (err as { data?: { response_metadata?: { messages?: string[] } } })?.data;
  if (data?.response_metadata?.messages?.length) {
    console.error('Slack API details:', data.response_metadata.messages);
  }
  process.exitCode = 1;
});
