import { isTaskAttachment, TASK_ATTACHMENT_BYTES, TASK_ATTACHMENT_COUNT, TASK_ATTACHMENT_TOTAL_BYTES } from '../../../../server/src/shared/mistTaskAttachments';
import { ui, uiText } from '../../../../services/interfaceLanguage';

type SizedAttachment = { size: number };
type NamedAttachment = SizedAttachment & { name: string };
const MIB = 1024 * 1024;

export function attachmentSelectionSizeIssue(existing: readonly SizedAttachment[], incoming: readonly NamedAttachment[]) {
  for (const file of incoming) {
    if (file.size <= 0) return ui`本次附件未添加，${file.name} 是空文件。`;
    if (file.size > TASK_ATTACHMENT_BYTES) return ui`本次附件未添加，${file.name} 超过 ${TASK_ATTACHMENT_BYTES / MIB} MiB。`;
  }
  if (existing.length + incoming.length > TASK_ATTACHMENT_COUNT)
    return ui`本次附件未添加，最多可附 ${TASK_ATTACHMENT_COUNT} 个文件。`;
  if ([...existing, ...incoming].reduce((total, file) => total + file.size, 0) > TASK_ATTACHMENT_TOTAL_BYTES)
    return ui`本次附件未添加，合计超过 ${TASK_ATTACHMENT_TOTAL_BYTES / MIB} MiB。`;
  if (existing.some(file => !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > TASK_ATTACHMENT_BYTES))
    return uiText('附件无法核对，请重新选择后再试');
}

export function localAttachmentSelectionIssue(existing: readonly SizedAttachment[], incoming: readonly NamedAttachment[]) {
  const unsupported = incoming.find(file => !isTaskAttachment(file.name));
  if (unsupported) return ui`本次附件未添加，${unsupported.name} 的格式暂不支持。`;
  return attachmentSelectionSizeIssue(existing, incoming);
}
