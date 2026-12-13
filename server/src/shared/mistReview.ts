/** Server-derived review tasks. They expose only the submitted business snapshot. */
export const REVIEW_ESCALATION_HOURS = 24;
export const REVIEW_ESCALATION_MS = REVIEW_ESCALATION_HOURS * 60 * 60 * 1000;

export type MistReviewEscalation = {
  reviewId: string;
  escalatedBy: string;
  escalatedByName: string;
  escalatedAt: string;
  reason: string;
  /** 提级对应的送审轮次时间戳；与当前任务 submittedAt 不一致时视为旧轮次残留，不再生效。 */
  submittedAt?: string;
  /** 原首顺位失活由顺位补位或全员失活兜底接替人发起的提级；读侧按实时有效首顺位复核。 */
  promotedPrimary?: boolean;
};

/**
 * 审批待办队列角色（审批资格与待办归属分离）：
 * - primary：第一顺位直管上属，默认进入「待我审批」；
 * - escalated：直管上属主动提级上报给更高层，进入更高层「待我审批」；
 * - overdue_escalated：提交满 24 小时未处理，自动提级进入更高层「待我审批」；
 * - higher_standby：更高层主管/总经理平时不刷屏进入「待我审批」，归入「下级待审」，但始终容许主动审批。
 */
export type MistReviewQueueRole = 'primary' | 'escalated' | 'overdue_escalated' | 'higher_standby';

export type MistReviewTask = {
  id:string; kind:'procurement'|'procurementAmendment'|'quotation'|'claim'|'order'|'payment'|'risk'|'productionIntake'|'qcConcession'|'stockCount'; entityId:string; title:string;
  requesterId:string; reviewerIds:string[]; status:'pending'|'approved'|'rejected'; submittedAt:string;
  requiredPermission:string; fileIds?:string[];
  /** Position in the source object's submission history, before hiding withdrawn rounds. */
  roundNumber?:number;
  /** 批准时是否须当场手写签字（listReviews 按审批类型给出，见 mistSignatures）。 */
  signatureRequired?:boolean; target:{view:string;id:string}; details:Array<{label:string;value:string}>;
  /** 已处理事项的决定：经办人、时间与意见（取自原业务记录，不另存）。 */
  decision?:{actor:string;at:string;note?:string};
};

/**
 * 统一解析某次待审任务的有效审批人（安全底线 + 冻结全员失活接替防死锁）：
 * - 先在冻结名单中按原顺位保留当前仍在职且持有有效审批资格的人（并剔除 excludedIds）；
 * - 只要冻结名单中仍有至少 1 位有效审批人，严守冻结名单约束，绝不触发兜底（且原首顺位失活时下一有效顺位自动升至首位）；
 * - 仅当冻结名单已全员失活（交集为空）时，自动启用当前实时解析出的接替审批人（严格排除 fallbackExcludedIds，如申请人本人、付款已签人）。
 */
export function resolveEffectiveReviewers(
  frozenReviewerIds: readonly string[],
  currentReviewerIds: readonly string[],
  options?: {
    excludedIds?: readonly (string | undefined)[];
    fallbackExcludedIds?: readonly (string | undefined)[];
  },
): { reviewerIds: string[]; fallbackActive: boolean } {
  const excluded = new Set((options?.excludedIds || []).filter((id): id is string => typeof id === 'string' && !!id.trim()));
  const fallbackExcluded = new Set([
    ...excluded,
    ...(options?.fallbackExcludedIds || []).filter((id): id is string => typeof id === 'string' && !!id.trim()),
  ]);
  const current = [...new Set(currentReviewerIds.filter(id => typeof id === 'string' && !!id.trim() && !excluded.has(id)))];
  const currentSet = new Set(current);
  const activeFrozen = [...new Set(frozenReviewerIds.filter(id => typeof id === 'string' && !!id.trim() && !excluded.has(id) && currentSet.has(id)))];
  if (activeFrozen.length > 0) {
    return { reviewerIds: activeFrozen, fallbackActive: false };
  }
  const fallback = current.filter(id => !fallbackExcluded.has(id));
  return { reviewerIds: fallback, fallbackActive: fallback.length > 0 };
}

/** 判定提级记录对当前审批轮次与当前第一顺位审批人是否有效（老记录无 submittedAt 时向后兼容，仍须匹配当前首顺位审批人）。 */
export function isActiveReviewEscalation(
  task: Pick<MistReviewTask, 'reviewerIds' | 'submittedAt'>,
  escalation?: MistReviewEscalation,
  options?: { strictPrimary?: boolean },
): boolean {
  if (!escalation || !escalation.escalatedBy) return false;
  if (escalation.submittedAt && escalation.submittedAt !== task.submittedAt) return false;
  if (!options?.strictPrimary && escalation.promotedPrimary) return true;
  return escalation.escalatedBy === task.reviewerIds[0];
}

/** 判定当前账号对某条待审批事项的队列角色；不具备审批资格或非待审返回 null。 */
export function resolveReviewQueueRole(
  task: Pick<MistReviewTask, 'reviewerIds' | 'submittedAt' | 'status'>,
  actorId: string,
  nowMs: number,
  escalation?: MistReviewEscalation,
): MistReviewQueueRole | null {
  if (task.status !== 'pending' || !actorId || !task.reviewerIds.includes(actorId)) return null;
  if (task.reviewerIds[0] === actorId) return 'primary';
  if (isActiveReviewEscalation(task, escalation, { strictPrimary: true })) return 'escalated';
  const submittedMs = Date.parse(task.submittedAt || '');
  if (Number.isFinite(submittedMs) && nowMs - submittedMs >= REVIEW_ESCALATION_MS) return 'overdue_escalated';
  return 'higher_standby';
}

/** 第一顺位直管上属在存在更高层审批人且本轮当前层级尚未提级时，可主动提级上报。 */
export function canEscalateReview(
  task: Pick<MistReviewTask, 'reviewerIds' | 'submittedAt' | 'status'>,
  actorId: string,
  escalation?: MistReviewEscalation,
): boolean {
  return task.status === 'pending' && !!actorId && task.reviewerIds[0] === actorId && task.reviewerIds.length > 1 && !isActiveReviewEscalation(task, escalation, { strictPrimary: true });
}

/** 只在有经办人和时间时给出决定，空串一律不显示。 */
export function reviewDecision(actor:unknown,at:unknown,note?:unknown):MistReviewTask['decision']{
  if(typeof actor!=='string'||!actor.trim()||typeof at!=='string'||!at.trim())return undefined;
  return {actor:actor.trim(),at,...(typeof note==='string'&&note.trim()?{note:note.trim()}:{})};
}
