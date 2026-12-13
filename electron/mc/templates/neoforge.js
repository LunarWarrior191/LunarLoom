'use strict';
/**
 * NeoForge 模板（1.20.2 起）。
 *
 * 用 ModDevGradle（net.neoforged.moddev）而不是老的 NeoGradle：它不需要额外的
 * run 配置脚本，插件版本一填就能 build，是 NeoForge 官方现在推荐的写法。
 */
const { sanitizeModId, sanitizePackage, packagePath, className, displayName } = require('./common');
const resolve = require('../resolve');

async function plan(ctx) {
  const { target } = ctx;
  const mc = target.version;
  const modid = sanitizeModId(ctx.modid);
  const pkg = sanitizePackage(ctx.packageName, modid);
  const base = className(ctx.name, 'Mod');
  const cls = `${base}Mod`;
  const java = target.java || 21;
  const name = displayName(ctx);
  const neo = await resolve.neoforgeVersion(mc);
  const mdg = resolve.modDevGradleVersion(mc);
  const loaderMajor = String(neo).split('.')[0] || '21';

  const files = [];

  files.push({
    path: 'gradle.properties',
    content: `org.gradle.jvmargs=-Xmx3G
org.gradle.parallel=true
org.gradle.daemon=false

minecraft_version=${mc}
neo_version=${neo}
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
        maven { name = 'NeoForged'; url = 'https://maven.neoforged.net/releases' }
    }
}
rootProject.name = '${modid}'
`,
  });

  files.push({
    path: 'build.gradle',
    content: `plugins {
    id 'java-library'
    id 'net.neoforged.moddev' version '${mdg}'
}

version = mod_version
group = mod_group
base { archivesName = mod_id }

java.toolchain.languageVersion = JavaLanguageVersion.of(${java})

neoForge {
    version = project.neo_version

    parchment {
        // 参数名提示（可选）。去掉这三行也能编。
    }

    runs {
        client { client() }
        server { server() }
        data { data() }
    }

    mods {
        "\${mod_id}" {
            sourceSet sourceSets.main
        }
    }
}

repositories {
    maven { name = 'NeoForged'; url = 'https://maven.neoforged.net/releases' }
    mavenCentral()
}

tasks.withType(JavaCompile).configureEach {
    options.encoding = 'UTF-8'
}
`,
  });

  files.push({
    path: `src/main/java/${packagePath(pkg)}/${cls}.java`,
    content: `package ${pkg};

import com.mojang.logging.LogUtils;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.common.Mod;
import net.neoforged.fml.ModContainer;
import org.slf4j.Logger;

@Mod(${cls}.MODID)
public class ${cls} {
    public static final String MODID = "${modid}";
    private static final Logger LOGGER = LogUtils.getLogger();

    public ${cls}(IEventBus modEventBus, ModContainer modContainer) {
        LOGGER.info("[{}] 初始化完成", MODID);
    }
}
`,
  });

  files.push({
    path: 'src/main/resources/META-INF/neoforge.mods.toml',
    content: `modLoader="javafml"
loaderVersion="[${loaderMajor},)"
license="MIT"

[[mods]]
modId="${modid}"
version="1.0.0"
displayName="${name}"
${ctx.description ? `description='''${ctx.description}'''\n` : ''}authors="${(ctx.authors && ctx.authors[0]) || 'LunarLoom'}"

[[dependencies.${modid}]]
modId="neoforge"
type="required"
versionRange="[${loaderMajor},)"
ordering="NONE"
side="BOTH"

[[dependencies.${modid}]]
modId="minecraft"
type="required"
versionRange="[${mc},)"
ordering="NONE"
side="BOTH"
`,
  });

  files.push({
    path: `src/main/resources/assets/${modid}/lang/zh_cn.json`,
    content: `${JSON.stringify({ [`itemGroup.${modid}`]: name }, null, 2)}\n`,
  });
  files.push({
    path: `src/main/resources/assets/${modid}/lang/en_us.json`,
    content: `${JSON.stringify({ [`itemGroup.${modid}`]: name }, null, 2)}\n`,
  });
  files.push({ path: '.gitignore', content: '.gradle/\nbuild/\nrun/\n.idea/\n*.iml\n' });

  return {
    files,
    meta: {
      modid, pkg, mainClass: cls, java, loader: 'neoforge', mc,
      loaderVersion: neo, modDevGradle: mdg,
      entryFile: `src/main/java/${packagePath(pkg)}/${cls}.java`,
    },
  };
}

module.exports = { plan, loader: 'neoforge' };