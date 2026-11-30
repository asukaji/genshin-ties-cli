#!/usr/bin/env node

import { parseArgs } from 'node:util'
import { createUpstream } from './lib/upstream.mjs'
import { loadVoices, playAudio } from './lib/voices.mjs'
import { TIERS, loadRelations, loadEvidence, loadQuestEvidence, loadTranscript, rankCircle } from './lib/story.mjs'

const origin = 'https://ties.catforest.dev'
const languages = ['zh', 'en', 'ja', 'ko']
const categoryNames = {
  'archon-quest': '魔神任务', 'story-quest': '传说任务', hangout: '邀约', 'world-quest': '世界任务',
  limited: '活动', document: '书信与书籍', 'character-story': '角色故事', anecdote: '游逸旅闻',
  teapot: '尘歌壶', 'birthday-mail': '生日邮件',
}

const commonOptions = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  lang: { type: 'string', default: 'zh' },
  json: { type: 'boolean' },
  refresh: { type: 'boolean' },
  offline: { type: 'boolean' },
}
const optionTypes = Object.fromEntries([
  'region', 'element', 'limit', 'mode', 'tier', 'direction', 'voice-lang', 'traveler',
  'category', 'rank', 'volume', 'year',
].map((name) => [name, { type: 'string' }]))
Object.assign(optionTypes, {
  playable: { type: 'boolean' }, all: { type: 'boolean' }, dialog: { type: 'boolean' },
})

const commands = {
  characters: { usage: 'characters [角色名]', about: '列出或搜索角色', arity: [0, 1], options: ['region', 'element', 'playable', 'limit', 'all'] },
  character: { usage: 'character <角色>', about: '查看角色资料及关系概况', arity: [1, 1], options: ['traveler'] },
  relations: { usage: 'relations <角色>', about: '查看角色的关系网', arity: [1, 1], options: ['mode', 'tier', 'direction', 'limit', 'all'] },
  pair: { usage: 'pair <角色A> <角色B>', about: '查看两人的关系、语音和剧情证据', arity: [2, 2], options: ['voice-lang', 'traveler', 'direction', 'limit', 'all'] },
  voices: { usage: 'voices <角色> [另一角色]', about: '查看语音台词及音频链接', arity: [1, 2], options: ['voice-lang', 'traveler', 'direction', 'limit', 'all'] },
  play: { usage: 'play <语音编号或键> | play <角色A> <角色B> --dialog', about: '播放单条语音或交替播放两人的语音', arity: [1, 2], options: ['voice-lang', 'traveler', 'dialog', 'volume', 'limit', 'all'] },
  quests: { usage: 'quests [关键词]', about: '搜索站点收录的任务和出处', arity: [0, 1], options: ['category', 'limit', 'all'] },
  quest: { usage: 'quest <任务 ID>', about: '查看剧情摘录、同场记录及全文出处', arity: [1, 1], options: ['traveler', 'limit', 'all'] },
  story: { usage: 'story <角色>', about: '阅读完整角色故事', arity: [1, 1], options: ['traveler', 'limit', 'all'] },
  mail: { usage: 'mail <角色> [年份]', about: '查看角色生日邮件', arity: [1, 2], options: ['year', 'limit', 'all'] },
  stats: { usage: 'stats', about: '查看收录数量和关系排行', arity: [0, 0], options: ['rank', 'limit', 'all'] },
  link: { usage: 'link [角色A [角色B]]', about: '生成原站可分享链接', arity: [0, 2], options: ['mode'] },
  sources: { usage: 'sources', about: '查看数据来源', arity: [0, 0], options: [] },
}

const sources = [
  { name: 'CatForest 原神关系网', url: `${origin}/genshin`, role: '关系索引、证据与网页入口' },
  { name: '原神', url: 'https://ys.mihoyo.com/', role: '游戏原始内容' },
  { name: 'Genshin Impact Wiki', url: 'https://genshin-impact.fandom.com/wiki/', role: '语音原文与音频' },
  { name: '原神 BWIKI', url: 'https://wiki.biligame.com/ys/', role: '中文剧情、任务与角色资料' },
  { name: 'Project Amber', url: 'https://gi.yatta.moe/', role: '日、英、韩剧情原文' },
  { name: 'HoYoWiki', url: 'https://wiki.hoyolab.com/pc/genshin/home', role: '日、英、韩语音字幕' },
]

function help(command) {
  if (command) {
    const { usage, about, options } = commands[command]
    return `genshin-ties ${usage}\n${about}\n\n可用选项\n  ${[
      ...options.map((option) => `--${option}${optionTypes[option].type === 'string' ? ' <值>' : ''}`),
      '--lang <zh|en|ja|ko>', '--json', '--refresh', '--offline',
    ].join('\n  ')}\n\nREADME.md 中有参数说明和示例。\n`
  }
  return `原神关系网 CLI\n\n用法\n  genshin-ties <命令> [参数] [选项]\n\n命令\n${Object.values(commands)
    .map(({ usage, about }) => `  ${usage}\n    ${about}`).join('\n')}\n\n通用选项\n  --lang <zh|en|ja|ko>  数据语言，默认 zh\n  --json               输出 JSON\n  --refresh            刷新在线数据\n  --offline            使用已有缓存\n  --help, -h           查看帮助\n  --version, -v        查看版本\n\n用 genshin-ties <命令> --help 查看子命令选项。\n`
}

function choice(value, options, label) {
  if (!options.includes(value)) throw new Error(`${label} 可选 ${options.join('、')}`)
  return value
}

function integer(value, min, max, label) {
  const parsed = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} 需要是 ${min} 到 ${max} 之间的整数`)
  }
  return parsed
}

function searchKey(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s_'’·・-]+/g, '')
}

function matches(text, query) {
  return searchKey(text).includes(searchKey(query))
}

function names(person) {
  return [person.id, person.name, ...(person.aliases ?? [])]
}

function resolve(people, query) {
  const key = searchKey(query)
  if (!key) throw new Error('请输入角色名或 ID')
  const canonical = people.find((person) => searchKey(person.id) === key || searchKey(person.name) === key)
  if (canonical) return canonical
  const exact = people.filter((person) => names(person).some((name) => searchKey(name) === key))
  const candidates = exact.length ? exact : people.filter((person) => names(person).some((name) => matches(name, key)))
  if (candidates.length === 1) return candidates[0]
  if (!candidates.length) throw new Error(`找不到角色「${query}」。用 characters 搜索角色名。`)
  throw new Error(`「${query}」匹配多个角色，请指定 ID：${candidates.map((person) => `${person.name} (${person.id})`).join('、')}`)
}

function shareURL(lang, a, b, mode = 'voice') {
  const home = `${lang === 'zh' ? '' : `/${lang}`}/genshin`
  const url = new URL(a?.url ?? home, origin)
  if (b) url.searchParams.set('b', b.id)
  if (a && mode !== 'voice') url.searchParams.set('view', mode === 'defined' ? 'tier' : 'circle')
  return url.href
}

function range(items, limit) {
  return { total: items.length, items: items.slice(0, limit) }
}

function selectVoices(lines, a, b, direction = 'both') {
  return lines.filter((line) => (
    (direction !== 'in' && line.from === a && (!b || line.to === b)) ||
    (direction !== 'out' && line.to === a && (!b || line.from === b))
  ))
}

function indirectMentions(voices, a, b, withoutEvidence) {
  const mentioned = (id) => new Set(selectVoices(voices.lines, id, undefined, 'out').map((line) => line.to))
  const mentionsFromB = mentioned(b)
  const people = new Map(voices.people.map((person) => [person.id, person]))
  const common = [...mentioned(a)].filter((id) => id !== 'Traveler' && id !== a && id !== b && mentionsFromB.has(id))
  const commonMentions = common.map((id) => people.get(id))
  if (!withoutEvidence) return { commonMentions, mentionChain: [] }

  const neighbors = new Map(voices.people.map(({ id }) => [id, new Set()]))
  for (const { from, to } of voices.lines) {
    neighbors.get(from).add(to)
    neighbors.get(to).add(from)
  }
  const previous = new Map([[a, null]])
  const queue = [a]
  for (const id of queue) {
    if (id === b) break
    for (const neighbor of neighbors.get(id)) {
      if (previous.has(neighbor) || (neighbor === 'Traveler' && neighbor !== b)) continue
      previous.set(neighbor, id)
      queue.push(neighbor)
    }
  }
  const mentionChain = []
  if (previous.has(b)) {
    for (let id = b; id; id = previous.get(id)) mentionChain.push(people.get(id))
    mentionChain.reverse()
  }
  return { commonMentions, mentionChain }
}

function requireDistinct(a, b) {
  if (a.id === b.id) throw new Error('请选择不同的两位角色')
}

function relatedTo(voices, relations, person, { mode, direction, tier, lang }) {
  const peers = new Map()
  const people = new Map(voices.people.map((entry) => [entry.id, entry]))
  const itemFor = (id) => {
    if (!peers.has(id)) peers.set(id, { character: people.get(id), outgoing: 0, incoming: 0, relationship: null })
    return peers.get(id)
  }
  for (const line of selectVoices(voices.lines, person.id, undefined, direction)) {
    const outgoing = line.from === person.id
    const item = itemFor(outgoing ? line.to : line.from)
    item[outgoing ? 'outgoing' : 'incoming'] += 1
  }
  if (mode !== 'voice' || tier !== undefined) {
    for (const relation of relations) {
      const id = relation.a === person.id ? relation.b : relation.b === person.id ? relation.a : null
      if (id) itemFor(id).relationship = relation
    }
  }
  if (mode === 'connection') {
    const voiceCounts = new Map()
    for (const line of selectVoices(voices.lines, person.id)) {
      const peer = line.from === person.id ? line.to : line.from
      voiceCounts.set(peer, (voiceCounts.get(peer) ?? 0) + 1)
    }
    return rankCircle(relations, person.id, (id) => voiceCounts.get(id) ?? 0, lang)
      .filter(({ id, relation }) => people.has(id) && (tier === undefined || relation.tier === tier))
      .map(({ id, level, score, levelLabel }) => ({ ...peers.get(id), level, score, levelLabel }))
  }
  return [...peers.values()].filter((item) => {
    if (!item.character || (tier !== undefined && item.relationship?.tier !== tier)) return false
    if (mode === 'defined') return item.relationship?.tier === 6
    if (mode === 'voice') return item.incoming + item.outgoing > 0
    return true
  }).sort((a, b) => mode === 'voice'
    ? b.outgoing + b.incoming - a.outgoing - a.incoming
    : (b.relationship?.tier ?? 0) - (a.relationship?.tier ?? 0) || b.outgoing + b.incoming - a.outgoing - a.incoming)
}

function quantities(voices, relations, quests, rank, limit) {
  const outgoing = new Map()
  const incoming = new Map()
  const partners = new Map()
  const remember = (map, id, other) => {
    if (!map.has(id)) map.set(id, new Set())
    map.get(id).add(other)
  }
  for (const line of voices.lines) {
    remember(outgoing, line.from, line.to)
    remember(incoming, line.to, line.from)
  }
  for (const { a, b, tier } of relations) {
    if (tier < 2) continue
    remember(partners, a, b)
    remember(partners, b, a)
  }
  const score = (person) => ({
    'in': incoming.get(person.id)?.size ?? 0,
    out: outgoing.get(person.id)?.size ?? 0,
    connections: partners.get(person.id)?.size ?? 0,
  })[rank]
  const ranking = voices.people.filter((person) => person.playable).map((character) => ({ character, count: score(character) }))
    .filter(({ count }) => count > 0).sort((a, b) => b.count - a.count)
  return {
    characters: voices.people.length,
    playable: voices.people.filter((person) => person.playable).length,
    voices: voices.lines.length,
    publishedVoices: voices.stats?.lines ?? null,
    quests: quests.length,
    relationships: relations.length,
    defined: relations.filter((entry) => entry.tier === 6).length,
    rank,
    ...range(ranking, limit),
  }
}

async function run(command, args, options) {
  const [first, second] = args
  const lang = choice(options.lang, languages, '--lang')
  const voiceLang = choice(options['voice-lang'] ?? lang, languages, '--voice-lang')
  const traveler = choice(options.traveler ?? 'lumine', ['lumine', 'aether'], '--traveler')
  const direction = choice(options.direction ?? 'both', ['out', 'in', 'both'], '--direction')
  const limit = options.all ? Infinity : integer(options.limit ?? ({ characters: '999', stats: '10', play: '20', mail: '999' }[command] ?? '20'), 1, 1000000, '--limit')
  if (options.offline && options.refresh) throw new Error('--offline 与 --refresh 只能用一个')
  if (options.all && options.limit) throw new Error('--all 与 --limit 只能用一个')
  const upstream = createUpstream(options)
  if (command === 'sources') return sources

  if (command === 'link' && !first) {
    if (options.mode) throw new Error('--mode 需要指定角色')
    return { url: shareURL(lang) }
  }
  if (command === 'quests') {
    const { quests } = await loadRelations(upstream, lang)
    const records = quests.filter((quest) => (!first || [quest.id, quest.title, quest.group].some((text) => matches(text, first))) &&
      (!options.category || [quest.category, categoryNames[quest.category], quest.group].some((text) => matches(text, options.category))))
    return range(records, limit)
  }
  if (command === 'quest') {
    const [evidence, roster] = await Promise.all([
      loadQuestEvidence(upstream, lang, first, traveler),
      options.json ? null : loadVoices(upstream, { lang }),
    ])
    return { quest: evidence.quest, mentions: range(evidence.mentions, limit), dialogue: range(evidence.dialogue, limit), people: roster?.people }
  }

  const voices = await loadVoices(upstream, { lang, voiceLang, traveler })
  if (command === 'characters') {
    return range(voices.people.filter((person) => (!first || names(person).some((name) => matches(name, first))) &&
      (!options.region || [person.region, person.regionZh].some((term) => matches(term, options.region))) &&
      (!options.element || [person.element, person.elementZh].some((term) => matches(term, options.element))) &&
      (!options.playable || person.playable)), limit)
  }
  if (command === 'stats') {
    const rank = choice(options.rank ?? 'in', ['in', 'out', 'connections'], '--rank')
    const { relations, quests } = await loadRelations(upstream, lang)
    return quantities(voices, relations, quests, rank, limit)
  }
  if (command === 'play' && !options.dialog) {
    if (second) throw new Error('播放两人对话时请加 --dialog')
    const line = voices.lines.find((entry) => String(entry.id) === first || entry.key === first)
    if (!line) throw new Error(`找不到语音「${first}」。用 voices 查询编号。`)
    await play([line], options)
    return { items: [line], total: 1, people: voices.people }
  }

  const a = resolve(voices.people, first)
  if (command === 'mail') return loadMail(upstream, lang, a, second, options.year, limit)
  if (command === 'story') {
    const transcript = await loadTranscript(upstream, lang, a.id, traveler)
    let shown = 0
    let total = 0
    const sections = []
    for (const section of transcript.sections) {
      total += section.lines.length
      if (shown >= limit) continue
      const lines = section.lines.slice(0, limit - shown)
      sections.push({ ...section, lines })
      shown += lines.length
    }
    return { ...transcript, character: a, total, shown, sections }
  }
  const b = second ? resolve(voices.people, second) : undefined
  if (b) requireDistinct(a, b)

  if (command === 'link') {
    const mode = choice(options.mode ?? 'voice', ['voice', 'connection', 'defined'], '--mode')
    return { url: shareURL(lang, a, b, mode) }
  }
  if (command === 'voices') {
    return { ...range(selectVoices(voices.lines, a.id, b?.id, direction), limit), people: voices.people }
  }
  if (command === 'play') {
    if (!b) throw new Error('--dialog 需要指定两位角色')
    const outgoing = selectVoices(voices.lines, a.id, b.id, 'out').filter((line) => line.audioUrl)
    const incoming = selectVoices(voices.lines, a.id, b.id, 'in').filter((line) => line.audioUrl)
    const dialog = []
    for (let i = 0; i < Math.max(outgoing.length, incoming.length); i += 1) {
      if (outgoing[i]) dialog.push(outgoing[i])
      if (incoming[i]) dialog.push(incoming[i])
    }
    const result = range(dialog, limit)
    await play(result.items, options)
    return { ...result, people: voices.people }
  }
  if (command === 'pair') {
    const [{ relations }, evidence] = await Promise.all([
      loadRelations(upstream, lang), loadEvidence(upstream, lang, a.id, b.id, traveler),
    ])
    const relation = relations.find((item) => (item.a === a.id && item.b === b.id) || (item.a === b.id && item.b === a.id)) ?? null
    const hasEvidence = relation?.tier >= 2 || evidence.mentions.length || evidence.dialogue.length || evidence.profile.length ||
      selectVoices(voices.lines, a.id, b.id).length
    const { commonMentions, mentionChain } = indirectMentions(voices, a.id, b.id, !hasEvidence)
    const relevant = (items) => items.filter((entry) => direction === 'both' || !entry.from || entry.from === (direction === 'out' ? a.id : b.id))
    return {
      a, b, url: shareURL(lang, a, b), people: voices.people,
      relationship: relation ? { ...relation, sources: range(relation.sources, limit) } : null,
      voices: range(selectVoices(voices.lines, a.id, b.id, direction), limit),
      mentions: range(relevant(evidence.mentions), limit),
      dialogue: range(evidence.dialogue, limit),
      profile: range(evidence.profile, limit),
      commonMentions: range(commonMentions, limit),
      mentionChain,
    }
  }

  const mode = choice(options.mode ?? 'all', ['all', 'voice', 'connection', 'defined'], '--mode')
  const tier = options.tier === undefined ? undefined : integer(options.tier, 1, 6, '--tier')
  const relations = mode === 'voice' && tier === undefined ? [] : (await loadRelations(upstream, lang)).relations
  const peers = relatedTo(voices, relations, a, { mode, direction, tier, lang })
  if (command === 'relations') return { character: a, mode, ...range(peers, limit) }
  return {
    character: a,
    mentions: selectVoices(voices.lines, a.id, undefined, 'out').length,
    mentionedBy: selectVoices(voices.lines, a.id, undefined, 'in').length,
    related: peers.length,
    defined: peers.filter((item) => item.relationship?.tier === 6).length,
  }
}

async function play(lines, options) {
  const urls = lines.map((line) => line.audioUrl).filter(Boolean)
  if (!urls.length) throw new Error('所选条目没有该配音语言的可播放语音')
  if (options.offline) throw new Error('播放需要联网，请去掉 --offline')
  await playAudio(urls, { volume: integer(options.volume ?? '100', 0, 100, '--volume') })
}

function summary(result) {
  return result.items.length === result.total ? '' : `显示 ${result.items.length}/${result.total} 条，可用 --all 查看全部。`
}

function personText(person) {
  return [`${person.name} (${person.id})`, person.regionZh, person.elementZh, person.rarity ? `${person.rarity}★` : ''].filter(Boolean).join('  ')
}

function lineText(line, namesById) {
  const name = (id) => namesById.get(id) ?? id
  return [
    `[${line.id}] ${name(line.from)} → ${name(line.to)}  ${line.title}`, line.text,
    line.audioUrl && `语音 (${line.audioLanguage}) ${line.audioUrl}`, line.sourceUrl && `出处 ${line.sourceUrl}`,
  ].filter(Boolean).join('\n')
}

function render(command, data) {
  if (command === 'link') return data.url
  if (command === 'sources') return data.map(({ name, role, url }) => `${name} · ${role}\n${url}`).join('\n\n')
  if (command === 'characters') return [...data.items.map(personText), summary(data)].filter(Boolean).join('\n') || '没有匹配的角色。'
  if (command === 'character') {
    return [personText(data.character), `说起别人的语音 ${data.mentions} 条 · 被提及的语音 ${data.mentionedBy} 条`,
      `收录关系 ${data.related} 位 · 关系明确 ${data.defined} 位`, data.character.url].join('\n')
  }
  if (command === 'relations') {
    const rows = data.items.map(({ character, relationship, outgoing, incoming, levelLabel, score }) => {
      const details = [levelLabel && `${levelLabel} ${score}`, relationship?.tierLabel ?? TIERS[relationship?.tier], ...(relationship?.labels ?? []), ...(relationship?.organizations ?? [])]
      if (outgoing || incoming) details.push(`说起 ${outgoing} 条 / 被提及 ${incoming} 条`)
      return [personText(character), details.filter(Boolean).join(' · ')].filter(Boolean).join('  ')
    })
    return [`${data.character.name}的关系 · ${data.total} 位`, ...rows, summary(data)].filter(Boolean).join('\n')
  }
  if (command === 'voices' || command === 'play') {
    const namesById = new Map(data.people.map((person) => [person.id, person.name]))
    return [command === 'play' ? `已播放 ${data.items.length} 条语音` : `语音 · ${data.total} 条`,
      ...data.items.map((line) => lineText(line, namesById)), summary(data)].filter(Boolean).join('\n\n')
  }
  if (command === 'quests') {
    return [...data.items.map((quest) => `${quest.id}  ${quest.title}  ${quest.group || categoryNames[quest.category] || quest.category || ''}${quest.url ? `\n  ${quest.url}` : ''}`),
      summary(data)].filter(Boolean).join('\n') || '没有匹配的出处。'
  }
  if (command === 'quest') {
    const people = new Map(data.people?.map((person) => [person.id, person.name]))
    const name = (id) => people.get(id) ?? id
    const parts = [data.quest.title, data.quest.group, data.quest.url].filter(Boolean)
    if (data.mentions.total) parts.push(evidenceGroup('剧情提及', data.mentions, (item) => mentionText(item, name)))
    if (data.dialogue.total) parts.push(evidenceGroup('同场交谈', data.dialogue, (item) => [item.sceneTitle, speakerText(item, name), item.url].filter(Boolean).join('\n')))
    return parts.join('\n\n')
  }
  if (command === 'story') {
    const sections = data.sections.map((section) => [section.title || section.id,
      ...section.lines.map((line) => `${line.speaker ? `${line.speaker}  ` : ''}${line.text}`)].join('\n'))
    return [`${data.character.name}的角色故事`, data.character.url, data.fallback && '该语言缺少原文，以下为中文。', ...sections,
      data.shown < data.total && `显示 ${data.shown}/${data.total} 行，可用 --all 查看全文。`].filter(Boolean).join('\n\n')
  }
  if (command === 'mail') {
    return [`${data.character.name}的生日邮件 · ${data.total} 封`,
      ...data.items.map((mail) => [`${mail.date}  ${mail.title}`, ...mail.body, ...mail.illustrationText, mail.fallback && '该语言暂无翻译，显示中文。',
        mail.url, mail.sourceUrl].filter(Boolean).join('\n')), summary(data)].filter(Boolean).join('\n\n')
  }
  if (command === 'stats') {
    const label = { in: '被提及最多', out: '说起别人最多', connections: '剧情关系最多' }[data.rank]
    return [`角色 ${data.characters} 位 · 可玩角色 ${data.playable} 位 · 可查语音 ${data.voices} 条`,
      `任务与出处 ${data.quests} 项 · 剧情关系 ${data.relationships} 对 · 明确关系 ${data.defined} 对`,
      data.publishedVoices ? `原站首页语音统计 ${data.publishedVoices} 条` : '', '', label,
      ...data.items.map(({ character, count }, index) => `${index + 1}. ${character.name}  ${count} 位`)].join('\n')
  }
  return renderPair(data)
}

function renderPair(data) {
  const { a, b, relationship } = data
  const namesById = new Map(data.people.map((person) => [person.id, person.name]))
  const name = (id) => namesById.get(id) ?? id
  const label = (item) => [item.title || item.questId, item.sceneTitle, item.group, item.url].filter(Boolean).join(' · ')
  const parts = [`${a.name} × ${b.name}`, data.url]
  if (relationship) parts.push([relationship.tierLabel ?? TIERS[relationship.tier], ...relationship.labels, ...relationship.organizations].filter(Boolean).join(' · '))
  const group = (title, rows, describe) => {
    if (rows.total) parts.push(evidenceGroup(title, rows, describe))
  }
  group('语音', data.voices, (line) => lineText(line, namesById))
  group('剧情提及', data.mentions, (item) => mentionText(item, name))
  group('同场交谈', data.dialogue, (item) => [label(item), speakerText(item, name)].filter(Boolean).join('\n'))
  group('关系档案', data.profile, (item) => [item.speaker, item.text, item.title, item.url].filter(Boolean).join('\n'))
  if (relationship) group('关系出处', relationship.sources, label)
  if (parts.length === 2) parts.push('站点暂无这对角色的关系证据。')
  if (data.commonMentions.total) parts.push(`两人都提到过 ${data.commonMentions.items.map((person) => person.name).join('、')}`)
  if (data.mentionChain.length) parts.push(`语音提及链 ${data.mentionChain.map((person) => person.name).join(' ↔ ')}`)
  return parts.join('\n\n')
}

function evidenceGroup(title, rows, describe) {
  return [`${title} · ${rows.total} 项`, rows.items.map(describe).join('\n\n'), summary(rows)].filter(Boolean).join('\n')
}

function mentionText(item, name = (id) => id) {
  const route = [name(item.from), name(item.to)].filter(Boolean).join(' → ')
  return [route, item.text, [item.title, item.label, item.url].filter(Boolean).join(' · ')].filter(Boolean).join('\n')
}

function speakerText(item, name = (id) => id) {
  return item.speakers.map(({ id, count }) => `${name(id)} ${count} 句`).join(' · ')
}

async function loadMail(upstream, lang, character, positionalYear, optionYear, limit) {
  if (positionalYear && optionYear) throw new Error('年份参数与 --year 只能用一个')
  const year = positionalYear ?? optionYear
  if (year) integer(year, 2000, 9999, '年份')
  const [{ MAILS, MAIL_SOURCE }, layer] = await Promise.all([upstream.mails(), lang === 'zh' ? null : upstream.mailLayer(lang)])
  const items = (MAILS[character.id] ?? []).map(([date, title, body, references, art]) => {
    const localized = layer?.[character.id]?.[date]
    const url = new URL(shareURL(lang, character))
    url.searchParams.set('mail', `${character.id}@${date.split('/')[0]}`)
    return {
      date, title: localized?.[0] || title, body: localized?.[1] ?? body,
      references: localized?.[2] ?? references,
      illustrationText: art?.[4] ?? [],
      fallback: lang !== 'zh' && !localized, url: url.href,
      sourceUrl: localized?.[3] || MAIL_SOURCE[1],
    }
  }).filter((mail) => !year || mail.date.startsWith(`${year}/`)).reverse()
  return { character, ...range(items, limit) }
}

process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0)
  throw error
})

try {
  const { values, positionals: [command, ...args], tokens } = parseArgs({
    options: { ...commonOptions, ...optionTypes }, allowPositionals: true, tokens: true,
  })
  if (values.version) {
    console.log('1.0.0')
  } else if (!command) {
    process.stdout.write(help())
  } else {
    if (!Object.hasOwn(commands, command)) throw new Error(`未知命令「${command}」。用 --help 查看命令。`)
    if (values.help) {
      process.stdout.write(help(command))
    } else {
      const { arity, usage, options } = commands[command]
      for (const token of tokens) {
        if (token.kind === 'option' && !Object.hasOwn(commonOptions, token.name) && !options.includes(token.name)) {
          throw new Error(`${command} 不支持 --${token.name}`)
        }
      }
      if (args.length < arity[0] || args.length > arity[1]) throw new Error(`用法 genshin-ties ${usage}`)
      const data = await run(command, args, values)
      if (values.json) {
        const { people, ...result } = data
        console.log(JSON.stringify(people ? result : data, null, 2))
      } else {
        console.log(render(command, data))
      }
    }
  }
} catch (error) {
  console.error(`genshin-ties: ${error.message}`)
  process.exitCode = 1
}
