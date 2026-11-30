import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SITE_ORIGIN = 'https://ties.catforest.dev';
const AUDIO_ORIGIN = 'https://ties-voice.catforest.dev/genshin';
const WIKI_AUDIO = 'https://static.wikia.nocookie.net/gensin-impact/images/';
const WIKI_PREFIX = { zh: 'ZH_', ja: 'JA_', en: '', ko: 'KO_' };
const REGION_LABELS = {
  Mondstadt: '蒙德',
  Liyue: '璃月',
  Inazuma: '稻妻',
  Sumeru: '须弥',
  Fontaine: '枫丹',
  Natlan: '纳塔',
  'Nod-Krai': '挪德卡莱',
  Snezhnaya: '至冬',
  '': '七国之外',
};
const ELEMENT_LABELS = {
  anemo: '风', geo: '岩', electro: '雷', dendro: '草',
  hydro: '水', pyro: '火', cryo: '冰', npc: '非可玩角色', traveler: '旅行者',
};
const TRAVELER_ALIASES = ['旅行者', '旅人', '派蒙', '空', '荧', 'Aether', 'Lumine', 'Paimon', 'パイモン', '여행자'];

export function characterUrl(id, lang = 'zh') {
  const prefix = lang === 'zh' ? '' : `/${lang}`;
  const slug = id.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${SITE_ORIGIN}${prefix}/genshin/${slug}`;
}

function aliasFromTitle(title) {
  return title.split(/[·・]/, 1)[0]
    .replace(/^关于/, '')
    .replace(/[「」]/g, '')
    .replace(/[….]+$/, '')
    .trim();
}

function playbackInfo(tail, lang, prefix) {
  if (!tail) {
    return { audioUrl: null, sourceUrl: null, audioLanguage: null };
  }
  const assetPath = tail.slice(5);
  let assetName;
  try {
    assetName = decodeURIComponent(assetPath);
  } catch {
    assetName = assetPath;
  }
  return {
    audioUrl: `${AUDIO_ORIGIN}/${encodeURIComponent(prefix + assetName)}.m4a`,
    sourceUrl: `${WIKI_AUDIO}${tail.slice(0, 5)}VO_${WIKI_PREFIX[lang]}${assetPath}.ogg/revision/latest`,
    audioLanguage: lang,
  };
}

export async function loadVoices(upstream, { lang = 'zh', voiceLang = lang, traveler = 'lumine' } = {}) {
  const textLayer = lang === 'zh' ? null : upstream.voiceLayer(lang);
  const audioLayer = voiceLang === lang ? textLayer : voiceLang === 'zh' ? null : upstream.voiceLayer(voiceLang);
  const [base, subtitles, clips] = await Promise.all([upstream.voiceBase(), textLayer, audioLayer]);
  const people = base.WTS_PEOPLE_DATA.map((person) => {
    const name = subtitles?.NAMES?.[person.id] ?? person.zh;
    const forms = (person.forms ?? []).map((form) => ({
      id: form.id,
      name: subtitles?.NAMES?.[form.id] ?? form.zh,
      nameZh: form.zh,
    }));
    const aliases = new Set([person.id, name, person.zh, ...forms.flatMap((form) => [form.id, form.name, form.nameZh])]);
    if (person.id === 'Traveler') {
      for (const alias of TRAVELER_ALIASES) aliases.add(alias);
    }
    return {
      id: person.id,
      name,
      nameZh: person.zh,
      aliases,
      element: person.el,
      elementZh: ELEMENT_LABELS[person.el] ?? person.el,
      region: person.region,
      regionZh: REGION_LABELS[person.region] ?? person.region,
      playable: person.el !== 'npc' && person.el !== 'traveler',
      traveler: person.el === 'traveler',
      rarity: person.star || null,
      releaseDate: person.rel || null,
      gender: person.g || null,
      forms,
      url: characterUrl(person.id, lang),
    };
  });

  const occurrences = new Map();
  const formsByRow = new Map((base.WTS_FORMS_DATA ?? []).map(([row, from, to]) => [row, { from, to }]));
  const lines = base.WTS_LINES_DATA.map(([speaker, listener, title, friendship, text, tail], row) => {
    const from = people[speaker];
    const to = people[listener];
    const forms = formsByRow.get(row);
    const stem = `${forms?.from || from.id}>${forms?.to || to.id}>${title}`;
    const occurrence = (occurrences.get(stem) ?? 0) + 1;
    occurrences.set(stem, occurrence);
    const key = occurrence === 1 ? stem : `${stem}#${occurrence}`;
    const translated = subtitles?.LINES?.[key];
    const translatedAudio = clips?.LINES?.[key];
    const aether = traveler === 'aether';
    const baseVariant = aether ? base.WTS_AETHER?.[row] : null;
    const textVariant = aether ? (lang === 'zh' ? baseVariant : subtitles?.AETHER?.[key]) : null;
    const audioVariant = aether ? (voiceLang === 'zh' ? baseVariant : clips?.AETHER?.[key]) : null;
    const voiceTail = voiceLang === 'zh' ? tail : translatedAudio?.[2];
    const subtitleTail = lang === 'zh' ? tail : translated?.[2];
    let audio = playbackInfo(textVariant ? textVariant[1] : subtitleTail, lang, subtitles?.R2_PREFIX ?? '');
    if (voiceLang !== lang && (audioVariant?.[1] || voiceTail)) {
      audio = playbackInfo(audioVariant?.[1] || voiceTail, voiceLang, clips?.R2_PREFIX ?? '');
    }
    const alias = aliasFromTitle(title);
    if (alias && !to.traveler && !alias.includes(to.nameZh)) to.aliases.add(alias);
    const translatedText = textVariant?.[0] || translated?.[1];
    return {
      id: row + 1,
      key,
      from: from.id,
      to: to.id,
      fromForm: forms?.from || null,
      toForm: forms?.to || null,
      title: translated?.[0] || title,
      text: translatedText || text,
      textLanguage: lang === 'zh' || !translatedText ? 'zh' : lang,
      friendship,
      ...audio,
    };
  });

  return {
    people: people.map((person) => ({ ...person, aliases: [...person.aliases] })),
    lines,
    stats: base.WTS_STATS_DATA,
  };
}

function runPlayer(command, args) {
  return new Promise((resolve, reject) => {
    const player = spawn(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
    player.once('error', reject);
    player.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} 播放失败（${signal || code}）`));
    });
  });
}

export async function playAudio(urls, { volume = 100 } = {}) {
  if (!Number.isFinite(volume) || volume < 0 || volume > 100) throw new Error('音量需在 0 到 100 之间');
  if (!urls.length) throw new Error('没有可播放的语音');
  const dir = await mkdtemp(join(tmpdir(), 'genshin-ties-'));
  try {
    for (const url of urls) {
      const audioUrl = new URL(url);
      if (audioUrl.protocol !== 'https:') throw new Error('语音地址必须使用 HTTPS');
      const response = await fetch(audioUrl, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`语音下载失败（HTTP ${response.status}）`);
      const clip = join(dir, 'voice.m4a');
      await writeFile(clip, Buffer.from(await response.arrayBuffer()));
      const players = [
        ['ffplay', ['-nodisp', '-autoexit', '-loglevel', 'error', '-volume', String(Math.round(volume)), clip]],
        ['mpv', ['--no-video', '--really-quiet', `--volume=${volume}`, '--', clip]],
      ];
      if (process.platform === 'darwin') players.unshift(['afplay', ['-v', String(volume / 100), clip]]);
      let played = false;
      for (const [command, args] of players) {
        try {
          await runPlayer(command, args);
          played = true;
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      if (!played) throw new Error('播放语音需要 afplay（macOS）、ffplay 或 mpv');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
