/** 往来冻结与归档：关系档案冻结或归档后，关联客户/供应商禁止新增业务承诺与外发风险敞口。只读类型依赖，不引入循环。 */
type HoldRelation = { id?: string; customerId: string; supplierId: string; name: string; status?: string; hold?: { reason: string; at: string; actor: string } | null };
type HoldState = { market?: { relations?: HoldRelation[] } };
export function relationHoldReason(state: HoldState, ref: { customerId?: string; supplierId?: string }, hideName = false): string {
  const r = (state.market?.relations || []).find(x => x.hold && ((ref.customerId && x.customerId === ref.customerId) || (ref.supplierId && x.supplierId === ref.supplierId)));
  return r?.hold ? (hideName ? `关联往来已冻结：${r.hold.reason}` : `${r.name} 往来已冻结：${r.hold.reason}`) : '';
}

export function supplierRelationArchivedReason(state: HoldState, supplierId: string, hideSupplierName = false): string {
  if (!supplierId) return '';
  const r = (state.market?.relations || []).find(x => x.supplierId === supplierId && x.status === 'archived');
  if (!r) return '';
  return hideSupplierName ? '关联供应商关系档案已归档，请先恢复后再操作' : `${r.name} 关系档案已归档，请先恢复后再操作`;
}

/** 信用冻结下的出运放行：冻结客户的出运须有部门主管批准、尚未用过的「带风险放行」，每次批准只放行一票。 */
type ReleaseRisk = { id: string; signalKey?: string; state: string; release?: { escalationId: string; approvedBy: string; at: string; note: string; shipmentId?: string } };
export function heldShipmentRelease(state: HoldState & { platform?: { risks?: ReleaseRisk[] } }, customerId: string): { held: string; risk?: ReleaseRisk } {
  const r = (state.market?.relations || []).find(x => x.hold && x.customerId === customerId);
  if (!r?.hold) return { held: '' };
  // An unused approval from a previous freeze is not authority for a new hold.
  // Keep the historical approval intact; only approvals made during this hold qualify.
  const risk = (state.platform?.risks || []).find(x => x.signalKey === 'relation-hold:' + r.id && x.state !== 'Resolved' && !!x.release && !x.release.shipmentId && Date.parse(x.release.at) >= Date.parse(r.hold!.at));
  return { held: `${r.name} 往来已冻结：${r.hold.reason}`, risk };
}
