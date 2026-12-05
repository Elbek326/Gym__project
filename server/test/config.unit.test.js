import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { config, describeConfig, validateConfig } from '../src/config.js';

const NAMES = ['PORT', 'NODE_ENV', 'TRUST_PROXY', 'PUBLIC_URL', 'DATABASE_URL', 'RENDER_GIT_COMMIT', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHANNEL_ID',
  'TELEGRAM_WEBHOOK_SECRET', 'CRON_SECRET', 'BACKUP_KEY', 'LOGIN_LOG_SALT', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'OWNER_USERNAME', 'OWNER_PASSWORD'];
let saved;
beforeEach(() => { saved = {}; for (const n of NAMES) { saved[n] = process.env[n]; delete process.env[n]; } });
afterEach(() => { for (const n of NAMES) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; } });

describe('config: the one place that reads the environment', () => {
  it('has defaults for everything optional', () => {
    expect(config.env).toBe('development');
    expect(config.port).toBe(3000);
    expect(config.trustProxy).toBe('loopback');
    expect(config.publicUrl).toBe('');
    expect(config.telegramBotToken).toBe('');
    expect(config.telegramChannelId).toBe('');
    expect(config.telegramWebhookSecret).toBe('');
    expect(config.cronSecret).toBe('');
    expect(config.backupKey).toBe('');
    expect(config.commit).toBe('');
  });

  it('reads a value when it is asked for, so a change is seen at once', () => {
    process.env.TELEGRAM_BOT_TOKEN = 'abc';
    expect(config.telegramBotToken).toBe('abc');
    delete process.env.TELEGRAM_BOT_TOKEN;
    expect(config.telegramBotToken).toBe('');
  });

  it('trusts one proxy in production, and takes TRUST_PROXY as a number or a name', () => {
    process.env.NODE_ENV = 'production';
    expect(config.trustProxy).toBe(1);
    process.env.TRUST_PROXY = '2';
    expect(config.trustProxy).toBe(2);
    process.env.TRUST_PROXY = 'loopback';
    expect(config.trustProxy).toBe('loopback');
  });

  it('strips the trailing slash of PUBLIC_URL', () => {
    process.env.PUBLIC_URL = ' https://gym.example// ';
    expect(config.publicUrl).toBe('https://gym.example');
  });

  it('LOGIN_LOG_SALT falls back to CRON_SECRET, then DATABASE_URL, then a constant', () => {
    expect(config.loginLogSalt).toBe('bek-sport');
    process.env.DATABASE_URL = 'postgres://x/y';
    expect(config.loginLogSalt).toBe('postgres://x/y');
    process.env.CRON_SECRET = 'cron';
    expect(config.loginLogSalt).toBe('cron');
    process.env.LOGIN_LOG_SALT = 'salt';
    expect(config.loginLogSalt).toBe('salt');
  });

  it('DATABASE_URL is required, with a message that says what to do', () => {
    expect(() => config.databaseUrl).toThrow(/DATABASE_URL.*\.env\.example/);
    process.env.DATABASE_URL = 'postgres://x/y';
    expect(config.databaseUrl).toBe('postgres://x/y');
  });

  it('exposes the ADMIN_* and OWNER_* names the seed reads', () => {
    process.env.OWNER_USERNAME = 'boss'; process.env.OWNER_PASSWORD = 'pw';
    expect(config.accounts).toMatchObject({ OWNER_USERNAME: 'boss', OWNER_PASSWORD: 'pw', ADMIN_PASSWORD: undefined });
  });
});

describe('validateConfig', () => {
  beforeEach(() => { process.env.DATABASE_URL = 'postgres://x/y'; });

  it('accepts a minimal environment: only DATABASE_URL', () => {
    expect(() => validateConfig()).not.toThrow();
  });
  it('lists every wrong value at once', () => {
    process.env.PORT = 'abc'; process.env.NODE_ENV = 'prod'; process.env.PUBLIC_URL = 'gym.example';
    let msg = '';
    try { validateConfig(); } catch (e) { msg = e.message; }
    expect(msg).toMatch(/PORT/); expect(msg).toMatch(/NODE_ENV/); expect(msg).toMatch(/PUBLIC_URL/);
  });
  it('refuses a missing DATABASE_URL', () => {
    delete process.env.DATABASE_URL;
    expect(() => validateConfig()).toThrow(/DATABASE_URL/);
  });
  it('port range', () => {
    process.env.PORT = '70000';
    expect(() => validateConfig()).toThrow(/PORT/);
    process.env.PORT = '8080';
    expect(() => validateConfig()).not.toThrow();
  });
});

describe('describeConfig', () => {
  it('says which optional features are off and why, and never prints a value', () => {
    const off = describeConfig().join('\n');
    expect(off).toMatch(/Telegram channel reports: off.*TELEGRAM_BOT_TOKEN not set.*TELEGRAM_CHANNEL_ID not set/);
    expect(off).toMatch(/Scheduler.*off.*CRON_SECRET not set/);
    expect(off).toMatch(/backup: off.*BACKUP_KEY not set/);
    process.env.TELEGRAM_BOT_TOKEN = 'ZZTOKENVALUEZZ'; process.env.TELEGRAM_CHANNEL_ID = '-100'; process.env.CRON_SECRET = 'ZZCRONVALUEZZ'; process.env.BACKUP_KEY = 'ZZKEYVALUEZZ0123456789';
    const on = describeConfig().join('\n');
    expect(on).toMatch(/Telegram channel reports: on/);
    expect(on).toMatch(/Scheduler.*on/);
    expect(on).not.toMatch(/ZZ/);
  });
});
