import test from 'node:test';
import assert from 'node:assert/strict';
import {SECURITY_HEADERS, applySecurityHeaders} from '../src/website/index.js';

test('security headers are report-only CSP plus basic hardening', () => {
  assert.equal(SECURITY_HEADERS['x-content-type-options'], 'nosniff');
  assert.equal(SECURITY_HEADERS['referrer-policy'], 'no-referrer');
  const csp = SECURITY_HEADERS['content-security-policy-report-only'];
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes('https://lib.baomitu.com'));
  assert.ok(!('content-security-policy' in SECURITY_HEADERS), 'CSP must stay report-only for now');
});

test('applySecurityHeaders sets missing headers and keeps existing ones', () => {
  const headers = {'referrer-policy': 'same-origin'};
  const reply = {
    getHeader: (n) => headers[n],
    header: (n, v) => { headers[n] = v; },
  };
  applySecurityHeaders(reply);
  assert.equal(headers['referrer-policy'], 'same-origin');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.ok(headers['content-security-policy-report-only']);
});
