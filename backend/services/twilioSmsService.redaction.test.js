// Pass-2 sweep, Medium: per-message secrets must never reach logs.
// Anyone with log access could replay MFA codes from these lines.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.TWILIO_ACCOUNT_SID ??= 'AC00000000000000000000000000000000';
process.env.TWILIO_AUTH_TOKEN ??= 'test-token';
process.env.TWILIO_PHONE_NUMBER ??= '+10000000000';

const logs = [];
let logSpy;
let errorSpy;

beforeEach(() => {
  logs.length = 0;
  logSpy = mock.method(console, 'log', (...args) => { logs.push(args.join(' ')); });
  errorSpy = mock.method(console, 'error', () => {});
});

afterEach(() => {
  mock.reset();
});

test('sendMfaCode logs no phone, name, code, or message body', async () => {
  const translationService = (await import('./translationService.js')).default;
  const twilioSmsService = (await import('./twilioSmsService.js')).default;
  mock.method(translationService, 'getTranslation', async () => 'Your code is 123456');
  mock.method(twilioSmsService, 'sendSMS', async () => ({ success: true }));

  await twilioSmsService.sendMfaCode('+15551234567', 'Test User', '123456', 'en');

  const out = logs.join('\n');
  assert.doesNotMatch(out, /123456/, 'MFA code leaked to logs');
  assert.doesNotMatch(out, /\+15551234567/, 'recipient phone leaked to logs');
  assert.doesNotMatch(out, /Test User/, 'recipient name leaked to logs');
});

test('sendSMS logs delivery metadata, not destination or body', async () => {
  const twilioSmsService = (await import('./twilioSmsService.js')).default;
  const svc = Object.create(Object.getPrototypeOf(twilioSmsService));
  Object.assign(svc, { client: { messages: { create: async () => ({ sid: 'SM1', status: 'queued' }) } }, fromNumber: '+1000' });

  await twilioSmsService.constructor.prototype.sendSMS.call(svc, '+15557654321', 'secret body 999');

  const out = logs.join('\n');
  assert.doesNotMatch(out, /\+15557654321/, 'destination leaked to logs');
  assert.doesNotMatch(out, /secret body 999/, 'message body leaked to logs');
  assert.match(out, /SM1/, 'SID still logged for operability');
});
