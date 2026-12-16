import { App, LogLevel, SocketModeReceiver } from '@slack/bolt';
import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import type { TaskSweeper } from '../engine/sweeper.js';
import type { ProofPipeline } from '../proof/pipeline.js';
import type { PulseSlackClient } from './client.js';
import type { SlackListRepo } from './list-repo.js';
import { registerActionHandlers } from './handlers/actions.js';
import { registerCommandHandlers } from './handlers/commands.js';
import { registerHomeHandlers } from './handlers/home.js';
import { registerMessageHandlers } from './handlers/messages.js';
import { registerModalHandlers } from './handlers/modals.js';

export interface SocketHealthState {
  connected: boolean;
  lastConnectedAt: Date | null;
  lastDisconnectedAt: Date | null;
  reconnectCount: number;
}

export function createBoltApp(deps: {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  ai: AiRouter;
  sweeper: TaskSweeper;
  proofPipeline: ProofPipeline;
}): { app: App; receiver: SocketModeReceiver; socketHealth: SocketHealthState } {
  const socketHealth: SocketHealthState = {
    connected: false,
    lastConnectedAt: null,
    lastDisconnectedAt: null,
    reconnectCount: 0,
  };

  const receiver = new SocketModeReceiver({
    appToken: deps.config.SLACK_APP_TOKEN,
    logLevel: deps.config.NODE_ENV === 'production' ? LogLevel.INFO : LogLevel.DEBUG,
  });

  receiver.client.on('connected', () => {
    if (socketHealth.lastConnectedAt !== null) {
      socketHealth.reconnectCount += 1;
    }
    socketHealth.connected = true;
    socketHealth.lastConnectedAt = new Date();
    console.info('[socket-mode] connected to Slack');
  });

  receiver.client.on('disconnected', () => {
    socketHealth.connected = false;
    socketHealth.lastDisconnectedAt = new Date();
    console.warn('[socket-mode] disconnected from Slack');
    void recordAppEvent(deps.db, {
      level: 'warn',
      category: 'socket_mode',
      message: 'Socket Mode websocket disconnected',
    }).catch(() => undefined);
  });

  const app = new App({
    token: deps.config.SLACK_BOT_TOKEN,
    signingSecret: deps.config.SLACK_SIGNING_SECRET,
    receiver,
  });

  app.error(async (error) => {
    console.error('[bolt] unhandled error:', error);
    await recordAppEvent(deps.db, {
      level: 'error',
      category: 'bolt_error',
      message: error instanceof Error ? error.message : String(error),
    }).catch(() => undefined);
  });

  registerActionHandlers(app, {
    config: deps.config,
    db: deps.db,
    slack: deps.slack,
    listRepo: deps.listRepo,
  });

  registerModalHandlers(app, {
    config: deps.config,
    db: deps.db,
    slack: deps.slack,
    listRepo: deps.listRepo,
    proofPipeline: deps.proofPipeline,
  });

  registerCommandHandlers(app, {
    config: deps.config,
    db: deps.db,
    slack: deps.slack,
    ai: deps.ai,
    sweeper: deps.sweeper,
  });

  registerMessageHandlers(app, {
    config: deps.config,
    db: deps.db,
    slack: deps.slack,
    listRepo: deps.listRepo,
    ai: deps.ai,
    proofPipeline: deps.proofPipeline,
  });

  registerHomeHandlers(app, {
    config: deps.config,
    db: deps.db,
    slack: deps.slack,
    listRepo: deps.listRepo,
    ai: deps.ai,
    proofPipeline: deps.proofPipeline,
  });

  return { app, receiver, socketHealth };
}
