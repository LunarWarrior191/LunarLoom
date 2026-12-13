'use strict';
/**
 * 预加载桥。
 *
 * 渲染层拿到的是一组窄接口：每个方法对应 IPC 里一个 handler，事件只有 kernel:event 一条流。
 * contextIsolation 开着，渲染层没有 require、没有 process，也就没法绕过去直接读文件。
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

const listeners = new Set();
ipcRenderer.on('kernel:event', (_event, payload) => {
  for (const fn of listeners) {
    try { fn(payload); } catch { /* 渲染层自己抛的错不该污染主进程 */ }
  }
});

contextBridge.exposeInMainWorld('api', {
  config: {
    get: invoke('config:get'),
    save: invoke('config:save'),
    presets: invoke('config:presets'),
    testProfile: invoke('config:testProfile'),
  },
  targets: {
    families: invoke('targets:families'),
    list: invoke('targets:list'),
    java: invoke('targets:java'),
  },
  project: {
    list: invoke('project:list'),
    create: invoke('project:create'),
    open: invoke('project:open'),
    update: invoke('project:update'),
    remove: invoke('project:delete'),
    transcript: invoke('project:transcript'),
    clearTranscript: invoke('project:clearTranscript'),
  },
  kernel: {
    send: invoke('kernel:send'),
    stop: invoke('kernel:stop'),
    steer: invoke('kernel:steer'),
    status: invoke('kernel:status'),
    plan: invoke('kernel:plan'),
  },
  assets: {
    scan: invoke('assets:scan'),
    read: invoke('assets:read'),
    bundle: invoke('assets:bundle'),
    saveAs: invoke('assets:saveAs'),
    openFolder: invoke('assets:openFolder'),
    openExternal: invoke('assets:openExternal'),
  },
  uploads: {
    pick: invoke('uploads:pick'),
    read: invoke('uploads:read'),
  },
  tools: {
    texture: invoke('tools:texture'),
    textureVariants: invoke('tools:textureVariants'),
    textureOptions: invoke('tools:textureOptions'),
    model: invoke('tools:model'),
    modelOptions: invoke('tools:modelOptions'),
  },
  versions: {
    list: invoke('versions:list'),
    snapshot: invoke('versions:snapshot'),
    restore: invoke('versions:restore'),
  },
  branch: invoke('project:branch'),
  renameProject: invoke('project:rename'),
  toolchain: {
    diagnose: invoke('toolchain:diagnose'),
    installJdk: invoke('toolchain:installJdk'),
    installGradle: invoke('toolchain:installGradle'),
  },
  build: { run: invoke('build:run') },
  app: {
    meta: invoke('app:meta'),
    openPath: invoke('app:openPath'),
    logTail: invoke('app:logTail'),
    revealFile: invoke('app:revealFile'),
  },
  onKernelEvent: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
});