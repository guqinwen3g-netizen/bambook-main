-- Production high-frequency query composite & functional indexes (zero-destructive, zero-lock).
-- Execute during a reviewed DBA maintenance window via psql (outside an explicit transaction block):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/scripts/ops/sql/20261210-perf-indexes.sql
-- Uses CONCURRENTLY + IF NOT EXISTS to avoid blocking production reads/writes.

-- MistCommandReceipt: replay/idempotency & 4 background worker queue scans
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MistCommandReceipt_inputHash_createdAt_id_idx"
  ON "MistCommandReceipt"("inputHash", "createdAt", "id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MistCommandReceipt_workspaceId_inputHash_createdAt_id_idx"
  ON "MistCommandReceipt"("workspaceId", "inputHash", "createdAt", "id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MistCommandReceipt_workspaceId_actorId_inputHash_createdAt_id_idx"
  ON "MistCommandReceipt"("workspaceId", "actorId", "inputHash", "createdAt", "id");

-- UserAccount: platform admin lookup & case-insensitive email lookup
CREATE INDEX CONCURRENTLY IF NOT EXISTS "UserAccount_platformRole_idx"
  ON "UserAccount"("platformRole");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "UserAccount_lower_email_idx"
  ON "UserAccount" (LOWER("email"));

-- AuditLog: company-scoped action & actor timeline queries
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_companyId_action_createdAt_idx"
  ON "AuditLog"("companyId", "action", "createdAt");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_companyId_actorId_createdAt_idx"
  ON "AuditLog"("companyId", "actorId", "createdAt");

-- CompanyMember: active membership lookups by userId + status
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CompanyMember_userId_status_idx"
  ON "CompanyMember"("userId", "status");
