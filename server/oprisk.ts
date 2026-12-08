// How risky each kind of AI change is, and what approving it does, in plain words. Shared by the approval queue
// (risk chip, "If you approve" line), agent freedom levels (agents on "safe" make low-risk changes directly) and docs.
// Unknown ops count as high, so a new write op asks first until it is listed here.

export type Risk = 'low' | 'medium' | 'high';

const LOW = new Set(['createItem', 'quickAdd', 'snoozeItem', 'checkDayEntry', 'updateDayPlan', 'fitDayToLogged', 'autoSchedule', 'setDayMinutes',
  'createBoard', 'updateBoard', 'boardFromItems', 'requestBoardChange', 'suggestWork',
  'addRepeat', 'updateRepeat', 'reorderRepeats', 'checkRepeat']);
const MEDIUM = new Set(['updateItem', 'archiveItem', 'restoreItem', 'routine', 'applyPlan', 'applyToChildren', 'importItems', 'upsertExternal', 'fromEmail', 'fileTask',
  'createSprint', 'updateSprint', 'rolloverSprint', 'createView', 'updateView', 'reorderViews', 'createTemplate', 'updateTemplate', 'saveItemTemplate', 'saveProjectTemplate',
  'saveViewTemplate', 'useItemTemplate', 'useViewTemplate', 'boardToTasks', 'runBoard', 'boardRunAction', 'createSubspace', 'boardsBySop', 'importBoard',
  'event.create', 'event.update']);
/** Item fields an agent on "safe" may change without asking. Moving spaces, deleting text and the rest ask first. */
const SAFE_FIELDS = new Set(['status', 'priority', 'due', 'start', 'estimate', 'tags', 'assignees', 'sprintId', 'fields', 'title', 'body', 'type', 'worker']);

export function opRisk(op: string, args: unknown[] = []): Risk {
  if (op === 'updateItem') {
    const patch = (args[1] ?? {}) as Record<string, unknown>;
    const keys = Object.keys(patch).filter(k => k !== 'actor');
    if (!keys.length) return 'low';
    if (keys.some(k => !SAFE_FIELDS.has(k))) return 'medium';
    if (typeof patch.body === 'string' && patch.body.trim() === '') return 'medium';
    return 'low';
  }
  if (op === 'createItem' || op === 'quickAdd') return 'low';
  if (LOW.has(op)) return 'low';
  if (MEDIUM.has(op)) return 'medium';
  return 'high';
}

export const RISK_LABEL: Record<Risk, string> = {low: 'Low risk', medium: 'Check it', high: 'High risk'};

/** One line: what happens when a person approves this kind of change. No AI call, so it costs nothing to show. */
export function explainOp(op: string): string {
  const x: Record<string, string> = {
    createItem: 'Creates the task now, in the space shown.',
    quickAdd: 'Creates the task now from the text shown.',
    updateItem: 'Changes the task fields shown (before and after below). Undo from History.',
    deleteItem: 'Moves the task and its subitems to the trash. Restore from History.',
    archiveItem: 'Archives the task (hidden from views, kept in Parked).',
    restoreItem: 'Brings the task back from the archive.',
    snoozeItem: 'Hides the task until the date shown.',
    routine: 'Changes the repeat rule of the routine.',
    applyPlan: 'Moves start and due dates for the tasks listed.',
    applyToChildren: 'Changes every subitem of the task the same way.',
    importItems: 'Creates every task in the list.',
    suggestWork: 'Creates the task for the person shown, with the agent on it.',
    'event.create': 'Schedules the meeting and sends invitations to the attendees.',
    'event.update': 'Changes the meeting; attendees are told.',
    'event.delete': 'Cancels the meeting; attendees are told.',
    createSprint: 'Creates the sprint.', updateSprint: 'Changes the sprint.', rolloverSprint: 'Moves unfinished work to the next sprint.', deleteSprint: 'Deletes the sprint.',
    createView: 'Adds the view tab for everyone.', updateView: 'Changes the view for everyone.', deleteView: 'Deletes the view for everyone.',
    updateProject: 'Changes the space settings for everyone.', createProject: 'Creates a new space.', deleteProject: 'Deletes the whole space.',
    mergePeople: 'Merges two team members into one. Cannot be undone.',
    setWebhooks: 'Changes where Cadence sends data outside.', triggerHook: 'Sends data to an outside URL.',
    revert: 'Undoes an earlier change.', installPack: 'Installs templates into the workspace.',
    updateDayPlan: 'Changes the day plan shown.', addRepeat: 'Adds a daily repeat to the day planner.', updateRepeat: 'Changes a daily repeat.',
    removeRepeat: 'Deletes a daily repeat and its streak.', reorderRepeats: 'Reorders the daily repeats.', checkRepeat: 'Checks a daily repeat off for the day.', checkDayEntry: 'Checks a line off on the day plan.',
    createBoard: 'Creates the whiteboard.', updateBoard: 'Changes the whiteboard.', deleteBoard: 'Deletes the whiteboard.',
    boardToTasks: 'Creates tasks from the whiteboard.', runBoard: 'Runs the whiteboard workflow.',
  };
  return x[op] ?? 'Makes the change shown, in your name.';
}
