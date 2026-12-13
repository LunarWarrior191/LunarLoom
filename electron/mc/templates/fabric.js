'use strict';
/**
 * Fabric 模板（1.14 起全部版本通用结构，靠 loom / yarn / loader 版本区分）。
 *
 * 生成的工程是可以直接 `gradle build` 的真工程：build.gradle、settings.gradle、
 * gradle.properties、fabric.mod.json、入口类、中英语言文件都在。
 * AI 拿到这份骨架之后往里加物品、方块、配方即可。
 */
const { sanitizeModId, sanitizePackage, packagePath, className, displayName } = require('./common');
const resolve = require('../resolve');

async function plan(ctx) {
  const { dir, target } = ctx;
  const mc = target.version;
  const modid = sanitizeModId(ctx.modid);
  const pkg = sanitizePackage(ctx.packageName, modid);
  const mainClass = className(ctx.name, 'Mod');
  const cls = `${mainClass}Mod`;
  const java = target.java || 17;

  const v = await resolve.fabricVersions(mc);
  const loom = await resolve.loomVersion(mc);
  const loader = v.loader;
  const yarn = v.yarn;
  const api = v.api;

  const files = [];

  files.push({
    path: 'gradle.properties',
    content: `# 由 LunarLoom 生成
org.gradle.jvmargs=-Xmx2G
org.gradle.parallel=true

minecraft_version=${mc}
yarn_mappings=${yarn}
loader_version=${loader}
fabric_version=${api || ''}

mod_version=1.0.0
maven_group=${pkg}
archives_base_name=${modid}
`,
  });

  files.push({
    path: 'settings.gradle',
    content: `pluginManagement {
    repositories {
        maven { name = 'Fabric'; url = 'https://maven.fabricmc.net/' }
        mavenCentral()
        gradlePluginPortal()
    }
}
rootProject.name = '${modid}'
`,
  });

  files.push({
    path: 'build.gradle',
    content: `plugins {
    id 'fabric-loom' version '${loom}'
    id 'maven-publish'
}

version = project.mod_version
group = project.maven_group

base {
    archivesName = project.archives_base_name
}

repositories {
    mavenCentral()
    maven { url = 'https://maven.fabricmc.net/' }
}

dependencies {
    minecraft "com.mojang:minecraft:\${project.minecraft_version}"
    mappings "net.fabricmc:yarn:\${project.yarn_mappings}:v2"
    modImplementation "net.fabricmc:fabric-loader:\${project.loader_version}"
${api ? `    modImplementation "net.fabricmc.fabric-api:fabric-api:\${project.fabric_version}"\n` : ''}}

processResources {
    inputs.property "version", project.version
    filesMatching("fabric.mod.json") {
        expand "version": project.version
    }
}

tasks.withType(JavaCompile).configureEach {
    it.options.encoding = "UTF-8"
    it.options.release = ${java}
}

java {
    withSourcesJar()
    sourceCompatibility = JavaVersion.VERSION_${java}
    targetCompatibility = JavaVersion.VERSION_${java}
}

jar {
    from("LICENSE") {
        rename { "\${it}_\${project.base.archivesName.get()}" }
    }
}
`,
  });

  files.push({
    path: `src/main/java/${packagePath(pkg)}/${cls}.java`,
    content: `package ${pkg};

import net.fabricmc.api.ModInitializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class ${cls} implements ModInitializer {
    public static final String MOD_ID = "${modid}";
    public static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);

    @Override
    public void onInitialize() {
        LOGGER.info("[{}] 初始化完成", MOD_ID);
    }
}
`,
  });

  files.push({
    path: 'src/main/resources/fabric.mod.json',
    content: `${JSON.stringify({
      schemaVersion: 1,
      id: modid,
      version: '1.0.0',
      name: displayName(ctx),
      description: ctx.description || '由 LunarLoom 制作的模组',
      authors: ctx.authors || ['LunarLoom'],
      license: 'MIT',
      environment: '*',
      entrypoints: { main: [`${pkg}.${cls}`] },
      mixins: [],
      depends: {
        fabricloader: '>=0.14.0',
        minecraft: `>=${mc}`,
        java: `>=${java}`,
        ...(api ? { 'fabric-api': '*' } : {}),
      },
    }, null, 2)}\n`,
  });

  files.push({
    path: `src/main/resources/assets/${modid}/lang/zh_cn.json`,
    content: `${JSON.stringify({ [`itemGroup.${modid}`]: displayName(ctx) }, null, 2)}\n`,
  });
  files.push({
    path: `src/main/resources/assets/${modid}/lang/en_us.json`,
    content: `${JSON.stringify({ [`itemGroup.${modid}`]: displayName(ctx) }, null, 2)}\n`,
  });

  files.push({ path: '.gitignore', content: '.gradle/\nbuild/\nrun/\n.idea/\n*.iml\n' });

  return {
    files,
    meta: {
      modid, pkg, mainClass: cls, java, loader: 'fabric', mc,
      loaderVersion: loader, apiVersion: api, loom,
      entryFile: `src/main/java/${packagePath(pkg)}/${cls}.java`,
    },
  };
}

module.exports = { plan, loader: 'fabric' };
