'use strict';

const cds = require('@sap/cds');
const { UserManagementAdapter } = require('../integration/s4hana/admin/UserManagementAdapter');
const lockNotifier = require('./lockNotifier');
const passwordExpiryNotifier = require('./passwordExpiryNotifier');

const {
  handleLockUser,
  handleUnlockUser,
  handleBulkLockEmailStatus,
} = require('./AdminUserLockHandler');

const {
  handleListUsers,
  handleGetUserDetail,
  handleRunIntegrationDiagnostics,
} = require('./AdminUserQueryHandler');

const {
  handleGetPasswordExpirySummary,
  handleGetPasswordExpiryList,
  handleGetPasswordExpiryMonitor,
} = require('./AdminPasswordExpiryHandler');

const {
  handleListAvailableRoles,
  handleAssignUserRole,
  handleRevokeUserRole,
} = require('./AdminUserRoleHandler');

/**
 * UserManagementService Handler
 *
 * Orchestrates listUsers, getUserDetail, lockUser and unlockUser, and answers for the lock monitor.
 * All actions require the Admin role (declared in service.cds).
 */
module.exports = class UserManagementService extends cds.ApplicationService {
  async init() {
    this._adapter = null;

    this.on('listUsers', this._handleListUsers.bind(this));
    this.on('getUserDetail', this._handleGetUserDetail.bind(this));
    this.on('lockUser', this._handleLockUser.bind(this));
    this.on('unlockUser', this._handleUnlockUser.bind(this));
    this.on('notifySapLock', this._handleNotifySapLock.bind(this));
    this.on('getLockMonitor', () => lockNotifier.monitorStatus());
    this.on('getBulkLockEmailStatus', this._handleBulkLockEmailStatus.bind(this));
    this.on('getPasswordExpirySummary', this._handleGetPasswordExpirySummary.bind(this));
    this.on('getPasswordExpiryList', this._handleGetPasswordExpiryList.bind(this));
    this.on('getPasswordExpiryMonitor', this._handleGetPasswordExpiryMonitor.bind(this));
    this.on('runIntegrationDiagnostics', this._handleRunIntegrationDiagnostics.bind(this));
    this.on('listAvailableRoles', this._handleListAvailableRoles.bind(this));
    this.on('assignUserRole', this._handleAssignUserRole.bind(this));
    this.on('revokeUserRole', this._handleRevokeUserRole.bind(this));

    lockNotifier.startJob(() => this._getJobAdapter());
    passwordExpiryNotifier.startJob(() => this._getJobAdapter());

    await super.init();
  }

  /**
   * Lock notification from SAP. The recorded actor is the authenticated caller (audit F-12): the request's
   * `lockedBy` is caller-supplied and is ignored, so a caller cannot record someone else as the one who locked.
   */
  async _handleNotifySapLock(req) {
    const { username, reason = '', ipAddress = '', fullName = '' } = req.data || {};
    const cleanUser = String(username || '').trim().toUpperCase();
    if (!cleanUser) return req.reject(400, 'username is required');
    const status = await lockNotifier.notifyAppLock({
      username: cleanUser,
      actor: req.user?.id || 'SAP_GUI',
      reason: reason || 'Locked in SAP',
      fullName,
      ipAddress: ipAddress || req._?.req?.ip || req.headers?.['x-forwarded-for'] || '',
    });
    return { ok: true, username: cleanUser, message: `Lock notification ${status}` };
  }

  _getAdapter() {
    if (!this._adapter) this._adapter = new UserManagementAdapter();
    return this._adapter;
  }

  /** The monitors run from timers with no user request, so they read SAP as the connection user; never use it for a request. */
  _getJobAdapter() {
    if (!this._jobAdapter) this._jobAdapter = new UserManagementAdapter({ systemCredentials: true });
    return this._jobAdapter;
  }

  async _handleListUsers(req) {
    return handleListUsers(this, req);
  }

  async _handleGetUserDetail(req) {
    return handleGetUserDetail(this, req);
  }

  async _handleLockUser(req) {
    return handleLockUser(this, req);
  }

  async _handleUnlockUser(req) {
    return handleUnlockUser(this, req);
  }

  async _handleBulkLockEmailStatus(req) {
    return handleBulkLockEmailStatus(req);
  }

  async _handleGetPasswordExpirySummary(req) {
    return handleGetPasswordExpirySummary(this._getAdapter(), req);
  }

  async _handleGetPasswordExpiryList(req) {
    return handleGetPasswordExpiryList(this._getAdapter(), req);
  }

  async _handleGetPasswordExpiryMonitor(req) {
    return handleGetPasswordExpiryMonitor(req);
  }

  async _handleRunIntegrationDiagnostics(req) {
    return handleRunIntegrationDiagnostics(req);
  }

  async _handleListAvailableRoles(req) {
    return handleListAvailableRoles(this, req);
  }

  async _handleAssignUserRole(req) {
    return handleAssignUserRole(this, req);
  }

  async _handleRevokeUserRole(req) {
    return handleRevokeUserRole(this, req);
  }
};
