// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getApiKey, getAuthHeaders, jsonHeaders, jwtAuthHeaders } from './authHeaders';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('authHeaders', () => {
  it('returns Content-Type by default and reads sdkApiKey and JWT from storage', () => {
    expect(getAuthHeaders()).toEqual({ 'Content-Type': 'application/json' });
    localStorage.setItem('panda_system_config', JSON.stringify({ sdkApiKey: '  sk-test-123  ' }));
    sessionStorage.setItem('bambook_auth_token', 'jwt-session');
    expect(getApiKey()).toBe('sk-test-123');
    expect(jsonHeaders()).toEqual({ 'Content-Type': 'application/json', 'X-Bambook-API-Key': 'sk-test-123' });
    expect(jwtAuthHeaders()).toEqual({ Authorization: 'Bearer jwt-session' });
    expect(getAuthHeaders()).toEqual({
      'Content-Type': 'application/json',
      'X-Bambook-API-Key': 'sk-test-123',
      Authorization: 'Bearer jwt-session',
    });
    localStorage.setItem('bambook_auth_token', 'jwt-local');
    expect(getAuthHeaders().Authorization).toBe('Bearer jwt-local');
  });

  it('ignores malformed panda_system_config without throwing', () => {
    localStorage.setItem('panda_system_config', '{broken');
    expect(getApiKey()).toBe('');
    expect(getAuthHeaders()).toEqual({ 'Content-Type': 'application/json' });
  });
});
