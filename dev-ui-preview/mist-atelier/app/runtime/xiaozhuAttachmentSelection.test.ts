import { expect, it } from 'vitest';
import { TASK_ATTACHMENT_BYTES } from '../../../../server/src/shared/mistTaskAttachments';
import { attachmentSelectionSizeIssue, localAttachmentSelectionIssue } from './xiaozhuAttachmentSelection';

it('names an oversized original before evaluating batch limits', () => {
  const issue = localAttachmentSelectionIssue([], [
    { name: '报价.xlsx', size: 4 },
    { name: '照片.png', size: TASK_ATTACHMENT_BYTES + 1 },
  ]);
  expect(issue).toBe('本次附件未添加，照片.png 超过 8 MiB。');
});

it('counts current references and local files together at both limits', () => {
  const full = { name: '现有原件.pdf', size: TASK_ATTACHMENT_BYTES };
  const incoming = { name: '装箱.xlsx', size: 1 };
  expect(attachmentSelectionSizeIssue([full, full], [full])).toBeUndefined();
  expect(localAttachmentSelectionIssue([full, full, full], [incoming]))
    .toBe('本次附件未添加，合计超过 24 MiB。');
  const small = Array.from({ length: 5 }, () => ({ size: 1 }));
  expect(localAttachmentSelectionIssue(small, [incoming])).toBeUndefined();
  expect(localAttachmentSelectionIssue(small, [incoming, incoming]))
    .toBe('本次附件未添加，最多可附 6 个文件。');
});
