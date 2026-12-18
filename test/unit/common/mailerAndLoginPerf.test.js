'use strict';

const nodemailer = require('nodemailer');
const mailer = require('../../../srv/common/mailer');
const diag = require('../../../srv/common/loginPerfDiagnostics');

describe('srv/common/mailer', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('isConfigured requires both SMTP_HOST and MAIL_FROM', () => {
    expect(mailer.isConfigured({})).toBe(false);
    expect(mailer.isConfigured({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: '' })).toBe(false);
    expect(mailer.isConfigured({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'noreply@example.com' })).toBe(true);
  });

  test('sendMail configures TLS for 465 vs 587, passes auth when SMTP_USER is set, and always closes transport', async () => {
    const sendMailMock = jest.fn().mockResolvedValue({ messageId: 'm1' });
    const closeMock = jest.fn();
    const createSpy = jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: sendMailMock,
      close: closeMock
    });

    await mailer.sendMail(
      { to: 'sec@example.com', subject: 'Alert', text: 'body' },
      { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465', SMTP_USER: 'u1', SMTP_PASS: 'p1', MAIL_FROM: 'from@example.com' }
    );

    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      requireTLS: false,
      auth: { user: 'u1', pass: 'p1' }
    }));
    expect(sendMailMock).toHaveBeenCalledWith({ from: 'from@example.com', to: 'sec@example.com', subject: 'Alert', text: 'body', html: undefined });
    expect(closeMock).toHaveBeenCalledTimes(1);

    sendMailMock.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(mailer.sendMail(
      { to: 'sec@example.com', subject: 'Alert', text: 'body' },
      { SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'from@example.com' }
    )).rejects.toThrow('SMTP down');
    expect(createSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      port: 587,
      secure: false,
      requireTLS: true
    }));
    expect(closeMock).toHaveBeenCalledTimes(2);
  });
});

describe('srv/common/loginPerfDiagnostics', () => {
  const prevEnv = process.env.LOGIN_PERF_DIAGNOSTICS;

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.LOGIN_PERF_DIAGNOSTICS;
    else process.env.LOGIN_PERF_DIAGNOSTICS = prevEnv;
  });

  test('contextFromRequest validates flag and UUIDv4 header', () => {
    process.env.LOGIN_PERF_DIAGNOSTICS = 'false';
    const validId = '11111111-2222-4333-8444-555555555555';
    expect(diag.contextFromRequest({ headers: { 'x-login-diagnostic-id': validId } })).toBeNull();

    process.env.LOGIN_PERF_DIAGNOSTICS = 'true';
    expect(diag.contextFromRequest({ headers: { 'x-login-diagnostic-id': 'not-a-uuid' } })).toBeNull();
    expect(diag.contextFromRequest({ headers: { 'x-login-diagnostic-id': [validId.toUpperCase()] } })).toEqual({
      journeyId: validId,
      requestId: null
    });
  });

  test('errorCategory classifies timeout, RFC, HTTP, network, database, and unknown errors', () => {
    expect(diag.errorCategory(null)).toBeNull();
    expect(diag.errorCategory({ timedOut: true })).toBe(diag.ERROR_CATEGORIES.timeout);
    expect(diag.errorCategory({ status: 504 })).toBe(diag.ERROR_CATEGORIES.timeout);
    expect(diag.errorCategory({ code: 'RFC_NO_AUTHORITY' })).toBe(diag.ERROR_CATEGORIES.rfcAuthority);
    expect(diag.errorCategory({ code: 'RFC_COMMUNICATION_FAILURE' })).toBe(diag.ERROR_CATEGORIES.rfcFailure);
    expect(diag.errorCategory({ status: 403 })).toBe(diag.ERROR_CATEGORIES.authorization);
    expect(diag.errorCategory({ status: 400 })).toBe(diag.ERROR_CATEGORIES.http4xx);
    expect(diag.errorCategory({ status: 502 })).toBe(diag.ERROR_CATEGORIES.http5xx);
    expect(diag.errorCategory({ code: 'ECONNREFUSED' })).toBe(diag.ERROR_CATEGORIES.network);
    expect(diag.errorCategory({ code: '42P01' })).toBe(diag.ERROR_CATEGORIES.database);
    expect(diag.errorCategory({ message: 'other' })).toBe(diag.ERROR_CATEGORIES.unknown);
  });

  test('runWithContext, measure, and begin/end emit spans when enabled and propagate failures', async () => {
    process.env.LOGIN_PERF_DIAGNOSTICS = 'true';
    const ctx = { journeyId: '11111111-2222-4333-8444-555555555555', requestId: null };

    const res = await diag.runWithContext(ctx, async () => {
      const span = diag.begin('manual-step');
      diag.end(span, 'success', null, { status: 200 });
      return diag.measure('op-ok', async () => ({ ok: true, status: 200 }), {
        outcome: () => 'partial',
        eventError: () => ({ status: 502 })
      });
    });
    expect(res).toEqual({ ok: true, status: 200 });

    await expect(diag.runWithContext(ctx, () =>
      diag.measure('op-fail', async () => { throw Object.assign(new Error('boom'), { status: 504 }); })
    )).rejects.toThrow('boom');
  });
});
