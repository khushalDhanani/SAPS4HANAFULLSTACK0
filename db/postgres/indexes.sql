-- PostgreSQL objects CDS cannot express. Applied by srv/common/databaseDeploy.js at every start; repeatable.

-- One ACTIVE assignment per identity: readers refuse a user who has two (DUPLICATE_ACTIVE_ASSIGNMENT).
CREATE UNIQUE INDEX IF NOT EXISTS ux_userrole_active ON saps4hana_authorization_UserRole
  (principalId, role_code, COALESCE(source, ''), COALESCE(sapSystemId, ''), COALESCE(sapClient, '')) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS ux_userscope_active ON saps4hana_authorization_UserScope
  (principalId, COALESCE(role_code, ''), dimension, code, COALESCE(source, ''), COALESCE(sapSystemId, ''), COALESCE(sapClient, '')) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS ux_rolescope_active ON saps4hana_authorization_RoleScope
  (role_code, dimension, code, COALESCE(source, ''), COALESCE(sapSystemId, ''), COALESCE(sapClient, '')) WHERE status = 'ACTIVE';

-- Read on every authorization decision, for all statuses.
CREATE INDEX IF NOT EXISTS ix_userrole_principal ON saps4hana_authorization_UserRole (principalId);
CREATE INDEX IF NOT EXISTS ix_userscope_principal ON saps4hana_authorization_UserScope (principalId);
-- Retention deletes by age.
CREATE INDEX IF NOT EXISTS ix_auditlog_occurred ON saps4hana_authorization_AuthorizationAuditLog (occurredAt);

-- Sessions: ended per user when SAP sync finds the user locked or expired; swept by age.
CREATE INDEX IF NOT EXISTS ix_appsession_username ON saps4hana_auth_AppSession (username);
CREATE INDEX IF NOT EXISTS ix_appsession_expires ON saps4hana_auth_AppSession (expiresAt);

-- Failed sign-in throttle counters: swept by expiry.
CREATE INDEX IF NOT EXISTS ix_apploginthrottle_expires ON saps4hana_auth_AppLoginThrottle (expiresAt);

-- Unused tables of the removed AI feature (db/ai/agent-session.cds).
CREATE INDEX IF NOT EXISTS ix_agentsession_user_updated ON saps4hana_ai_AgentSession (userId, updatedAt);
CREATE INDEX IF NOT EXISTS ix_agentmessage_session_seq ON saps4hana_ai_AgentMessage (session_id, seq);
CREATE INDEX IF NOT EXISTS ix_agentproposal_user_status ON saps4hana_ai_AgentProposal (userId, status);
