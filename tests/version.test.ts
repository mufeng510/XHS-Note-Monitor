import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isNewerVersion } from '../src/core/version';

test('版本号比较：常规递增与补零', () => {
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1);
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0'), 1);
});

test('版本号比较：支持 v 前缀与预发布后缀', () => {
  assert.equal(compareVersions('v0.1.2', '0.1.1'), 1);
  assert.equal(isNewerVersion('v0.1.2', '0.1.1'), true);
  assert.equal(isNewerVersion('v0.1.0', '0.1.1'), false);
  assert.equal(isNewerVersion('v0.1.1', '0.1.1'), false);
  assert.equal(isNewerVersion('1.2.3-beta', '1.2.3'), false);
  assert.equal(isNewerVersion('1.2.4-beta', '1.2.3'), true);
});

test('版本号比较：异常输入不会误判为新版本', () => {
  assert.equal(isNewerVersion('', '0.1.1'), false);
  assert.equal(isNewerVersion('unknown', '0.1.1'), false);
});
