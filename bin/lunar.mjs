#!/usr/bin/env node
/**
 * `lunar rig ...` 的入口（也接受 `lunar` 的其他子命令写法）。
 *
 * 两个命令名是同一个程序：
 *   lunar rig doctor   ≡   lrig doctor
 *
 * 只实现 rig 这一个子命令 —— 与其编几个假的兄弟命令，不如老实说没有。
 */
'use strict';

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [sub, ...rest] = process.argv.slice(2);
const lrig = path.join(HERE, 'lrig.mjs');

if (sub !== 'rig') {
  console.error(`lunar: 只有 rig 这一个子命令。用法：lunar rig [doctor|paths|selftest|version]`);
  console.error('提示：等价于直接跑 lrig（同一个程序）。');
  process.exitCode = 2;
} else {
  const r = spawnSync(process.execPath, [lrig, ...rest], { stdio: 'inherit' });
  process.exitCode = r.status === null ? 1 : r.status;
}
