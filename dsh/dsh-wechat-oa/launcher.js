// 启动/停止 WeChatOAStudio 应用进程。
//
// 关键约束：某些环境（例如 IDE 终端）会把 ELECTRON_RUN_AS_NODE=1 继承给子进程，
// 那样 Electron 会退化成纯 Node 进程、界面不出且立刻退出。这里必须显式删除该变量。
import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

/** 应用可执行文件候选路径（按优先级）。 */
export function exeCandidates(baseDirectory) {
  return [
    join(baseDirectory, 'app', 'win-unpacked', 'WeChatOAStudio Community.exe'),
    join(baseDirectory, 'repo', 'node_modules', 'electron', 'dist', 'electron.exe'),
  ];
}

/** 应用数据目录（桥接信息也写在这里）。 */
export function dataDirectoryOf(baseDirectory) {
  return join(baseDirectory, 'data', 'roaming');
}

async function firstExisting(paths) {
  for (const path of paths) {
    try {
      await access(path, constants.F_OK);
      return path;
    } catch {
      /* 继续尝试下一个 */
    }
  }
  return null;
}

/**
 * 启动应用。
 * @returns 启动的进程 pid 与实际使用的可执行文件。
 */
export async function launch(baseDirectory, { isSource = false } = {}) {
  const dataDirectory = dataDirectoryOf(baseDirectory);
  await mkdir(dataDirectory, { recursive: true });

  const packaged = await firstExisting([exeCandidates(baseDirectory)[0]]);
  const electron = await firstExisting([exeCandidates(baseDirectory)[1]]);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  let file;
  let args;
  let workingDirectory;
  if (packaged && !isSource) {
    file = packaged;
    args = [`--user-data-dir=${dataDirectory}`];
    workingDirectory = join(baseDirectory, 'app', 'win-unpacked');
  } else if (electron) {
    file = electron;
    args = ['.', `--user-data-dir=${dataDirectory}`];
    workingDirectory = join(baseDirectory, 'repo');
  } else {
    throw new Error(
      `没有找到可启动的程序。请先构建：${join(baseDirectory, 'app', 'win-unpacked')} 或 ${join(baseDirectory, 'repo')}`,
    );
  }

  const child = spawn(file, args, {
    cwd: workingDirectory,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { pid: child.pid, file, dataDirectory };
}

/** 等待桥接文件出现且健康检查通过。 */
export async function waitForBridge(probe, timeoutMs = 90_000) {
  const startedAt = Date.now();
  let lastError = null;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const value = await probe();
      return value;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  throw new Error(`等待桥接超时（${Math.round(timeoutMs / 1000)} 秒）：${lastError?.message || '未就绪'}`);
}