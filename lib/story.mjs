export const TIERS = Object.freeze({
  1: '没有交集',
  2: '同场',
  3: '同场交谈',
  4: '同属组织',
  5: '语音、故事里提到',
  6: '关系明确',
});

const TIER_LABELS = {
  zh: TIERS,
  en: ['', 'No overlap', 'Same scene', 'Talked together', 'Same group', 'Mentioned in voice or story', 'Defined relationship'],
  ja: ['', '接点なし', '同じ場面', '同じ場面で会話', '同じ組織', 'ボイス・ストーリーで言及', '明確な関係'],
  ko: ['', '접점 없음', '같은 장면', '같은 장면에서 대화', '같은 조직', '보이스·스토리에서 언급', '명확한 관계'],
};
const AMBER_LOCALE = { en: 'en', ja: 'jp', ko: 'kr' };
const BOND_WEIGHTS = {
  kin: [40, 1.5],
  'like-kin': [40, 1.5],
  affection: [30, 1.4],
  mentor: [30, 1.35],
  guardian: [30, 1.35],
  creator: [30, 1.35],
  succession: [30, 1.35],
  friend: [20, 1.25],
  partner: [20, 1.25],
  contract: [20, 1.2],
  debt: [15, 1.15],
  opinion: [15, 1.15],
  peer: [10, 1.1],
  superior: [10, 1.1],
  devotee: [10, 1.1],
  emanator: [10, 1.1],
};
const POSITIVE_BONDS = new Set([
  'kin', 'like-kin', 'affection', 'friend', 'partner', 'mentor', 'guardian', 'creator', 'succession',
]);
const CIRCLE_LEVELS = {
  zh: ['没有来往', '有来往', '常来往', '至交', '交集最多'],
  en: ['No contact', 'Some contact', 'Often together', 'Closest', 'Most contact'],
  ja: ['交流なし', '交流あり', 'よく交流', '親密', '接点が最も多い'],
  ko: ['교류 없음', '교류 있음', '자주 어울림', '가장 가까움', '접점이 가장 많음'],
};

function pairKey(a, b) {
  return [a, b].sort().join('|');
}

async function loadData(upstream, lang) {
  const [rawTies, rawWords, rawLayer] = await Promise.all([
    upstream.ties(),
    upstream.words(),
    lang === 'zh' ? null : upstream.tiesLayer(lang),
  ]);
  return {
    ties: rawTies.TIES ?? rawTies,
    words: rawWords.WORDS ?? rawWords,
    layer: rawLayer?.TIES_LAYER ?? rawLayer,
    lang,
  };
}

function sourceFor(data, id, questId) {
  const [title, url] = data.words.sources?.[id] ?? [];
  const amberId = data.layer?.quests?.[questId]?.[2];
  const amberLocale = AMBER_LOCALE[data.lang];
  return {
    sourceId: id ?? null,
    sourceTitle: title ?? null,
    url: amberId && amberLocale
      ? `https://gi.yatta.moe/${amberLocale}/archive/quest/${amberId}`
      : url ?? null,
    originalUrl: url ?? null,
  };
}

function questFor(data, id, sourceId) {
  const [title = id, group = '', category = null, order] = data.ties.quests[id] ?? [];
  const localized = data.layer?.quests?.[id];
  return {
    ...sourceFor(data, sourceId, id),
    id,
    title: localized?.[0] || title,
    group: localized?.[1] || group,
    category: group === '生日邮件' ? 'birthday-mail' : category,
    order,
  };
}

function sceneFor(data, sceneId, questId) {
  const [title = sceneId, speakers = [], otherSpeakers = 0] = data.ties.scenes[sceneId] ?? [];
  return {
    ...sourceFor(data, data.words.sceneSrc?.[sceneId], questId),
    sceneId,
    sceneTitle: data.layer?.scenes?.[sceneId] || title,
    speakers: speakers.map(([id, count]) => ({ id, count })),
    otherSpeakers,
  };
}

function questSourceIds(data) {
  const ids = new Map();
  for (const rows of Object.values(data.words.words)) {
    for (const [questId, , , , , sourceId] of rows) {
      if (sourceId && !ids.has(questId)) ids.set(questId, sourceId);
    }
  }
  for (const sceneId of Object.keys(data.ties.scenes)) {
    const questId = sceneId.replace(/-s\d+$/, '');
    const sourceId = data.words.sceneSrc?.[sceneId];
    if (sourceId && !ids.has(questId)) ids.set(questId, sourceId);
  }
  return ids;
}

function relationshipSource(data, row, localSourceIds, sourceIds) {
  const [category, questId, sceneIds, labels] = row;
  const sourceId = localSourceIds.get(questId)
    ?? sceneIds.map(id => data.words.sceneSrc?.[id]).find(Boolean)
    ?? sourceIds.get(questId);
  return {
    ...questFor(data, questId, sourceId),
    category,
    questId,
    labels: labels.map(label => data.layer?.labels?.[label] || label),
    scenes: sceneIds.map(sceneId => sceneFor(data, sceneId, questId)),
  };
}

export async function loadRelations(upstream, lang = 'zh') {
  const data = await loadData(upstream, lang);
  const sourceIds = questSourceIds(data);
  const relations = data.ties.ties.map(([a, b, tier, labels, organizations, sources, tags = []]) => {
    const localSourceIds = new Map();
    for (const [id, , , , , sourceId] of data.words.words[pairKey(a, b)] ?? []) {
      if (sourceId && !localSourceIds.has(id)) localSourceIds.set(id, sourceId);
    }
    return {
      a,
      b,
      tier,
      tierLabel: TIER_LABELS[lang]?.[tier] ?? TIERS[tier],
      labels: labels.map(label => data.layer?.labels?.[label] || label),
      organizations: organizations.map(org => data.layer?.orgs?.[org] || org),
      sources: sources.map(row => relationshipSource(data, row, localSourceIds, sourceIds)),
      tags,
    };
  });
  const quests = Object.keys(data.ties.quests).map(id => questFor(data, id, sourceIds.get(id)));
  return { relations, quests };
}

function useTraveler(text, traveler, layer) {
  if (traveler === 'aether') text = layer?.aether?.[text] || text;
  return text.replaceAll('他/她', traveler === 'aether' ? '他' : '她');
}

function evidenceText(data, text, translation, traveler) {
  const fallback = data.lang !== 'zh' && Boolean(text) && !translation;
  return {
    text: useTraveler(translation || text, traveler, fallback ? null : data.layer),
    language: fallback ? 'zh' : data.lang,
    fallback,
  };
}

function questFields(data, questId, sourceId) {
  const quest = questFor(data, questId, sourceId);
  return {
    sourceId: quest.sourceId,
    sourceTitle: quest.sourceTitle,
    url: quest.url,
    originalUrl: quest.originalUrl,
    questId,
    title: quest.title,
    group: quest.group,
    category: quest.category,
  };
}

function normalizeMention(data, row, translation, traveler) {
  const [questId, from, to, label, text, sourceId] = row;
  return {
    ...questFields(data, questId, sourceId),
    kind: 'quest',
    from,
    to,
    label: data.layer?.labels?.[label] || label,
    ...evidenceText(data, text, translation, traveler),
  };
}

function normalizeStoryMention(data, row, translation, traveler) {
  const [from, to, label, text, sourceId, section, paragraph] = row;
  const source = sourceFor(data, sourceId);
  return {
    ...source,
    kind: 'character-story',
    from,
    to,
    category: 'character-story',
    label,
    title: source.sourceTitle ?? label,
    storyId: label === '角色故事' && section >= 0 ? from : null,
    section,
    paragraph,
    ...evidenceText(data, text, translation, traveler),
  };
}

function normalizeProfile(data, key, traveler) {
  const profiles = data.words.profile?.[key] ?? {};
  return Object.entries(profiles).flatMap(([section, rows]) => rows.map((row, index) => {
    const [speakerNames, text, sourceId, questId, voiceLines, narration] = row;
    const names = speakerNames.split('\n').map(name => {
      if (!name.startsWith('name:')) return name || null;
      const literal = name.slice('name:'.length);
      return data.layer?.names?.[literal] || literal;
    });
    const voiceReference = sourceId.match(/^voice:(\d+)$/);
    return {
      ...questFields(data, questId || null, sourceId),
      section,
      speaker: names[0],
      speakers: names,
      voiceRow: voiceReference ? Number(voiceReference[1]) : null,
      voiceLines,
      narration: Boolean(narration),
      ...evidenceText(data, text, data.layer?.profile?.[key]?.[section]?.[index], traveler),
    };
  }));
}

export async function loadEvidence(upstream, lang, a, b, traveler = 'lumine') {
  const data = await loadData(upstream, lang);
  const key = pairKey(a, b);
  const mentions = (data.words.words[key] ?? []).map((row, index) =>
    normalizeMention(data, row, data.layer?.words?.[key]?.[index], traveler));
  const storyMentions = (data.words.story?.[key] ?? []).map((row, index) =>
    normalizeStoryMention(data, row, data.layer?.story?.[key]?.[index], traveler));
  const relationship = data.ties.ties.find(([a, b]) => pairKey(a, b) === key);
  const dialogue = (relationship?.[5] ?? []).flatMap(([, questId, sceneIds]) =>
    sceneIds.map(sceneId => ({
      ...questFields(data, questId),
      ...sceneFor(data, sceneId, questId),
    })));
  const profile = normalizeProfile(data, key, traveler);
  return { mentions: [...mentions, ...storyMentions], dialogue, profile };
}

export async function loadQuestEvidence(upstream, lang, id, traveler = 'lumine') {
  const data = await loadData(upstream, lang);
  if (!Object.hasOwn(data.ties.quests, id)) throw new Error(`找不到任务 ${id}`);

  const sourceIds = questSourceIds(data);
  const quest = questFor(data, id, sourceIds.get(id));
  const mentions = [];
  for (const [key, rows] of Object.entries(data.words.words)) {
    for (const [index, row] of rows.entries()) {
      if (row[0] !== id) continue;
      mentions.push(normalizeMention(data, row, data.layer?.words?.[key]?.[index], traveler));
    }
  }
  const dialogue = Object.keys(data.ties.scenes)
    .filter(sceneId => sceneId.replace(/-s\d+$/, '') === id)
    .map(sceneId => ({
      ...questFields(data, id),
      ...sceneFor(data, sceneId, id),
    }));
  return { quest, mentions, dialogue };
}

function characterStoryId(data, id) {
  const match = /^character-story-[^-]+-(.+)$/.exec(id);
  if (!match) return id;
  const slug = match[1];
  for (const [a, b] of data.ties.ties) {
    const character = [a, b].find(name => name.toLowerCase().replaceAll(' ', '-') === slug);
    if (character) return character;
  }
  return id;
}

function parseTranscriptLine(text) {
  const match = /^([^：:「」\s][^：:「」]{0,15}?)\s*[：:]\s*([\s\S]+)$/.exec(text);
  return match ? { speaker: match[1], text: match[2] } : { speaker: null, text };
}

export async function loadTranscript(upstream, lang, id, traveler = 'lumine') {
  let upstreamId = id;
  if (id.startsWith('character-story-')) {
    upstreamId = characterStoryId(await loadData(upstream, lang), id);
  }
  let language = lang;
  let raw;
  try {
    raw = await upstream.story(lang, upstreamId);
  } catch (error) {
    if (lang === 'zh') throw error;
  }
  if (!raw && lang !== 'zh') {
    raw = await upstream.story('zh', upstreamId);
    language = 'zh';
  }
  if (!Array.isArray(raw)) throw new Error(`没有找到 ${id} 的全文`);

  const layer = traveler === 'aether' && language !== 'zh' ? await upstream.tiesLayer(language) : null;
  const sections = raw.map(({ t, p }, index) => ({
    id: String(index + 1),
    title: t,
    lines: p.map(text => parseTranscriptLine(useTraveler(text, traveler, layer?.TIES_LAYER ?? layer))),
  }));
  const slug = encodeURIComponent(upstreamId.replaceAll(' ', '_'));
  return {
    id,
    upstreamId,
    language,
    requestedLanguage: lang,
    fallback: language !== lang,
    url: `https://ties.catforest.dev/genshin/story/${language}/${slug}.json`,
    sections,
  };
}

function circleEntry(relation, id, voice) {
  const questIds = new Set();
  let talk = 0;
  let scenes = 0;
  for (const source of relation.sources) {
    questIds.add(source.questId);
    for (const scene of source.scenes) {
      const a = scene.speakers.find(speaker => speaker.id === relation.a)?.count ?? 0;
      const b = scene.speakers.find(speaker => speaker.id === relation.b)?.count ?? 0;
      talk += 2 * Math.min(a, b);
      scenes += 1;
    }
  }

  let bond = null;
  let bonus = 0;
  let multiplier = 1;
  for (const tag of relation.tags) {
    const weight = BOND_WEIGHTS[tag];
    if (!weight) continue;
    if (weight[1] > multiplier || (weight[1] === multiplier && weight[0] > bonus)) {
      [bonus, multiplier] = weight;
      bond = tag;
    }
  }

  const clues = questIds.size;
  return {
    id,
    score: Math.round((talk + 3 * scenes + 3 * clues + 8 * voice + bonus) * multiplier),
    talk,
    scenes,
    clues,
    voice,
    bond,
    kin: relation.tags.includes('kin'),
    hostile: relation.tags.some(tag => tag === 'hostile' || tag === 'impersonate')
      && !relation.tags.some(tag => POSITIVE_BONDS.has(tag)),
    relation,
  };
}

function compareCircleEntries(a, b) {
  return Number(b.kin) - Number(a.kin) || b.score - a.score || a.id.localeCompare(b.id);
}

export function rankCircle(relations, characterId, voiceCount, lang = 'zh') {
  if (characterId === 'Traveler') return [];
  const entries = [];
  for (const relation of relations) {
    if (relation.a !== characterId && relation.b !== characterId) continue;
    const id = relation.a === characterId ? relation.b : relation.a;
    if (id === 'Traveler') continue;
    const entry = circleEntry(relation, id, voiceCount(id));
    if (entry.score > 0) entries.push(entry);
  }
  entries.sort(compareCircleEntries);

  const reference = entries.find(entry => !entry.kin && !entry.hostile)?.score
    ?? entries.find(entry => !entry.kin)?.score
    ?? entries[0]?.score
    ?? 0;
  let topCount = 0;
  for (const entry of entries) {
    const { kin, hostile, score } = entry;
    let level = 0;
    let named = 0;
    if (kin || (!hostile && reference && score >= 0.5 * reference && topCount < 4)) {
      level = 3;
      topCount += 1;
      named = kin || score >= 100 ? 3 : 4;
    } else if (reference && score >= 0.2 * reference) {
      level = 2;
      named = score < 30 ? 1 : 2;
    } else if (score >= 6) {
      level = 1;
      named = 1;
    }
    entry.level = level;
    entry.named = named;
    entry.levelLabel = (CIRCLE_LEVELS[lang] ?? CIRCLE_LEVELS.zh)[named];
  }
  return entries.sort((a, b) => Number(b.kin) - Number(a.kin)
    || b.level - a.level || b.score - a.score || a.id.localeCompare(b.id));
}
