const tiers = {
  dolby: [7, '杜比全景声'], hires: [6, 'Hi-Res'], master: [5, '臻品母带'], spatial: [4, '臻品全景声'],
  flac: [3, '无损'], hq: [2, 'HQ'], standard: [1, '标准'], unplayable: [0, '无版权/不可播'], unknown: [-1, '规格未知'],
};

export function extractQQAudioQuality(raw = {}) {
  const data = raw?.data || raw?.raw?.data || raw?.raw || raw || {};
  const { file, action, pay } = data;
  const sizes = file?.size_new || data.size_new || [];
  const flags = {
    hasDolby: file?.size_dolby > 0,
    hasHires: file?.size_hires > 0,
    hasMaster: sizes[0] > 0,
    hasSpatial: sizes[1] > 0,
    hasFlac: file?.size_flac > 0 || file?.size_ape > 0,
    vipRequired: Number(pay?.pay_play) > 0 || Number(pay?.payplay) > 0 || Number(data.isVip) > 0,
  };
  const result = (playable, tier) => ({ playable, tier, rank: tiers[tier][0], label: tiers[tier][1], ...flags });
  if (!file && !action) return result(null, 'unknown');
  const hasAudio = Object.entries(file || {}).some(([name, value]) => name.startsWith('size_') && Number(value) > 0)
    || flags.hasMaster || flags.hasSpatial || Object.values(sizes).some((size) => size > 0);
  if ((data.status && ![0, 8].includes(Number(data.status))) || [0, 1].includes(action?.switch) || (file && !hasAudio)) {
    return result(false, 'unplayable');
  }
  if (flags.hasDolby) return result(true, 'dolby');
  if (flags.hasHires) return result(true, 'hires');
  if (flags.hasMaster) return result(true, 'master');
  if (flags.hasSpatial) return result(true, 'spatial');
  if (flags.hasFlac) return result(true, 'flac');
  if (file?.size_320mp3 > 0 || file?.size_192aac > 0 || file?.size_192ogg > 0) return result(true, 'hq');
  if (file?.size_128mp3 > 0 || file?.size_96aac > 0 || file?.size_48aac > 0) return result(true, 'standard');
  return result(true, 'unknown');
}

export function qqSongType(track = {}) {
  const raw = track.raw?.data || track.raw || {};
  const type = Number(track.songType ?? track.songtype ?? track.type ?? raw.songType ?? raw.songtype ?? raw.type ?? 13);
  return Number.isFinite(type) ? type : 13;
}

export function qualitySummary(tracks = []) {
  const summary = { total: tracks.length, ...Object.fromEntries(Object.keys(tiers).map((tier) => [tier, 0])) };
  for (const track of tracks) {
    const { tier } = track.audioQuality || extractQQAudioQuality(track.raw);
    summary[Object.hasOwn(tiers, tier) ? tier : 'unknown'] += 1;
  }
  return summary;
}
