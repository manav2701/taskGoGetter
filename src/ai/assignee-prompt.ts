import type { TaskPriority, TaskSubtask } from '../types/domain.js';

export interface AssigneePromptTaskInput {
  title: string;
  company?: string | null;
  dueDate?: string | null;
  priority?: TaskPriority | string | null;
  description?: string | null;
  subtasks?: Array<Pick<TaskSubtask, 'title' | 'done'>> | null;
  doneWhen?: string | null;
}

/**
 * Generates a ready-to-paste prompt an assignee can give their own AI assistant
 * (ChatGPT, Claude, Gemini, etc.) so it produces BOTH the downloadable deliverable file
 * AND a verifiable transcript of the prompts, steps, and AI work performed.
 */
export function buildAssigneeAiWorkPrompt(
  task: AssigneePromptTaskInput,
  assigneeName?: string | null,
): string {
  const companyLine = task.company ? `${task.company}` : 'AH Holdings (General)';
  const dueLine = task.dueDate ?? 'Not specified';
  const priLine = (task.priority ?? 'normal').toUpperCase();
  const subtasks = task.subtasks ?? [];
  const checklistBlock =
    subtasks.length > 0
      ? subtasks.map((s, idx) => `${idx + 1}. ${s.title}`).join('\n')
      : 'No separate subtasks listed — satisfy the main task scope and Done When criteria completely.';

  return [
    'You are helping me complete a delegated work task. Follow ALL instructions carefully and package your output so it can be uploaded directly to our manager for verification.',
    '',
    '=== TASK BRIEF (AS ASSIGNED) ===',
    `Company: ${companyLine}`,
    ...(assigneeName ? [`Assignee: ${assigneeName}`] : []),
    `Task Title: ${task.title}`,
    `Priority: ${priLine}`,
    `Due Date: ${dueLine}`,
    `Scope / Brief: ${task.description?.trim() || 'See task title and Done When criteria below.'}`,
    'Checklist / Subtasks:',
    checklistBlock,
    `Done When (Verification Criteria): ${task.doneWhen?.trim() || 'Verified final deliverable covering the full task brief.'}`,
    '',
    '=== REQUIRED OUTPUTS (MUST PROVIDE BOTH) ===',
    '1. DOWNLOADABLE DELIVERABLE FILE:',
    '   - Generate and provide a clean downloadable file (preferred: .pdf, .xlsx, .docx, .md, or .txt) containing the complete, finished deliverable.',
    '   - Match the Done When criteria and address every checklist item above with real, verifiable specifics (do not leave placeholders or unfinished sections).',
    '',
    '2. AI WORK & SESSION TRANSCRIPT (MUST INCLUDE):',
    '   - Either include a dedicated final appendix titled "AI Work & Prompt Transcript" inside the downloadable file OR generate a second downloadable transcript file (.md or .pdf).',
    '   - The transcript MUST record:',
    '     a) The original task brief exactly as given above.',
    '     b) Every prompt I gave you in this session, followed by a faithful log of each step, key reasoning/decisions, calculations/edits made, and any URLs or sources used.',
    '     c) Checklist Verification Matrix: list every subtask and the Done When criteria above, showing status (Done / Needs Human Check) and where it is fulfilled in the file.',
    '     d) Honest Caveats / Human Checks Required: clearly flag anything I must review, sign off on, or verify manually before submitting.',
    '',
    'First ask me only if any critical real-world data/credentials are missing; otherwise execute end-to-end and give me the downloadable file(s) ready to attach in Slack.',
  ].join('\n');
}
