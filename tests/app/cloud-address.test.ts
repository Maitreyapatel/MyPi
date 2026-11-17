import { describe, expect, it } from 'vitest';
import { CLOUD_URL, cloudUrl } from '@mypi/shared';
import { testEnv } from '../helpers/cli.js';

// MyPi Cloud's address is built in. Tests must never reach it.
describe('the cloud address', () => {
  it('is one https address with no path', () => {
    const url = new URL(CLOUD_URL);
    expect(url.protocol).toBe('https:');
    expect(url.origin).toBe(CLOUD_URL);
  });

  it('can be replaced, or switched off with an empty value', () => {
    expect(cloudUrl({})).toBe(CLOUD_URL);
    expect(cloudUrl({ MYPI_CLOUD_URL: 'http://127.0.0.1:8440/' })).toBe('http://127.0.0.1:8440');
    expect(cloudUrl({ MYPI_CLOUD_URL: '' })).toBe('');
  });

  it('is switched off for every client a test starts', () => {
    expect(testEnv('/tmp/nowhere').MYPI_CLOUD_URL).toBe('');
    expect(cloudUrl(testEnv('/tmp/nowhere'))).toBe('');
  });
});
