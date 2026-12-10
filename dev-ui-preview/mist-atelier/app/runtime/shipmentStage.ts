import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import type { FulfillmentShipment } from '../../../../server/src/shared/mistFulfillment';
import { isDomesticShipmentPure as isDomesticShipment } from '../../../../server/src/shared/mistWorkspacePure';

export type ShipmentStage = 'intake' | 'returned' | 'logistics' | 'business' | 'departure' | 'departed' | 'cancelled';
/** Explicit batch handoffs start logistics work at acceptance; logistics returns go back to business until re-submitted. */
export function shipmentStage(root: MistState, s: FulfillmentShipment): ShipmentStage {
  if (s.state === 'cancelled') return 'cancelled';
  if (s.state === 'departed') return 'departed';
  if (s.state === 'ready') return s.documentsSentAt || isDomesticShipment(root, s) ? 'departure' : 'business';
  if (s.handoff) return s.returned ? 'returned' : s.accepted ? 'logistics' : 'intake';
  const f = root.fulfillment;
  const touched = !!s.booking || f.packing.some(row => row.shipmentId === s.id) || f.documents.some(row => row.shipmentId === s.id && row.status !== 'void') || f.customs.some(row => row.shipmentId === s.id);
  return touched ? 'logistics' : 'intake';
}
