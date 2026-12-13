/**
 * 设置弹层。
 *
 * 这里是「换成你自己的 API」的全部入口：
 *   · 模型：多套配置并存，随时切换（DeepSeek / OpenAI / Claude / Gemini / 中转站 / 本地）
 *   · 贴图：生图接口，没配也能用本地像素算法
 *   · 联网：搜索接口（可选）
 *   · 工具链：JDK / Gradle 路径与自动下载
 *
 * 渲染层的原则：改哪个字段就写哪个字段，key 留空 = 不改（主进程认掩码）。
 */
import { el, clear, fmtSize } from '../lib/dom.js';
import { toast } from '../api.js';

const KINDS = [
  { id: 'openai', name: 'OpenAI 兼容（/chat/completions）' },
  { id: 'anthropic', name: 'Anthropic（/messages）' },
  { id: 'gemini', name: 'Google Gemini' },
  { id: 'custom', name: '自定义网关（OpenAI 格式 + 自定义 header）' },
];

export class Settings {
  constructor({ onSaved, onProfilesChanged } = {}) {
    this.modal = document.getElementById('settingsModal');
    this.body = document.getElementById('settingsBody');
    this.hint = document.getElementById('settingsHint');
    this.saveBtn = document.getElementById('settingsSave');
    this.tabs = [...this.modal.querySelectorAll('.tab')];
    this.onSaved = onSaved || (() => {});
    this.onProfilesChanged = onProfilesChanged || (() => {});
    this.tab = 'model';
    this.cfg = null;
    this.presets = null;

    for (const closer of this.modal.querySelectorAll('[data-close]')) {
      closer.addEventListener('click', () => this.close());
    }
    this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.modal.hidden) this.close(); });
    for (const tab of this.tabs) {
      tab.addEventListener('click', () => {
        this.tab = tab.dataset.tab;
        for (const t of this.tabs) t.classList.toggle('on', t === tab);
        this.renderTab();
      });
    }
    this.saveBtn.addEventListener('click', () => this.save());
  }

  close() { this.modal.hidden = true; }

  async open(tab) {
    this.modal.hidden = false;
    if (tab) {
      this.tab = tab;
      for (const t of this.tabs) t.classList.toggle('on', t.dataset.tab === tab);
    }
    // 先把身体清空、标签禁用：配置还没读回来的时候点标签会读到 null
    // （以前这里会抛 TypeError，什么提示都没有）
    this.cfg = null;
    clear(this.body);
    this.hint.textContent = '读取配置…';
    for (const t of this.tabs) t.disabled = true;
    try {
      const [cfgRes, presetRes] = await Promise.all([window.api.config.get(), window.api.config.presets()]);
      this.cfg = cfgRes.ok ? cfgRes.data : null;
      this.presets = presetRes.ok ? presetRes.data : { PRESETS: [], IMAGE_PRESETS: [] };
    } catch (err) {
      this.cfg = null;
      this.hint.textContent = `读取配置失败：${err.message}`;
      return;
    } finally {
      for (const t of this.tabs) t.disabled = false;
    }
    if (!this.cfg) {
      this.hint.textContent = '读取配置失败';
      return;
    }
    this.renderTab();
  }

  renderTab() {
    clear(this.body);
    this.hint.textContent = '';
    if (!this.cfg) { this.hint.textContent = '配置还没读回来，稍等一下'; return; }
    if (this.tab === 'model') this.renderModel();
    else if (this.tab === 'image') this.renderImage();
    else if (this.tab === 'web') this.renderWeb();
    else if (this.tab === 'toolchain') this.renderToolchain();
    else this.renderAbout();
  }

  /* ------------------------------------------------------------ 模型 */

  renderModel() {
    const llm = this.cfg.llm;
    const wrap = el('div', null);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '12px';

    const intro = el('p', 'hint', '这套配置决定「谁在写代码」。可以放好几套随时切换；key 只存在本机。');
    wrap.appendChild(intro);

    for (const profile of llm.profiles) {
      wrap.appendChild(this.profileCard(profile, llm));
    }

    const addRow = el('div', 'chip-row');
    for (const preset of this.presets.PRESETS || []) {
      const btn = el('button', 'chip', `＋ ${preset.label}`);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        const id = `p${Date.now().toString(36)}`;
        llm.profiles.push({
          id,
          name: preset.label,
          kind: preset.kind,
          baseURL: preset.baseURL,
          apiKey: '',
          model: preset.model,
          contextWindow: preset.contextWindow || 128000,
          maxTokens: preset.maxTokens || 8192,
          temperature: 0.3,
          reasoning: preset.reasoning || 'off',
          headers: {},
          toolMode: 'native',
        });
        this.renderTab();
      });
      addRow.appendChild(btn);
    }
    wrap.appendChild(addRow);

    const crewField = el('div', 'field');
    crewField.appendChild(el('span', null, '帮手数量（subagent）'));
    const crew = el('select');
    for (const [value, label] of [['auto', '自动'], ['1', '1 个'], ['2', '2 个'], ['3', '3 个']]) {
      const opt = el('option', null, label);
      opt.value = value;
      if (String(llm.crew || 'auto') === value) opt.selected = true;
      crew.appendChild(opt);
    }
    crew.addEventListener('change', () => { llm.crew = crew.value; });
    crewField.appendChild(crew);
    wrap.appendChild(crewField);

    this.body.appendChild(wrap);
  }

  profileCard(profile, llm) {
    const card = el('div', `profile-card${profile.id === llm.activeProfileId ? ' on' : ''}`);
    const head = el('div', 'profile-head');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'activeProfile';
    radio.checked = profile.id === llm.activeProfileId;
    radio.addEventListener('change', () => {
      llm.activeProfileId = profile.id;
      this.renderTab();
    });
    const nameInput = el('input');
    nameInput.value = profile.name;
    nameInput.style.flex = '1';
    nameInput.addEventListener('input', () => { profile.name = nameInput.value; });
    head.append(radio, nameInput);
    const kindTag = el('span', 'tag', KINDS.find((k) => k.id === profile.kind)?.id || profile.kind);
    head.appendChild(kindTag);
    const del = el('button', 'icon-btn', '✕');
    del.type = 'button';
    del.title = '删除这套配置';
    del.addEventListener('click', () => {
      if (llm.profiles.length <= 1) { toast('至少留一套配置', 'err'); return; }
      llm.profiles = llm.profiles.filter((p) => p.id !== profile.id);
      if (llm.activeProfileId === profile.id) llm.activeProfileId = llm.profiles[0].id;
      this.renderTab();
    });
    head.appendChild(del);
    card.appendChild(head);

    const row1 = el('div', 'field-row');
    row1.append(
      this.field('接口格式', selectField(KINDS, profile.kind, (v) => { profile.kind = v; })),
      this.field('模型名', textField(profile.model, (v) => { profile.model = v; }, 'deepseek-chat')),
    );
    card.appendChild(row1);

    card.appendChild(this.field('接口地址（baseURL）', textField(profile.baseURL, (v) => { profile.baseURL = v; }, 'https://api.deepseek.com/v1')));
    card.appendChild(this.field('API Key（留空 = 不改）', textField(profile.apiKey, (v) => { profile.apiKey = v; }, 'sk-...', 'password')));

    const row2 = el('div', 'field-row');
    row2.append(
      this.field('上下文窗口（tokens）', numberField(profile.contextWindow, (v) => { profile.contextWindow = v; })),
      this.field('单次最多输出（tokens）', numberField(profile.maxTokens, (v) => { profile.maxTokens = v; })),
    );
    card.appendChild(row2);

    const row3 = el('div', 'field-row');
    row3.append(
      this.field('温度', numberField(profile.temperature, (v) => { profile.temperature = v; }, 0.1)),
      this.field('推理强度', selectField([
        { id: 'off', name: '关闭（快）' },
        { id: 'low', name: '低' },
        { id: 'medium', name: '中' },
        { id: 'high', name: '高（慢但更准）' },
      ], profile.reasoning || 'off', (v) => { profile.reasoning = v; })),
    );
    card.appendChild(row3);

    const toolField = this.field('工具调用方式', selectField([
      { id: 'native', name: '原生 function calling（推荐）' },
      { id: 'prompt', name: '提示词协议（模型不支持工具调用时）' },
    ], profile.toolMode || 'native', (v) => { profile.toolMode = v; }));
    card.appendChild(toolField);

    const actions = el('div', 'chip-row');
    const test = el('button', 'btn tiny', '测试连通');
    test.type = 'button';
    test.addEventListener('click', async () => {
      test.disabled = true;
      test.textContent = '测试中…';
      try {
        const res = await window.api.config.testProfile(profile);
        if (res.ok) {
          const d = res.data;
          toast(`连通正常（${d.ms} ms）：${d.reply || '无返回'}`, 'ok');
        } else {
          toast(`测试失败：${res.error}`, 'err');
        }
      } catch (err) {
        toast(`测试失败：${err.message}`, 'err');
      } finally {
        test.disabled = false;
        test.textContent = '测试连通';
      }
    });
    actions.appendChild(test);
    if (profile.hasKey) actions.appendChild(el('span', 'tag ok', '已配置 key'));
    else actions.appendChild(el('span', 'tag warn', '还没填 key'));
    card.appendChild(actions);
    return card;
  }

  field(label, control) {
    const box = el('label', 'field');
    box.appendChild(el('span', null, label));
    box.appendChild(control);
    return box;
  }

  /* ------------------------------------------------------------ 贴图 */

  renderImage() {
    const image = this.cfg.image;
    const wrap = el('div', null);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '12px';

    const enable = el('label', 'plan-toggle');
    enable.style.padding = '0';
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !!image.enabled;
    checkbox.addEventListener('change', () => { image.enabled = checkbox.checked; });
    const sw = el('span', 'switch'); sw.appendChild(el('i'));
    enable.append(checkbox, sw, el('b', null, '让 AI 用生图接口画贴图'));

    wrap.appendChild(enable);
    wrap.appendChild(el('p', 'hint', '关掉也能画贴图：程序内置换色板 + 噪点的像素算法，只是没有那么「有创意」。'));

    wrap.appendChild(this.field('接口类型', selectField([
      { id: 'openai-images', name: 'OpenAI Images（/images/generations）' },
      { id: 'custom-http', name: '自定义 HTTP' },
      { id: 'procedural', name: '不用 API（本地生成）' },
    ], image.kind, (v) => { image.kind = v; this.renderTab(); })));

    if (image.kind === 'openai-images' || image.kind === 'procedural') {
      wrap.appendChild(this.field('接口地址', textField(image.baseURL, (v) => { image.baseURL = v; }, 'https://api.openai.com/v1')));
      wrap.appendChild(this.field('API Key（留空 = 不改）', textField(image.apiKey, (v) => { image.apiKey = v; }, 'sk-...', 'password')));
      wrap.appendChild(this.field('模型', textField(image.model, (v) => { image.model = v; }, 'gpt-image-1')));
      wrap.appendChild(this.field('出图尺寸', selectField([
        { id: '1024x1024', name: '1024×1024' },
        { id: '512x512', name: '512×512' },
        { id: '256x256', name: '256×256' },
      ], image.size || '1024x1024', (v) => { image.size = v; })));
    } else {
      wrap.appendChild(this.field('请求地址', textField(image.url, (v) => { image.url = v; }, 'https://your-api/gen')));
      wrap.appendChild(this.field('API Key（留空 = 不改）', textField(image.apiKey, (v) => { image.apiKey = v; }, '', 'password')));
      wrap.appendChild(this.field('请求体模板（可用 {{prompt}} {{size}} {{model}}）',
        textArea(image.body, (v) => { image.body = v; }, '{"prompt":"{{prompt}}","size":"{{size}}","model":"{{model}}"}')));
      wrap.appendChild(this.field('返回里的图片字段路径', textField(image.responsePath, (v) => { image.responsePath = v; }, 'data.0.b64_json')));
      wrap.appendChild(el('p', 'hint', '图片字段可以是 base64，也可以是 http 链接。本程序会自动裁方、缩到 16×16、抠白底。'));
    }

    this.body.appendChild(wrap);
  }

  /* ------------------------------------------------------------ 联网 */

  renderWeb() {
    const web = this.cfg.web;
    const wrap = el('div', null);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '12px';

    const enable = el('label', 'plan-toggle');
    enable.style.padding = '0';
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !!web.enabled;
    checkbox.addEventListener('change', () => { web.enabled = checkbox.checked; });
    const sw = el('span', 'switch'); sw.appendChild(el('i'));
    enable.append(checkbox, sw, el('b', null, '开启联网搜索（可选）'));

    wrap.appendChild(enable);
    wrap.appendChild(el('p', 'hint', '不开也能正常做模组；开了之后 AI 可以查最新的 API 变化。'));
    wrap.appendChild(this.field('服务商', selectField([
      { id: 'tavily', name: 'Tavily' },
      { id: 'serper', name: 'Serper (Google)' },
    ], web.provider, (v) => { web.provider = v; })));
    wrap.appendChild(this.field('接口地址', textField(web.baseURL, (v) => { web.baseURL = v; })));
    wrap.appendChild(this.field('API Key（留空 = 不改）', textField(web.apiKey, (v) => { web.apiKey = v; }, '', 'password')));
    this.body.appendChild(wrap);
  }

  /* ------------------------------------------------------------ 工具链 */

  async renderToolchain() {
    const tc = this.cfg.toolchain;
    const wrap = el('div', null);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '14px';

    const diagBox = el('div', 'profile-card');
    diagBox.appendChild(el('div', 'hint', '正在检查本机的 JDK 与 Gradle…'));
    wrap.appendChild(diagBox);

    const runDiag = async () => {
      clear(diagBox);
      const res = await window.api.toolchain.diagnose();
      if (!res.ok) {
        diagBox.appendChild(el('p', 'hint', `检查失败：${res.error}`));
        return;
      }
      const d = res.data;
      const javaLine = el('div', 'kv');
      javaLine.append(el('b', null, 'JDK：'));
      javaLine.append(el('span', null, d.java ? `${d.java.version}（${d.java.home || d.java.path}）` : '没找到'));
      if (!d.java) javaLine.appendChild(el('span', 'tag warn', '需要安装'));
      diagBox.appendChild(javaLine);

      const gradleLine = el('div', 'kv');
      gradleLine.append(el('b', null, 'Gradle：'));
      gradleLine.append(el('span', null, d.gradle ? (d.gradle.version ? `${d.gradle.version}（${d.gradle.home || 'PATH'}）` : d.gradle.exe) : '没找到（首次编译会自动下载）'));
      diagBox.appendChild(gradleLine);

      const btnRow = el('div', 'chip-row');
      const jdkBtn = el('button', 'btn tiny', '下载 JDK 21');
      jdkBtn.type = 'button';
      jdkBtn.addEventListener('click', async () => {
        jdkBtn.disabled = true;
        jdkBtn.textContent = '下载中…';
        toast('开始下载 JDK，完成后会提示');
        const r = await window.api.toolchain.installJdk(this.cfg.toolchain.jdkRelease || 21);
        jdkBtn.disabled = false;
        jdkBtn.textContent = '下载 JDK 21';
        if (r.ok) { toast(`JDK ${r.data.version} 装好了`, 'ok'); runDiag(); }
        else toast(`JDK 下载失败：${r.error}`, 'err');
      });
      const gradleBtn = el('button', 'btn tiny', '下载 Gradle');
      gradleBtn.type = 'button';
      gradleBtn.addEventListener('click', async () => {
        gradleBtn.disabled = true;
        gradleBtn.textContent = '下载中…';
        const r = await window.api.toolchain.installGradle(this.cfg.toolchain.gradleVersion);
        gradleBtn.disabled = false;
        gradleBtn.textContent = '下载 Gradle';
        if (r.ok) { toast('Gradle 装好了', 'ok'); runDiag(); }
        else toast(`Gradle 下载失败：${r.error}`, 'err');
      });
      btnRow.append(jdkBtn, gradleBtn);
      diagBox.appendChild(btnRow);
      diagBox.appendChild(el('p', 'hint', `工具链目录：${d.toolchainDir}`));
    };
    runDiag();

    wrap.appendChild(this.field('JDK 路径（可选，填 JDK 根目录）', textField(tc.javaPath, (v) => { tc.javaPath = v; }, 'C:\\Program Files\\Java\\jdk-21')));
    wrap.appendChild(this.field('Gradle 路径（可选，填 Gradle 根目录）', textField(tc.gradlePath, (v) => { tc.gradlePath = v; }, 'C:\\gradle-8.10.2')));
    wrap.appendChild(this.field('Gradle 版本（自动下载时用）', textField(tc.gradleVersion, (v) => { tc.gradleVersion = v; }, '8.10.2')));

    const autoRow = el('label', 'plan-toggle');
    autoRow.style.padding = '0';
    const auto = el('input');
    auto.type = 'checkbox';
    auto.checked = tc.autoDownloadJdk !== false;
    auto.addEventListener('change', () => { tc.autoDownloadJdk = auto.checked; });
    const sw = el('span', 'switch'); sw.appendChild(el('i'));
    autoRow.append(auto, sw, el('b', null, '缺 JDK 时自动下载（约 200MB）'));
    wrap.appendChild(autoRow);

    const build = this.cfg.build;
    wrap.appendChild(this.field('编译超时（秒）', numberField(build.timeoutSeconds, (v) => { build.timeoutSeconds = v; })));
    const offlineRow = el('label', 'plan-toggle');
    offlineRow.style.padding = '0';
    const offline = el('input');
    offline.type = 'checkbox';
    offline.checked = !!build.offline;
    offline.addEventListener('change', () => { build.offline = offline.checked; });
    const sw2 = el('span', 'switch'); sw2.appendChild(el('i'));
    offlineRow.append(offline, sw2, el('b', null, '离线编译（--offline，依赖已经在缓存里时用）'));
    wrap.appendChild(offlineRow);

    this.body.appendChild(wrap);
  }

  /* ------------------------------------------------------------ 关于 */

  async renderAbout() {
    const res = await window.api.app.meta();
    const wrap = el('div', null);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '10px';
    if (res.ok) {
      const d = res.data;
      const add = (k, v, action) => {
        const line = el('div', 'kv');
        line.append(el('b', null, `${k}：`));
        line.append(el('span', null, v));
        if (action) {
          const b = el('button', 'link', '打开');
          b.style.marginLeft = '8px';
          b.style.color = 'var(--blue)';
          b.addEventListener('click', action);
          line.appendChild(b);
        }
        wrap.appendChild(line);
      };
      add('版本', `月梭 LunarLoom ${d.version}（Electron ${d.electron}）`);
      add('副标', 'LUNAR AI Minecraft Mod Harness');
      add('包名 / 仓库', 'lunar-rig · 命令行 lrig');
      add('平台', d.platform);
      add('数据目录', d.paths.userData, () => window.api.app.openPath('userData'));
      add('工程目录', d.paths.projects, () => window.api.app.openPath('projects'));
      add('工具链', d.paths.toolchain, () => window.api.app.openPath('toolchain'));
      add('日志', d.logFile, () => window.api.app.revealFile(d.logFile));
    }
    wrap.appendChild(el('p', 'hint', '这个程序是本机工具：不登录、不上传、不统计。模型请求直接发给你自己配置的接口。'));
    this.body.appendChild(wrap);
  }

  /* ------------------------------------------------------------ 保存 */

  async save() {
    this.saveBtn.disabled = true;
    this.saveBtn.textContent = '保存中…';
    try {
      const res = await window.api.config.save(this.cfg);
      if (!res.ok) throw new Error(res.error);
      this.cfg = res.data;
      toast('设置已保存', 'ok');
      this.onSaved(this.cfg);
      this.onProfilesChanged(this.cfg);
      // 存完就关：以前保存后弹层留在原地，看起来像「点了没反应」
      this.close();
    } catch (err) {
      toast(`保存失败：${err.message}`, 'err');
    } finally {
      this.saveBtn.disabled = false;
      this.saveBtn.textContent = '保存';
    }
  }
}

function textField(value, onChange, placeholder = '', type = 'text') {
  const input = el('input');
  input.type = type;
  input.value = value ?? '';
  input.placeholder = placeholder;
  input.addEventListener('input', () => onChange(input.value));
  return input;
}

function textArea(value, onChange, placeholder = '') {
  const area = el('textarea');
  area.value = value ?? '';
  area.placeholder = placeholder;
  area.addEventListener('input', () => onChange(area.value));
  return area;
}

function numberField(value, onChange, step = 1) {
  const input = el('input');
  input.type = 'number';
  input.step = String(step);
  input.value = value ?? '';
  input.addEventListener('input', () => onChange(Number(input.value)));
  return input;
}

function selectField(options, value, onChange) {
  const sel = el('select');
  for (const opt of options) {
    const node = el('option', null, opt.name);
    node.value = opt.id;
    if (opt.id === value) node.selected = true;
    sel.appendChild(node);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}