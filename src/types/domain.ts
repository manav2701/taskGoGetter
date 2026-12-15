export const TASK_STATUSES = [
  'Not started',
  'In progress',
  'Submitted',
  'Done',
  'Blocked',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const COMPANIES = ['FCB Academy UAE', 'Esqyre', 'Fractur'] as const;

export type CompanyName = (typeof COMPANIES)[number];

export const TASK_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;

export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface TaskSubtask {
  id: string;
  title: string;
  done: boolean;
}

export interface TaskRecord {
  slackListId: string;
  slackItemId: string;
  title: string;
  ownerSlackId: string | null;
  dueDate: string | null; // YYYY-MM-DD in Asia/Dubai
  dueTime?: string | null; // HH:MM (24h in Asia/Dubai)
  status: TaskStatus;
  doneWhen: string | null;
  company?: string | null;
  teamId?: number | null;
  priority?: TaskPriority;
  description?: string | null;
  subtasks?: TaskSubtask[];
  tags?: string[];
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
  dueTime?: string | null;
  status: TaskStatus;
  doneWhen: string | null;
  company?: string | null;
  teamId?: number | null;
  priority?: TaskPriority;
  description?: string | null;
  subtasks?: TaskSubtask[];
  tags?: string[];
  proofLink: string | null;
  proofFileIds: string[];
  createdBy: string | null;
}

export type RungNumber = 0 | 1 | 2 | 3 | 4 | 5;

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
  aiScore?: number | null;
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

export interface SlackCustomFieldValue {
  label: string;
  value: string;
}

export type DashboardRole = 'manager' | 'member';

export interface PersonRecord {
  slackUserId: string;
  displayName: string;
  realName: string | null;
  email: string | null;
  tz: string;
  active: boolean;
  onLeaveUntil: string | null; // YYYY-MM-DD
  dashboardRole?: DashboardRole;
  companies?: string[];
  roleTitle?: string | null;
  phone?: string | null;
  altEmails?: string[];
  handle?: string | null;
  tzLabel?: string | null;
  avatarUrl?: string | null;
  statusText?: string | null;
  statusEmoji?: string | null;
  department?: string | null;
  startDate?: string | null;
  pronouns?: string | null;
  isAdmin?: boolean;
  isOwner?: boolean;
  customFields?: Record<string, SlackCustomFieldValue>;
  profileSyncedAt?: Date | null;
  updatedAt: Date;
}

export interface ContactRecord {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  roleTitle: string | null;
  companies: string[];
  slackUserId: string | null;
  notes: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaskCommentRecord {
  id: number;
  taskId: string;
  authorId: string | null;
  authorName: string;
  body: string;
  createdAt: Date;
}

export type RecurringCadence = 'daily_workdays' | 'weekly' | 'monthly';

export interface RecurringRule {
  id: number;
  slackListId: string;
  title: string;
  ownerSlackId: string | null;
  doneWhen: string;
  company?: string | null;
  priority?: TaskPriority;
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
  dueTime?: string | null; // HH:MM (24h in Asia/Dubai)
  dateNote: string | null;
  doneWhen: string;
  company?: string | null;
  priority?: TaskPriority;
  description?: string;
  subtasks?: string[];
  wasElaborated?: boolean;
  confidence: number;
}

export interface SessionUser {
  email: string;
  name: string;
  picture?: string | null;
  slackUserId?: string | null;
  companies: string[];
  isManager: boolean;
}

export const LEAVE_TYPES = [
  'Annual',
  'Sick',
  'Personal',
  'Unpaid',
  'Remote / WFH',
  'Public Holiday',
] as const;

export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_STATUSES = ['Approved', 'Pending', 'Rejected', 'Cancelled'] as const;

export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

export interface LeaveEntryRecord {
  id: number;
  slackUserId: string;
  personName: string;
  personEmail: string | null;
  companies: string[];
  roleTitle: string | null;
  avatarUrl: string | null;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD inclusive
  leaveType: LeaveType;
  status: LeaveStatus;
  note: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}
