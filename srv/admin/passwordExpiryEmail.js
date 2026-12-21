'use strict';

/**
 * Builds Aether-branded Password Expiry Notification HTML & Plain-Text emails.
 * Pure rendering: zero network, SAP, or database dependencies.
 * All dynamic SAP attributes, usernames, and reasons are strictly escaped with escapeHtml.
 */

const LOGO_URL = 'https://myapp.airis.co.in/src/app/ClientResources/Airis/AeElementally.png';

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const oneLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();

/**
 * Formats an 8-character SAP DATS 'YYYYMMDD' into 'YYYY-MM-DD'.
 */
function formatDisplayDate(raw) {
  if (!raw) return '-';
  const s = String(raw).trim();
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return s;
}

/**
 * Maps password status to badge label and color.
 */
function statusBadge(status) {
  switch (status) {
    case 'expired':
      return { label: 'EXPIRED', color: '#DC2626', bg: '#FEE2E2' };
    case 'expiring_soon':
      return { label: 'EXPIRING SOON', color: '#D97706', bg: '#FEF3C7' };
    case 'initial':
      return { label: 'INITIAL PASSWORD', color: '#7C3AED', bg: '#EDE9FE' };
    case 'exempt':
      return { label: 'EXEMPT', color: '#4B5563', bg: '#F3F4F6' };
    default:
      return { label: 'ACTIVE', color: '#16A34A', bg: '#DCFCE7' };
  }
}

/**
 * Opens the Sub-User Master screen with password filter.
 */
function adminLink(appUrl, filter = 'expiring') {
  const base = String(appUrl || '').trim().replace(/#.*$/, '');
  if (!base) return '';
  return `${base}#/dashboard/user-master?filter=${encodeURIComponent(filter)}`;
}

/**
 * Resolves user password status from pwdStatus or milestone.
 */
function resolveUserStatus(u) {
  if (u.pwdStatus) return u.pwdStatus;
  if (u.milestone === 'expired') return 'expired';
  if (u.milestone === 'initial') return 'initial';
  if (/_days?$/.test(u.milestone || '')) return 'expiring_soon'; // 14_days, 7_days, 3_days, 1_day
  return 'valid';
}

/**
 * Builds a clean table row for a single user.
 */
function buildUserRowHtml(user) {
  const username = escapeHtml(user.username || '-');
  const fullName = escapeHtml(user.fullName || '-');
  const userType = escapeHtml(user.userType || '-');
  const lastChanged = escapeHtml(formatDisplayDate(user.pwdLastChanged));
  const expiresAt = escapeHtml(formatDisplayDate(user.pwdExpiresAt || user.expiryDate));
  const days = user.pwdDaysRemaining !== null && user.pwdDaysRemaining !== undefined
    ? user.pwdDaysRemaining
    : (user.daysRemaining !== null && user.daysRemaining !== undefined ? user.daysRemaining : '-');
  const status = resolveUserStatus(user);
  const badge = statusBadge(status);

  return `
      <tr style="border-bottom:1px solid #E5E7EB;">
        <td style="padding:8px 10px;font-size:12px;color:#111827;font-weight:bold;white-space:nowrap;">${username}</td>
        <td style="padding:8px 10px;font-size:12px;color:#111827;">${fullName}</td>
        <td style="padding:8px 10px;font-size:12px;color:#6B7280;text-align:center;">${userType}</td>
        <td style="padding:8px 10px;font-size:12px;color:#111827;white-space:nowrap;">${lastChanged}</td>
        <td style="padding:8px 10px;font-size:12px;color:#111827;white-space:nowrap;">${expiresAt}</td>
        <td style="padding:8px 10px;font-size:12px;font-weight:bold;color:${days < 0 || days <= 3 ? '#DC2626' : '#D97706'};text-align:center;">${days}</td>
        <td style="padding:8px 10px;font-size:11px;text-align:center;white-space:nowrap;">
          <span style="display:inline-block;padding:2px 8px;border-radius:9999px;font-weight:bold;color:${badge.color};background-color:${badge.bg};">${badge.label}</span>
        </td>
      </tr>`;
}

/**
 * Builds the consolidated Password Expiry Digest email.
 *
 * @param {object[]} users - Array of user expiry objects
 * @param {object} [options]
 * @param {string} [options.appUrl] - Base application URL
 * @param {number} [options.maxListed=50] - Maximum users displayed before overflow notice
 * @param {number} [options.policyDays=90] - Configured policy days
 * @returns {{subject: string, text: string, html: string}}
 */
function buildPasswordExpiryEmail(users, { appUrl, maxListed = 50, policyDays = 90 } = {}) {
  const expiredCount = users.filter((u) => resolveUserStatus(u) === 'expired').length;
  const expiringSoonCount = users.filter((u) => resolveUserStatus(u) === 'expiring_soon').length;
  const initialCount = users.filter((u) => resolveUserStatus(u) === 'initial').length;

  let subjectTag = 'Expiring Soon';
  if (expiredCount > 0 && expiringSoonCount > 0) subjectTag = 'Expired & Expiring Soon';
  else if (expiredCount > 0) subjectTag = 'Expired';

  const subject = oneLine(`[SAP Security Alert] ${users.length} User Passwords ${subjectTag}`);

  const listed = users.slice(0, maxListed);
  const more = users.length - listed.length;

  // Plain-text representation
  const textRows = listed.map((u) => {
    const status = resolveUserStatus(u);
    return [
      `User: ${u.username || '-'} (${u.fullName || '-'})`,
      `Type: ${u.userType || '-'}`,
      `Last Changed: ${formatDisplayDate(u.pwdLastChanged)}`,
      `Expires: ${formatDisplayDate(u.pwdExpiresAt || u.expiryDate)}`,
      `Days Remaining: ${u.pwdDaysRemaining ?? u.daysRemaining ?? '-'}`,
      `Status: ${status.toUpperCase()}`
    ].join(' | ');
  });

  const appLink = adminLink(appUrl);
  const text = [
    `SAP Security Advisory: Password Expiry Monitoring`,
    `Policy: ${policyDays} days validity`,
    `Summary: ${expiredCount} expired, ${expiringSoonCount} expiring soon, ${initialCount} initial password`,
    ``,
    `Users requiring attention:`,
    ...textRows,
    ...(more > 0 ? [``, `... and ${more} more users.`] : []),
    ...(appLink ? [``, `Review in Sub-User Master: ${appLink}`] : []),
    ``,
    `SAP Security & Basis Team`,
    `Aether Industries Limited`
  ].join('\n');

  const rowsHtml = listed.map(buildUserRowHtml).join('');
  const usersDetailsHtml = `
                    <!-- Section Title -->
                    <tr>
                        <td style="padding:14px 0 8px 0;font-size:13px;color:#111827;font-weight:bold;">
                            Password Expiry Details (${users.length} Dialog Users)
                        </td>
                    </tr>

                    <!-- Table List -->
                    <tr>
                        <td>
                            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                                style="background-color:#FAFAFA;border-top:1px solid #E5E7EB;border-bottom:1px solid #E5E7EB;border-collapse:collapse;text-align:left;">
                                <thead>
                                    <tr style="background-color:#F3F4F6;border-bottom:1px solid #E5E7EB;">
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;">Username</th>
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;">Full Name</th>
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;text-align:center;">Type</th>
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;">Last Changed</th>
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;">Expires At</th>
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;text-align:center;">Days</th>
                                        <th style="padding:8px 10px;font-size:11px;color:#6B7280;text-transform:uppercase;text-align:center;">Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${rowsHtml}
                                </tbody>
                            </table>
                        </td>
                    </tr>`;

  const moreHtml = more ? `
                    <tr>
                        <td style="padding:12px 0;font-size:13px;color:#6B7280;">
                            and ${more} more
                        </td>
                    </tr>` : '';

  const actionButtonHtml = appLink ? `
                    <!-- Action Link / Button -->
                    <tr>
                        <td style="padding:18px 0 10px 0;font-size:13px;color:#111827;line-height:20px;">
                            Kindly review the user status in the SAP Fiori Administrator Dashboard:
                            <br /><br />
                            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                                <tr>
                                    <td align="center" style="border-radius:4px;background-color:#0070F2;">
                                        <a href="${escapeHtml(appLink)}"
                                            target="_blank"
                                            style="display:inline-block;padding:9px 24px;font-size:13px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:4px;background-color:#0070F2;">
                                            Open Sub-User Master &rarr;
                                        </a>
                                    </td>
                                </tr>
                            </table>
                        </td>
                    </tr>` : '';

  const html = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN">
<html xmlns="http://www.w3.org/1999/xhtml">

<head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(subject)}</title>
</head>

<body style="margin:0;padding:0;background-color:#ffffff;font-family:Helvetica, Arial, sans-serif;">

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
            <td align="center">

                <!-- Main Container -->
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                    style="max-width:960px;margin:0 auto;">

                    <!-- Header -->
                    <tr>
                        <td style="padding:20px 0;">
                            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                                <tr>
                                    <td width="70%" style="font-size:22px;color:#878787;text-transform:uppercase;">
                                        Password Expiry Alert (Internal)
                                    </td>
                                    <td width="30%" align="right">
                                        <img src="${LOGO_URL}"
                                            height="60" alt="Aether Industries Limited Logo"
                                            style="display:block;border:0;outline:none;" />
                                    </td>
                                </tr>
                            </table>
                        </td>
                    </tr>

                    <!-- Intro -->
                    <tr>
                        <td style="padding:10px 0 14px 0;font-size:13px;color:#111827;line-height:20px;">
                            Dear Team / Administrator,<br /><br />
                            This is an automated security notification from SAP (${policyDays}-day password policy). Summary: <strong>${expiredCount} Expired</strong>, <strong>${expiringSoonCount} Expiring Soon</strong>${initialCount > 0 ? `, <strong>${initialCount} Initial Password</strong>` : ''}.
                        </td>
                    </tr>

                    <!-- Divider -->
                    <tr>
                        <td>
                            <hr style="border-color:#c0dbff;" />
                        </td>
                    </tr>
${usersDetailsHtml}
${moreHtml}
${actionButtonHtml}
                    <!-- Divider -->
                    <tr>
                        <td>
                            <hr style="border-color:#c0dbff;" />
                        </td>
                    </tr>

                    <!-- Footer -->
                    <tr>
                        <td style="padding:20px 0;font-size:13px;color:#111827;line-height:20px;">
                            Thanks &amp; Regards,<br /><br />

                            <strong>SAP Security &amp; Basis Team</strong><br />
                            Aether Industries Limited<br /><br />

                            <span style="font-size:12px;color:#6B7280;">
                                This is a system-generated email from SAP. Please do not reply to this email.
                            </span>
                        </td>
                    </tr>

                </table>
                <!-- End Main Container -->

            </td>
        </tr>
    </table>

</body>

</html>`;

  return { subject, text, html };
}

module.exports = {
  buildPasswordExpiryEmail,
  resolveUserStatus,
  formatDisplayDate,
  statusBadge,
  escapeHtml,
  adminLink
};
