export const TASK_STATUSES = [
  'Not started',
  'In progress',
  'Submitted',
  'Done',
  'Blocked',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface TaskRecord {
  slackListId: string;
  slackItemId: string;
  title: string;
  ownerSlackId: string | null;
  dueDate: string | null; // YYYY-MM-DD in Asia/Dubai
  status: TaskStatus;
  doneWhen: string | null;
  proofLink: string | null;
  proofFileIds: string[];
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  archived: boolean;
}

export interface UpsertTaskInput {
  slackListId: string;
  slackItemId: string;
  title: string;
  ownerSlackId: string | null;
  dueDate: string | null;
  status: TaskStatus;
  doneWhen: string | null;
  proofLink: string | null;
  proofFileIds: string[];
  createdBy: string | null;
}

export type RungNumber = 0 | 1 | 2 | 3 | 4;

export interface NudgeRecord {
  id: number;
  taskId: string;
  rung: RungNumber;
  dueDateSnapshot: string;
  sentAt: Date;
  slackTs: string | null;
  channelId: string | null;
  snoozedUntil: Date | null;
  dryRun: boolean;
}

export type ProofKind = 'file' | 'link' | 'declared';

export interface ProofRecord {
  id: number;
  taskId: string;
  kind: ProofKind;
  slackFileId: string | null;
  sha256: string | null;
  originalFilename: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  url: string | null;
  note: string | null;
  submittedBy: string;
  submittedAt: Date;
  dmChannelId: string | null;
  dmThreadTs: string | null;
}

export type VerdictTier = 'machine' | 'assisted' | 'declared';
export type VerdictOutcome = 'approved' | 'needs_review' | 'unverified' | 'sent_back';
export type MeetsCriteria = 'yes' | 'partially' | 'no' | 'cannot_tell';

export interface VerdictRecord {
  id: number;
  proofId: number;
  taskId: string;
  tier: VerdictTier;
  outcome: VerdictOutcome;
  meetsCriteria: MeetsCriteria | null;
  confidence: number | null;
  model: string | null;
  summary: string;
  reasoning: string;
  missing: string | null;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  decidedAt: Date;
  humanOverride: boolean;
  overriddenBy: string | null;
}

export interface PersonRecord {
  slackUserId: string;
  displayName: string;
  realName: string | null;
  email: string | null;
  tz: string;
  active: boolean;
  onLeaveUntil: string | null; // YYYY-MM-DD
  updatedAt: Date;
}

export type RecurringCadence = 'daily_workdays' | 'weekly' | 'monthly';

export interface RecurringRule {
  id: number;
  slackListId: string;
  title: string;
  ownerSlackId: string | null;
  doneWhen: string;
  cadence: RecurringCadence;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  leadDays: number;
  active: boolean;
  lastGeneratedForDate: string | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface DraftTaskProposal {
  title: string;
  ownerHint: string;
  resolvedOwnerId: string | null;
  ownerMatchNote: string | null;
  dueDate: string | null; // YYYY-MM-DD
  dateNote: string | null;
  doneWhen: string;
  confidence: number;
}
