import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const origin = 'https://ties.catforest.dev';
const assetPath = /^\/_next\/static\/chunks\/[A-Za-z0-9_.~-]+\.js$/;
const languages = new Set(['zh', 'en', 'ja', 'ko']);
const cacheTtlMs = 60 * 60 * 1000;
const mandatoryVoiceFields = ['WTS_PEOPLE_DATA', 'WTS_LINES_DATA', 'WTS_STATS_DATA'];

function unsupportedSchema(detail) {
  return new Error(`站点数据格式已变更（${detail}）。请更新 genshin-ties。`);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeString(raw) {
  if (raw[0] === '"') {
    try {
      return JSON.parse(raw);
    } catch {
      // JavaScript literals also permit escape sequences such as \x27.
    }
  }

  const escapes = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' };
  return raw.slice(1, -1).replace(
    /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g,
    (_, codePoint, codeUnit, byte, character) => {
      if (codePoint) return String.fromCodePoint(Number.parseInt(codePoint, 16));
      if (codeUnit || byte) return String.fromCharCode(Number.parseInt(codeUnit || byte, 16));
      if (/^[\r\n]/.test(character)) return '';
      return Object.hasOwn(escapes, character) ? escapes[character] : character;
    },
  );
}

// This deliberately accepts data literals only. Downloaded code is never executed.
function readLiteral(source, start) {
  const tokenPattern = /\s*("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[\p{ID_Start}_$][\p{ID_Continue}$]*|[{}\[\]:,;])/uy;
  tokenPattern.lastIndex = start;
  const nextToken = () => tokenPattern.exec(source)?.[1];
  let token = nextToken();

  function consume(expected) {
    if (expected && token !== expected) throw unsupportedSchema(`缺少 ${expected}`);
    if (token === undefined) throw unsupportedSchema('数据表达式不受支持');
    const current = token;
    token = nextToken();
    return current;
  }

  function collection(close, parseItem) {
    const items = [];
    while (token !== close) {
      items.push(parseItem());
      if (token === close) break;
      consume(',');
    }
    consume(close);
    return items;
  }

  function value(depth = 0) {
    if (depth > 80) throw unsupportedSchema('数据嵌套过深');
    const current = consume();
    if (current === '[') return collection(']', () => value(depth + 1));
    if (current === '{') {
      return Object.fromEntries(collection('}', () => {
        const key = consume();
        if (!/^["'\p{ID_Start}_$0-9]/u.test(key)) throw unsupportedSchema('无效的对象键');
        consume(':');
        return [key[0] === '"' || key[0] === "'" ? decodeString(key) : key, value(depth + 1)];
      }));
    }
    if (current[0] === '"' || current[0] === "'") return decodeString(current);
    if (/^-?[\d.]/.test(current)) return Number(current);
    if (current === 'null') return null;
    if (current === 'false') return false;
    if (current === 'true') return true;
    throw unsupportedSchema('遇到非数据字面量');
  }

  const result = value();
  if (![',', ']', ';'].includes(token)) throw unsupportedSchema('数据字面量后有不支持的内容');
  return result;
}

function readExport(source, field, { optional = false, fallback } = {}) {
  const declaration = new RegExp(`(?:\\[|,)\\s*"${field}"\\s*,\\s*0\\s*,\\s*`).exec(source);
  if (!declaration) {
    if (optional) return fallback;
    throw unsupportedSchema(`找不到 ${field}`);
  }
  let start = declaration.index + declaration[0].length;
  try {
    const reference = /^([A-Za-z_$][\w$]*)\s*[,\]]/.exec(source.slice(start, start + 100));
    if (reference && !['true', 'false', 'null'].includes(reference[1])) {
      const assignment = new RegExp(`(?:let|const|var)\\s+${escapeRegExp(reference[1])}\\s*=\\s*`).exec(source);
      if (!assignment) throw unsupportedSchema(`找不到 ${field} 的数据`);
      start = assignment.index + assignment[0].length;
    }
    return readLiteral(source, start);
  } catch (error) {
    throw new Error(`无法读取站点数据 ${field}。${error.message}`, { cause: error });
  }
}

function locateLanguageModules(table) {
  const entries = [...table.matchAll(/\b(en|ja|ko)\s*:\s*\(\)\s*=>\s*[\w$]+\.A\((\d+)\)/g)];
  if (entries.length !== 3) throw unsupportedSchema('找不到语言数据的加载位置');
  return Object.fromEntries(entries.map(([, language, id]) => [language, id]));
}

function locateModules(chunks) {
  const game = chunks.find((data) => /\["GENSHIN",0,/.test(data));
  const story = chunks.find((data) => /genshin:\{ties:/.test(data));
  if (!game || !story) throw unsupportedSchema('找不到原神页面的数据入口');

  const gameConfig = /let\s+[\w$]+=\(\)=>[\w$]+\.A\((\d+)\),[\w$]+=\{id:"genshin",asset:"\/genshin"/.exec(game);
  const voiceLayers = /\{([^{}]+)\};[\w$]+\.s\(\["LAYERS",0,[\w$]+\]/.exec(game);
  const storyConfig = /genshin:\{ties:\(\)=>[\w$]+\.A\((\d+)\),words:\(\)=>[\w$]+\.A\((\d+)\)/.exec(story);
  const storyLayers = /genshin:\{([^{}]+\.TIES_LAYER[^{}]*)\}/.exec(story);
  if (!gameConfig || !voiceLayers || !storyConfig || !storyLayers) {
    throw unsupportedSchema('找不到原神关系与语音数据的加载位置');
  }

  const mailBody = /\b([\w$]+)\s*&&\s*\(\1=[\w$]+\.A\((\d+)\)\),\1\),([\w$]+)\[[\w$]+\]\?\.\(\)\.catch\(\(\)=>null\)\?\?null/.exec(story);
  const mailLayers = mailBody && new RegExp(`[,;]${escapeRegExp(mailBody[3])}=\\{([^{}]+)\\}`).exec(story);

  return {
    voice: gameConfig[1],
    voices: locateLanguageModules(voiceLayers[1]),
    ties: storyConfig[1],
    words: storyConfig[2],
    tiesLayers: locateLanguageModules(storyLayers[1]),
    mail: mailBody?.[2],
    mailLayers: mailLayers && locateLanguageModules(mailLayers[1]),
  };
}

function locatePaths(chunks, id) {
  if (!id) throw unsupportedSchema('找不到请求的数据入口');
  const pattern = new RegExp(`(?:^|,)\\s*${id}\\s*,\\s*[\\w$]+=>\\{[\\w$]+\\.v\\([\\w$]+=>Promise\\.all\\((\\[[^\\]]+\\])`);
  for (const data of chunks) {
    const match = pattern.exec(data);
    if (match) {
      const paths = JSON.parse(match[1]).map((path) => `/_next/${path}`);
      if (paths.length && paths.every((path) => assetPath.test(path))) return paths;
    }
  }
  throw unsupportedSchema(`找不到站点模块 ${id} 的资源地址`);
}

function defaultCacheDir() {
  return process.env.GENSHIN_TIES_CACHE_DIR || join(
    process.env.XDG_CACHE_HOME || (process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : join(homedir(), '.cache')),
    'genshin-ties',
  );
}

function checkLanguage(lang) {
  if (!languages.has(lang)) throw new Error(`不支持语言 ${lang}。可用语言为 zh、en、ja、ko。`);
}

export function createUpstream({ refresh = false, offline = false, cacheDir = defaultCacheDir(), fetchImpl = globalThis.fetch } = {}) {
  if (offline && refresh) throw new Error('离线模式无法同时刷新数据。');
  const pending = new Map();
  let discovery;

  async function save(path, value) {
    if (!path) return;
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(temp, value, 'utf8');
      await rename(temp, path);
    } catch {
      await rm(temp, { force: true }).catch(() => {});
    }
  }

  async function download(path, { missing = false, ttl = cacheTtlMs } = {}) {
    const filename = cacheDir && join(cacheDir, createHash('sha256').update(path).digest('hex'));
    if (filename && !refresh) {
      try {
        const age = Date.now() - (await stat(filename)).mtimeMs;
        if (offline || age < ttl) {
          const value = await readFile(filename, 'utf8');
          return missing && value === '' ? null : value;
        }
      } catch (error) {
        if (error.code !== 'ENOENT' && offline) throw error;
      }
    }
    if (offline) throw new Error(`离线缓存缺少 ${path}。首次使用此查询需要联网。`);

    let response;
    try {
      response = await fetchImpl(new URL(path, origin), { redirect: 'error', signal: AbortSignal.timeout(25_000) });
    } catch (error) {
      throw new Error(`无法连接原神关系网 ${path}。${error.cause?.code || error.message}`, { cause: error });
    }
    if (missing && response.status === 404) {
      await save(filename, '');
      return null;
    }
    if (!response.ok) throw new Error(`原神关系网请求失败（HTTP ${response.status}）${path}`);
    const data = await response.text();
    await save(filename, data);
    return data;
  }

  function get(path, options) {
    if (!pending.has(path)) pending.set(path, download(path, options));
    return pending.get(path);
  }

  function getChunk(path) {
    return get(path, { ttl: Infinity });
  }

  async function discover() {
    const html = await get('/genshin');
    const paths = [...new Set(html.match(/\/_next\/static\/chunks\/[A-Za-z0-9_.~-]+\.js\b/g))];
    if (!paths.length) throw unsupportedSchema('页面没有数据脚本');
    const chunks = await Promise.all(paths.map(getChunk));
    return { chunks, modules: locateModules(chunks) };
  }

  async function sourceFor(select) {
    discovery ??= discover();
    const { chunks, modules } = await discovery;
    const paths = locatePaths(chunks, select(modules));
    return (await Promise.all(paths.map(getChunk))).join('\n');
  }

  return {
    async voiceBase() {
      const source = await sourceFor((modules) => modules.voice);
      return {
        ...Object.fromEntries(mandatoryVoiceFields.map((field) => [field, readExport(source, field)])),
        WTS_FORMS_DATA: readExport(source, 'WTS_FORMS_DATA', { optional: true, fallback: [] }),
        WTS_AETHER: readExport(source, 'WTS_AETHER', { optional: true, fallback: {} }),
        WTS_VOICE_BASE: readExport(source, 'WTS_VOICE_BASE', { optional: true }),
      };
    },
    async voiceLayer(lang) {
      checkLanguage(lang);
      if (lang === 'zh') return null;
      const source = await sourceFor((modules) => modules.voices[lang]);
      return {
        AETHER: readExport(source, 'AETHER', { optional: true, fallback: {} }),
        LINES: readExport(source, 'LINES'),
        NAMES: readExport(source, 'NAMES'),
        R2_PREFIX: readExport(source, 'R2_PREFIX'),
      };
    },
    async ties() {
      return readExport(await sourceFor((modules) => modules.ties), 'TIES');
    },
    async words() {
      return readExport(await sourceFor((modules) => modules.words), 'WORDS');
    },
    async tiesLayer(lang) {
      checkLanguage(lang);
      if (lang === 'zh') return null;
      return readExport(await sourceFor((modules) => modules.tiesLayers[lang]), 'TIES_LAYER');
    },
    async mails() {
      const source = await sourceFor((modules) => modules.mail);
      return {
        MAILS: readExport(source, 'MAILS'),
        MAIL_SOURCE: readExport(source, 'MAIL_SOURCE'),
      };
    },
    async mailLayer(lang) {
      checkLanguage(lang);
      if (lang === 'zh') return null;
      return readExport(await sourceFor((modules) => modules.mailLayers?.[lang]), 'MAILS_L');
    },
    async story(lang, id) {
      checkLanguage(lang);
      if (typeof id !== 'string' || !id.trim()) throw new Error('缺少剧情页名称。');
      const key = encodeURIComponent(id.replace(/ /g, '_'));
      const data = await get(`/genshin/story/${lang}/${key}.json`, { missing: true });
      if (data === null) return null;
      try {
        const story = JSON.parse(data);
        if (!Array.isArray(story)) throw unsupportedSchema('剧情页不是章节列表');
        return story;
      } catch (error) {
        throw new Error(`无法读取剧情页 ${id}。${error.message}`, { cause: error });
      }
    },
  };
}
