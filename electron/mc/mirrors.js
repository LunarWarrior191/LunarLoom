'use strict';
/**
 * 国内镜像表。
 *
 * 这里的每一条都是实测能通的（`node scripts/mirrors.js --live` 会现场再测一遍并打时间），
 * 不是从网上抄来的清单：
 *
 *   registry.npmmirror.com           npm 包（装 electron 本体走这条）
 *   npmmirror.com/mirrors/electron/  Electron 运行时 zip
 *   mirrors.huaweicloud.com/openjdk/ JDK 17 / 21 / 25 的 Windows zip
 *   mirrors.huaweicloud.com/gradle/  Gradle 发行版
 *   mirrors.cloud.tencent.com/gradle Gradle 发行版（备选）
 *   maven.aliyun.com/repository/*    mavenCentral / google / gradle-plugin 的替身
 *   bmclapi2.bangbang93.com/maven/   MinecraftForge / NeoForge 的 maven
 *
 * Fabric 的 maven（maven.fabricmc.net）没有可用的国内镜像，原样保留：
 * 换来换去反倒多一层 404，不如让它直连，只把超时压短。
 */
const fs = require('node:fs');
const path = require('node:path');
const log = require('../core/logger');
const { dirs } = require('../core/paths');

const NPM = 'https://registry.npmmirror.com';
const ELECTRON = 'https://npmmirror.com/mirrors/electron/';
const JDK_INDEX = 'https://mirrors.huaweicloud.com/openjdk/';
const TUNA_ADOPTIUM = 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium/';
const GRADLE = [
  (v) => `https://mirrors.huaweicloud.com/gradle/gradle-${v}-bin.zip`,
  (v) => `https://mirrors.cloud.tencent.com/gradle/gradle-${v}-bin.zip`,
];
const MAVEN = {
  central: 'https://maven.aliyun.com/repository/public',
  google: 'https://maven.aliyun.com/repository/google',
  gradlePlugin: 'https://maven.aliyun.com/repository/gradle-plugin',
  forge: 'https://bmclapi2.bangbang93.com/maven',
};

/** 官方地址：镜像全挂时兜底。 */
const OFFICIAL = {
  jdk: (release) => `https://api.adoptium.net/v3/binary/latest/${release}/ga/windows/x64/jdk/hotspot/normal/eclipse?project=jdk`,
  gradle: (v) => `https://services.gradle.org/distributions/gradle-${v}-bin.zip`,
};

/** 配置里的总开关：build.mirrors=false 时全部走官方地址。 */
function enabled() {
  try {
    return require('../core/config').get().build?.mirrors !== false;
  } catch {
    return true;
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/* ------------------------------------------------------------------ JDK */

/** 把 "21.0.2" / "21" 拆成可比较的数字数组。 */
function versionParts(text) {
  return String(text).split(/[^0-9]+/).filter(Boolean).map(Number);
}

function compareDirs(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pb[i] || 0) - (pa[i] || 0); // 大的排前面
    if (d) return d;
  }
  return 0;
}

/**
 * 华为云 openjdk 的目录索引 → 该主版本下最新的几个 Windows zip。
 * 目录名就是文件名前缀：21.0.2/ → openjdk-21.0.2_windows-x64_bin.zip。
 */
async function jdkMirrorUrls(release, limit = 3) {
  if (!enabled()) return [];
  try {
    const res = await fetch(JDK_INDEX, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const html = await res.text();
    const dirsFound = [...html.matchAll(/href="(\d[\w.]*)\/"/g)].map((m) => m[1]);
    const wanted = dirsFound
      .filter((d) => versionParts(d)[0] === Number(release))
      .sort(compareDirs)
      .slice(0, limit);
    return wanted.map((d) => `${JDK_INDEX}${d}/openjdk-${d}_windows-x64_bin.zip`);
  } catch (err) {
    log.warn('JDK 镜像目录取不到，改用官方地址：', err.message);
    return [];
  }
}

/**
 * 清华 TUNA 镜像的 Adoptium 目录 → 该主版本最新的 Windows zip。
 *
 * 华为云 openjdk 从 9 才开始有，JDK 8 只能走 Adoptium；而 api.adoptium.net 在国内实测会
 * 卡在 0 字节不动（境外 CDN），所以把清华这份镜像排在官方前面。
 * 文件名带 build 号：OpenJDK8U-jdk_x64_windows_hotspot_8u514b01.zip，
 * 21 是 OpenJDK21U-jdk_x64_windows_hotspot_21.0.2_13.zip。
 */
async function tunaJdkUrls(release, limit = 2) {
  if (!enabled()) return [];
  const base = `${TUNA_ADOPTIUM}${release}/jdk/x64/windows/`;
  try {
    const res = await fetch(base, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const html = await res.text();
    const files = [...html.matchAll(/href="([^"]+\.zip)"/g)]
      .map((m) => m[1])
      .filter((f) => /jdk_x64_windows_hotspot/i.test(f));
    files.sort((a, b) => compareDirs(buildTag(b), buildTag(a)));
    return files.slice(0, limit).map((f) => base + f);
  } catch (err) {
    log.warn('清华 JDK 镜像取不到：', err.message);
    return [];
  }
}

/** 从文件名里抠出可比的大小：..._hotspot_8u514b01.zip → "8u514b01"。 */
function buildTag(fileName) {
  const m = String(fileName).match(/hotspot_([\w.]+)\.zip$/i);
  return m ? m[1] : fileName;
}

/** 按「国内镜像 → 官方」排好的 JDK 下载地址。 */
async function jdkUrls(release) {
  // 华为云只有 9 以后的版本，JDK 8 得靠清华的 Adoptium 镜像（境外 Adoptium 实测经常卡死）
  const [huawei, tuna] = await Promise.all([jdkMirrorUrls(release), tunaJdkUrls(release)]);
  return [...huawei, ...tuna, OFFICIAL.jdk(release)];
}

/* --------------------------------------------------------------- Gradle */

function gradleUrls(version) {
  const mirrors = enabled() ? GRADLE.map((fn) => fn(version)) : [];
  return [...mirrors, OFFICIAL.gradle(version)];
}

/* ------------------------------------------------------- maven 元数据源 */

/**
 * 取版本表用的 maven-metadata.xml：镜像在前，原站兜底。
 * Fabric 没有国内镜像，只有原站一条。
 */
const METADATA = {
  fabricLoader: { path: 'net/fabricmc/fabric-loader/maven-metadata.xml', origin: 'https://maven.fabricmc.net' },
  fabricApi: { path: 'net/fabricmc/fabric-api/fabric-api/maven-metadata.xml', origin: 'https://maven.fabricmc.net' },
  yarn: { path: 'net/fabricmc/yarn/maven-metadata.xml', origin: 'https://maven.fabricmc.net' },
  forge: { path: 'net/minecraftforge/forge/maven-metadata.xml', origin: 'https://maven.minecraftforge.net', mirror: MAVEN.forge },
  neoforge: { path: 'net/neoforged/neoforge/maven-metadata.xml', origin: 'https://maven.neoforged.net/releases', mirror: MAVEN.forge },
  // loom 的插件标记只发在 fabric 自己的 maven 上，没有国内镜像
  loom: { path: 'fabric-loom/fabric-loom.gradle.plugin/maven-metadata.xml', origin: 'https://maven.fabricmc.net' },
};

function metadataUrls(name) {
  const src = METADATA[name];
  if (!src) return [];
  const urls = [];
  if (src.mirror && enabled()) urls.push(`${src.mirror.replace(/\/+$/, '')}/${src.path}`);
  urls.push(`${src.origin.replace(/\/+$/, '')}/${src.path}`);
  return urls;
}

/* ------------------------------------------------- Gradle 初始化脚本 */

const INIT_NAME = 'lunar-mirrors.init.gradle';

/** 生成 init 脚本：让工程里声明的仓库先问国内镜像，原仓库继续兜底。 */
function initScriptText() {
  return `// 月梭 LunarLoom 自动写入（每次编译前覆盖）：仓库换国内镜像，产物与官方完全一致。
// 关掉镜像：设置文件里把 build.mirrors 改成 false，或删掉本文件。
def aliPublic = '${MAVEN.central}'
def aliGoogle = '${MAVEN.google}'
def aliPlugin = '${MAVEN.gradlePlugin}'
def lunaForge = '${MAVEN.forge}'

// 插件解析（settings.gradle 里的 plugins / pluginManagement）最先跑，先塞镜像
beforeSettings { settings ->
  settings.pluginManagement.repositories {
    maven { name = 'lunarAliyunPlugin'; url = aliPlugin }
    maven { name = 'lunarAliyunPublic'; url = aliPublic }
  }
}

allprojects { project ->
  // 判断这个工程是不是 Forge / NeoForge：它们要去 minecraftforge / neoforged 拿东西
  def buildFile = project.file('build.gradle')
  def text = buildFile.exists() ? buildFile.text : ''
  def needsForge = text.contains('minecraftforge') || text.contains('neoforged') || text.contains('ModDevGradle')

  def addMirrors = { repos ->
    repos.maven { name = 'lunarAliyunPublic'; url = aliPublic }
    repos.maven { name = 'lunarAliyunGoogle'; url = aliGoogle }
    if (needsForge) repos.maven { name = 'lunarBmclapiForge'; url = lunaForge }
  }

  // 这里早于工程自己的 build.gradle 执行，所以镜像自然排在最前面，
  // 官方仓库一个不少地留在后面兜底（镜像缺包时自动回退）。
  addMirrors(project.repositories)
  addMirrors(project.buildscript.repositories)
}
`;
}

/** 写一份 init 脚本到缓存目录，内容没变就不重写。返回路径；写不出来返回 ''。 */
let initCachePath = null;
function ensureInitScript() {
  if (!enabled()) return '';
  if (initCachePath && fs.existsSync(initCachePath)) return initCachePath;
  try {
    const dir = path.join(dirs.cache(), 'gradle');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, INIT_NAME);
    const text = initScriptText();
    let old = '';
    try {
      old = fs.readFileSync(file, 'utf8');
    } catch { /* 第一次写 */ }
    if (old !== text) fs.writeFileSync(file, text, 'utf8');
    initCachePath = file;
    return file;
  } catch (err) {
    log.warn('初始化脚本写不出来，本次编译不加速：', err.message);
    return '';
  }
}

/* ------------------------------------------------------------ npm 侧 */

/** 装依赖 / 打 exe 时该带的环境变量（npm 自己也会读 .npmrc，这里是双保险）。 */
function npmEnv() {
  if (!enabled()) return {};
  return {
    npm_config_registry: NPM,
    ELECTRON_MIRROR: ELECTRON,
  };
}

/** 给文档和设置页用的一张表。 */
function describe() {
  return [
    { what: 'npm 包', url: NPM, note: 'npm install 走这条' },
    { what: 'Electron 运行时', url: ELECTRON, note: 'npm run pack 首次下载' },
    { what: 'JDK', url: JDK_INDEX, note: '华为云 openjdk，17/21/25 都有' },
    { what: 'Gradle', url: 'https://mirrors.huaweicloud.com/gradle/', note: '备选腾讯云' },
    { what: 'mavenCentral', url: MAVEN.central, note: '编译时依赖' },
    { what: 'Forge / NeoForge', url: MAVEN.forge, note: 'BMCLAPI 镜像' },
  ];
}

module.exports = {
  NPM,
  ELECTRON,
  MAVEN,
  enabled,
  hostOf,
  jdkUrls,
  jdkMirrorUrls,
  gradleUrls,
  metadataUrls,
  initScriptText,
  ensureInitScript,
  npmEnv,
  describe,
};
