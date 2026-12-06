const REQUEST_MARK = '\n【本次请求】\n';
const CONTEXT_HEADER = '【此前对话】\n';
export const TASK_HISTORY_TURNS = 6;
const CONTEXT_REPLY = 700;
export const TASK_INSTRUCTION_LIMIT = 4000;
const COMPOSED_INSTRUCTION_LIMIT = TASK_INSTRUCTION_LIMIT;

function textPrefix(value: string, limit: number) {
  const prefix = value.slice(0,limit);
  return prefix.length < value.length ? prefix.replace(/[\uD800-\uDBFF]$/u,'') : prefix;
}

export type TaskHistoryTurn = {
  state: string;
  instructions: string;
  result?: string;
  checkpoint?: string;
  questions?: ReadonlyArray<{ text?: string; answer?: string }>;
};

export function taskHistoryReplySummary(task: TaskHistoryTurn): string {
  const result = (task.result || '').trim();
  const checkpoint = (task.checkpoint || '').trim();
  const lastQuestion = task.questions?.at(-1);
  if (task.state === 'succeeded') return result;
  if (task.state === 'waiting_human') {
    const qText = lastQuestion?.text?.trim();
    const ans = lastQuestion?.answer?.trim();
    const detail = [qText ? `已提问：${qText}` : '', ans ? `本人已答复：${ans}` : '', checkpoint, result].filter(Boolean).join('；');
    return `（等待确认/答复）${detail || '等待本人补充信息'}`;
  }
  if (['running', 'queued', 'waiting_time', 'waiting_condition', 'paused'].includes(task.state)) {
    return `（进行中/${task.state}）${checkpoint || result || '正在办理中'}`;
  }
  if (task.state === 'failed' || task.state === 'cancelled') {
    return `（${task.state === 'cancelled' ? '已取消' : '未完成'}）${result || checkpoint || '上一轮未完成'}`;
  }
  return result || checkpoint;
}

/** 把此前几轮的问答与进行中任务摘要压成一段上下文，随本次请求一起交给任务；展示时用 splitTaskRequest 去掉。 */
export function composeTaskInstructions(history: ReadonlyArray<TaskHistoryTurn>, text: string): string {
  const message = text.trim();
  if (message.length > TASK_INSTRUCTION_LIMIT) throw new Error('问题超过 4000 字，请缩短后重试');
  let remaining = COMPOSED_INSTRUCTION_LIMIT - CONTEXT_HEADER.length - REQUEST_MARK.length - message.length;
  if (remaining <= 0) return message;

  const context: string[] = [];
  const turns = history
    .map(task => ({ task, reply: taskHistoryReplySummary(task) }))
    .filter(({ task, reply }) => Boolean(splitTaskRequest(task.instructions).trim()) && Boolean(reply))
    .slice(-TASK_HISTORY_TURNS)
    .reverse();
  for (const { task, reply } of turns) {
    const room = remaining - (context.length ? 1 : 0);
    if (room < 3) break;
    const historyText = `我：${textPrefix(splitTaskRequest(task.instructions), 600)}\n小竹：${textPrefix(reply, CONTEXT_REPLY)}`
      .split(REQUEST_MARK).join('\n〔本次请求〕\n');
    const item = textPrefix(historyText, room);
    context.unshift(item);
    remaining = room - item.length;
  }
  return context.length ? CONTEXT_HEADER + context.join('\n') + REQUEST_MARK + message : message;
}
export function splitTaskRequest(instructions: string): string {
  const at = instructions.indexOf(REQUEST_MARK);
  if (at < 0) return instructions;
  const prefix = instructions.slice(0,at);
  // Older instructions could have had their context header clipped before the separator.
  return instructions.startsWith(CONTEXT_HEADER) || CONTEXT_HEADER.startsWith(prefix)
    ? instructions.slice(at + REQUEST_MARK.length)
    : instructions;
}
