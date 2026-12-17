// What a run says when it does not simply succeed (V3 feature 08 §7: "failures say what to do"). Codes are stored; the words are
// made here, so a wording change is not a migration. No message holds a title or a name.

export const SKIP_MESSAGES: Record<string, string> = {
  CONDITIONS_NOT_MET: "The conditions were not met, so nothing was done.",
  ITEM_GONE: "The task or note was deleted before this ran, so nothing was done.",
  DEPTH_LIMIT: "Stopped: this was set off by a chain of automations that is too long.",
  MISSED_WINDOW: "The scheduled time passed while the worker was not running, so it was skipped.",
  SUBJECT_REQUIRED: "This automation needs a task or note to act on, and none was chosen.",
  AUTOMATION_OFF: "The automation was turned off before this ran.",
  APPROVAL_REJECTED: "You rejected a step, so the rest was cancelled.",
  APPROVAL_EXPIRED:
    "A step waited for your approval for 7 days and expired, so the rest was cancelled.",
  RATE_CAP: "Stopped: the automation ran too often and was turned off.",
  CANCELLED_BY_USER: "You cancelled this run.",
};

export const ERROR_MESSAGES: Record<string, string> = {
  PROJECT_GONE: "The project no longer exists. Edit the automation to choose another.",
  TEMPLATE_GONE: "The template no longer exists. Edit the automation to choose another.",
  TEMPLATE_INVALID: "The template can't be used until it is opened and saved again in Templates.",
  TAG_GONE: "The tag no longer exists. Edit the automation to choose another.",
  SUBTASK_PROJECT: "A subtask stays in its task's project, so it can't be moved on its own.",
  NOT_A_TASK: "Only a task has a due date.",
  RETRIES_EXHAUSTED:
    "Something went wrong on our side and it kept failing. Try the run again later.",
  INVALID_DEFINITION:
    "The automation is not valid any more. Open it and fix the highlighted parts.",
  UNKNOWN: "This step failed. Try the run again, and if it keeps failing, edit the automation.",
};

export const DISABLED_MESSAGES: Record<string, string> = {
  USER: "Turned off.",
  RATE_CAP: "Turned off because it ran too often (more than 60 times an hour or 500 times a day).",
  REPEATED_FAILURE:
    "Turned off because its last 5 runs failed. Check the Activity tab, fix it and turn it on again.",
  INVALID: "Turned off because it is not valid any more. Open it to see what to fix.",
};

export const skipMessage = (code: string | null) =>
  code ? (SKIP_MESSAGES[code] ?? "This run was skipped.") : "This run was skipped.";
export const errorMessage = (code: string | null) =>
  code ? (ERROR_MESSAGES[code] ?? ERROR_MESSAGES.UNKNOWN!) : ERROR_MESSAGES.UNKNOWN!;

/** An error with a stable code and no retry: the run fails with a message that says what to do. */
export class StepError extends Error {
  constructor(readonly code: keyof typeof ERROR_MESSAGES | string) {
    super(code);
    this.name = "StepError";
  }
}
