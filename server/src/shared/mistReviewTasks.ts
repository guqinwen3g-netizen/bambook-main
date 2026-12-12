/**
 * Pure read-only review task aggregator for Mist approvals.
 * Aggregates the 8 domain `get*Reviews` functions without importing the central
 * `mistWorkspace.ts` command executor or demo seeds, keeping frontend bundles lean.
 */
import { getFulfillmentReviews } from './mistFulfillment';
import { getMarketReviews } from './mistMarket';
import { getOrderGovernanceReviews } from './mistOrderGovernance';
import { getPayableReviews } from './mistPayables';
import { getPlatformReviews } from './mistPlatform';
import { getProductionIntakeReviews } from './mistProductionIntake';
import { getQcConcessionReviews } from './mistQcDisposition';
import type { MistReviewTask } from './mistReview';
import { getStockCountReviews } from './mistStockOperations';
import type { MistState } from './mistWorkspace';

export function getMistReviewTasks(state: MistState): MistReviewTask[] {
  return [
    ...getOrderGovernanceReviews(state),
    ...getFulfillmentReviews(state),
    ...getProductionIntakeReviews(state),
    ...getQcConcessionReviews(state),
    ...getStockCountReviews(state),
    ...getMarketReviews(state),
    ...getPlatformReviews(state),
    ...getPayableReviews(state),
  ];
}
