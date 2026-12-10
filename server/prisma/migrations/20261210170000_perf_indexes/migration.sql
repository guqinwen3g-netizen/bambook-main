-- Production high-frequency query composite & functional indexes (zero-destructive incremental migration).
-- All statements use CREATE INDEX IF NOT EXISTS without altering columns or data.

-- MistCommandReceipt: replay/idempotency & audit feed scans
CREATE INDEX IF NOT EXISTS "MistCommandReceipt_inputHash_createdAt_id_idx"
  ON "MistCommandReceipt"("inputHash", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "MistCommandReceipt_workspaceId_inputHash_createdAt_id_idx"
  ON "MistCommandReceipt"("workspaceId", "inputHash", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "MistCommandReceipt_workspaceId_actorId_inputHash_createdAt_id_idx"
  ON "MistCommandReceipt"("workspaceId", "actorId", "inputHash", "createdAt", "id");

-- UserAccount: platform admin lookup & case-insensitive email lookup
CREATE INDEX IF NOT EXISTS "UserAccount_platformRole_idx"
  ON "UserAccount"("platformRole");
CREATE INDEX IF NOT EXISTS "UserAccount_lower_email_idx"
  ON "UserAccount" (LOWER("email"));

-- AuditLog: company-scoped action & actor timeline queries
CREATE INDEX IF NOT EXISTS "AuditLog_companyId_action_createdAt_idx"
  ON "AuditLog"("companyId", "action", "createdAt");
CREATE INDEX IF NOT EXISTS "AuditLog_companyId_actorId_createdAt_idx"
  ON "AuditLog"("companyId", "actorId", "createdAt");

-- CompanyMember: active membership lookups by userId + status
CREATE INDEX IF NOT EXISTS "CompanyMember_userId_status_idx"
  ON "CompanyMember"("userId", "status");
