// Who wrote a prompt. Machine-made prompts are not the user's: a <task-notification>, a
// subagent's hand-back, a peer or channel message, a local-command record. The text is checked
// whatever the source says, since a hand-back can arrive as source 'user' and open with
// <system-reminder> blocks. A prompt of only reminders is machine too.

export const LEAD_REMINDERS = /^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)*\s*/
export const MACHINE_START =
  /^(?:<task-notification|Another Claude session sent a message|<agent-message|\[Subagent hand-back\]|<teammate-message|<channel-message|\[SYSTEM NOTIFICATION|<system-reminder|<local-command-|<command-)/

export const isMachinePrompt = (prompt: string): boolean => {
  const body = prompt.replace(LEAD_REMINDERS, '')
  return body === '' || MACHINE_START.test(body)
}
