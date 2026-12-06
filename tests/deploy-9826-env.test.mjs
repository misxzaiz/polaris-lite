/**
 * deploy-9826 重启方式回归：pm2 restart <名字> 不重读 ecosystem 的 env，
 * 导致 ecosystem.config.cjs 里 PLITE_SESSION_TTL_MS=30d 从未生效（会话仍 12h）。
 * 2026-12-06 实测三种重启方式：
 *   restart <名字>                    → 配置 env 不变，调用方 env 不进（旧值死锁）
 *   startOrRestart <配置> --only <名> → 配置 env 合并进现有进程，调用方 env 不进（正确）
 *   restart <名字> --update-env       → 配置 env 不读，但调用方 env 全进（令牌泄漏）
 * 本测试锁住「startOrRestart + 本体配置绝对路径 + --only」这条正确路径。
 * 源码级断言（与 reasoning.test.mjs 同风格）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const deploySrc = readFileSync(resolve(root, 'scripts/deploy-9826.mjs'), 'utf8');
const ecoSrc = readFileSync(resolve(root, 'ecosystem.config.cjs'), 'utf8');

test('部署脚本不得再用裸 pm2 restart <app>（它不重读配置 env）', () => {
  assert.doesNotMatch(deploySrc, /run\('npx pm2 restart ' \+ APP/,
    '裸 restart 会让 ecosystem 的 env 永远不生效');
  assert.doesNotMatch(deploySrc, /run\([^\n]*--update-env/,
    '--update-env 会把调用方 251 个变量含会话令牌写进线上进程，且仍不读配置');
});

test('部署脚本必须用 startOrRestart + --only 精确重启 9826', () => {
  assert.match(deploySrc, /pm2 startOrRestart/, '必须用 startOrRestart 才能把配置 env 合并进进程');
  assert.match(deploySrc, /startOrRestart[^\n]*--only[^\n]*APP/, '必须带 --only，避免误重启其他 pm2 应用');
});

test('startOrRestart 必须指向本体(SRC)的配置，不能用 clone 那份', () => {
  assert.match(deploySrc, /const ECO = join\(SRC, 'ecosystem\.config\.cjs'\)/,
    'clone 配置的 __dirname 指向 clone → PLITE_DATA_DIR 变成 clone 下的空目录，数据看似全丢');
  assert.match(deploySrc, /startOrRestart[^\n]*ECO/, '重启命令必须引用 ECO 而不是相对路径');
});

test('ecosystem 配置必须声明 30 天会话 TTL（修复才有意义）', () => {
  assert.match(ecoSrc, /PLITE_SESSION_TTL_MS:\s*String\(30\s*\*\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000\)/,
    '30 天 TTL 必须写在配置里，且格式为毫秒字符串');
});
