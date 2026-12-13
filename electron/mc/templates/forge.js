'use strict';
/**
 * Forge 模板。
 *
 * 1.14 ~ 1.20.2 走 ForgeGradle 5 的 buildscript 写法，1.20.3 起（含 1.21.x）走
 * ForgeGradle 6 的 plugins 写法，26.x 走 ForgeGradle 7。三者结构差别不小，所以按
 * 大版本分三套，模组主类与 mods.toml 共用同一套生成逻辑。
 */
const { sanitizeModId, sanitizePackage, packagePath, className, displayName } = require('./common');
const resolve = require('../resolve');

function modsToml({ modid, name, description, authors, mc, loaderRange, java }) {
  return `modLoader="javafml"
loaderVersion="${loaderRange}"
license="MIT"
issueTrackerURL="https://example.com/issues"

[[mods]]
modId="${modid}"
version="1.0.0"
displayName="${name}"
${description ? `description='''${description}'''\n` : ''}authors="${authors}"
logoFile=""

[[dependencies.${modid}]]
    modId="forge"
    mandatory=true
    versionRange="[${mc},)"
    ordering="NONE"
    side="BOTH"

[[dependencies.${modid}]]
    modId="minecraft"
    mandatory=true
    versionRange="[${mc},)"
    ordering="NONE"
    side="BOTH"
`;
}

function mainClass({ pkg, cls, modid, mc }) {
  // 1.20.5 之后注册表变了，但一个空主类的写法从 1.14 到 1.21 都通用
  return `package ${pkg};

import com.mojang.logging.LogUtils;
import net.minecraftforge.eventbus.api.IEventBus;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.javafmlmod.FMLJavaModLoadingContext;
import org.slf4j.Logger;

@Mod(${cls}.MODID)
public class ${cls} {
    public static final String MODID = "${modid}";
    private static final Logger LOGGER = LogUtils.getLogger();

    public ${cls}(FMLJavaModLoadingContext context) {
        IEventBus bus = context.getModEventBus();
        LOGGER.info("[{}] 初始化完成", MODID);
    }
}
`;
}

async function plan(ctx) {
  const { target } = ctx;
  const mc = target.version;
  const modid = sanitizeModId(ctx.modid);
  const pkg = sanitizePackage(ctx.packageName, modid);
  const base = className(ctx.name, 'Mod');
  const cls = `${base}Mod`;
  const java = target.java || 17;
  const name = displayName(ctx);
  const authors = (ctx.authors && ctx.authors[0]) || 'LunarLoom';
  const forgeVersion = await resolve.forgeVersion(mc);
  const fg = resolve.forgeGradleVersion(mc);
  const modern = fg.startsWith('6') || fg.startsWith('7');

  const files = [];

  files.push({
    path: 'gradle.properties',
    content: `org.gradle.jvmargs=-Xmx3G
org.gradle.daemon=false
org.gradle.parallel=true

minecraft_version=${mc}
forge_version=${forgeVersion}
mod_version=1.0.0
mod_id=${modid}
mod_name=${name}
mod_group=${pkg}
`,
  });

  files.push({
    path: 'settings.gradle',
    content: `pluginManagement {
    repositories {
        gradlePluginPortal()
        maven { name = 'MinecraftForge'; url = 'https://maven.minecraftforge.net/' }
    }
}
rootProject.name = '${modid}'
`,
  });

  if (modern) {
    files.push({
      path: 'build.gradle',
      content: `plugins {
    id 'eclipse'
    id 'idea'
    id 'net.minecraftforge.gradle' version '[${fg},${bumpMinor(fg)})'
}

version = mod_version
group = mod_group
base { archivesName = mod_id }

java.toolchain.languageVersion = JavaLanguageVersion.of(${java})

minecraft {
    mappings channel: 'official', version: minecraft_version
    runs {
        client { workingDirectory project.file('run') }
        server { workingDirectory project.file('run') }
        data {
            workingDirectory project.file('run')
            args '--mod', mod_id, '--all', '--output', file('src/generated/resources/'), '--existing', file('src/main/resources/')
        }
    }
}

sourceSets.main.resources { srcDir 'src/generated/resources' }

repositories {
    maven { name = 'MinecraftForge'; url = 'https://maven.minecraftforge.net/' }
    mavenCentral()
}

dependencies {
    minecraft "net.minecraftforge:forge:\${minecraft_version}-\${forge_version}"
}

tasks.withType(JavaCompile).configureEach {
    options.encoding = 'UTF-8'
}

jar {
    manifest {
        attributes([
            'Specification-Title'     : mod_id,
            'Specification-Vendor'    : mod_group,
            'Implementation-Title'    : mod_name,
            'Implementation-Version'  : project.jar.archiveVersion,
        ])
    }
}
`,
    });
  } else {
    files.push({
      path: 'build.gradle',
      content: `buildscript {
    repositories {
        maven { url = 'https://maven.minecraftforge.net/' }
        mavenCentral()
    }
    dependencies {
        classpath group: 'net.minecraftforge.gradle', name: 'ForgeGradle', version: '${fg}', changing: true
    }
}
plugins {
    id 'eclipse'
    id 'idea'
    id 'maven-publish'
}
apply plugin: 'net.minecraftforge.gradle'

version = mod_version
group = mod_group
archivesBaseName = mod_id

java.toolchain.languageVersion = JavaLanguageVersion.of(${java})

minecraft {
    mappings channel: 'official', version: minecraft_version
    runs {
        client { workingDirectory project.file('run') }
        server { workingDirectory project.file('run') }
        data {
            workingDirectory project.file('run')
            args '--mod', mod_id, '--all', '--output', file('src/generated/resources/'), '--existing', file('src/main/resources/')
        }
    }
}

sourceSets.main.resources { srcDir 'src/generated/resources' }

repositories {
    maven { url = 'https://maven.minecraftforge.net/' }
    mavenCentral()
}

dependencies {
    minecraft "net.minecraftforge:forge:\${minecraft_version}-\${forge_version}"
}

tasks.withType(JavaCompile).configureEach {
    options.encoding = 'UTF-8'
}

jar.finalizedBy('reobfJar')
`,
    });
  }

  files.push({
    path: `src/main/java/${packagePath(pkg)}/${cls}.java`,
    content: mainClass({ pkg, cls, modid, mc }),
  });

  const loaderRange = modern ? '[1,)' : '[40,)';
  files.push({
    path: 'src/main/resources/META-INF/mods.toml',
    content: modsToml({ modid, name, description: ctx.description || '', authors, mc, loaderRange, java }),
  });

  files.push({
    path: `src/main/resources/assets/${modid}/lang/zh_cn.json`,
    content: `${JSON.stringify({ [`itemGroup.${modid}`]: name }, null, 2)}\n`,
  });
  files.push({
    path: `src/main/resources/assets/${modid}/lang/en_us.json`,
    content: `${JSON.stringify({ [`itemGroup.${modid}`]: name }, null, 2)}\n`,
  });
  files.push({ path: '.gitignore', content: '.gradle/\nbuild/\nrun/\n.idea/\n*.iml\nsrc/generated/\n' });

  return {
    files,
    meta: {
      modid, pkg, mainClass: cls, java, loader: 'forge', mc,
      loaderVersion: forgeVersion, forgeGradle: fg,
      entryFile: `src/main/java/${packagePath(pkg)}/${cls}.java`,
    },
  };
}

/** 把区间上界放宽一档，避免插件版本刚好不存在时解析失败。 */
function bumpMinor(v) {
  const m = String(v).match(/^(\d+)\.(\d+)/);
  if (!m) return v;
  return `${m[1]}.${Number(m[2]) + 2}.0`;
}

module.exports = { plan, loader: 'forge' };