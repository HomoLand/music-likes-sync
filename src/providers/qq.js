import { decodeAG1Response, encodeAG1Request, zzcSign } from '@jixun/qmweb-sign';

import { normalizeTrack } from '../normalize.js';
import { qqSongType } from '../qq-quality.js';
export { extractQQAudioQuality } from '../qq-quality.js';
import { normalizeHttpUrl, qqArtworkUrl, trackArtworkUrl } from '../track-media.js';
import { formatErrorMessage } from '../utils.js';

const QQ_MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const QQ_SIGNED_MUSICU_URL = 'https://u6.y.qq.com/cgi-bin/musics.fcg';
const QQ_SEARCH_URL = QQ_MUSICU_URL;
const QQ_SEARCH_INTERVAL_MS = Math.max(0, Number(process.env.QQ_SEARCH_INTERVAL_MS || 350));
const QQ_REQUEST_TIMEOUT_MS = Math.max(5000, Number(process.env.QQ_REQUEST_TIMEOUT_MS || 30000));
let qqSearchQueue = Promise.resolve();
let lastQQSearchAt = 0;

// Provider errors and malformed response bodies can echo cookies. Do not propagate either.
async function qqRequest(url, options, request = fetch) {
  try {
    return await request(url, { redirect: 'error', signal: AbortSignal.timeout(QQ_REQUEST_TIMEOUT_MS), ...options });
  } catch {
    throw new Error('QQ Music fetch failed');
  }
}

function decodeQQJson(text) {
  try { return JSON.parse(text); } catch { throw new Error('QQ 音乐响应无法解析。'); }
}

export async function fetchQQLiked(cookie, options = {}) {
  if (!cookie) {
    return skipped('qq', '未提供 QQ 音乐 cookie');
  }

  const parsed = requireQQCookie(cookie);
  const uin = options.uin || parsed.uin;
  if (!uin) {
    return skipped('qq', 'QQ cookie 中没有 uin/wxuin');
  }

  const playlist = options.playlistId
    ? await resolveQQPlaylistInfo(cookie, options.playlistId)
    : await findLikedPlaylist(cookie, uin);
  if (!playlist) {
    return skipped('qq', '没有找到 QQ 音乐“我喜欢”歌单 ID');
  }

  const tracks = await fetchQQPlaylistTracks(cookie, playlist);

  return {
    platform: 'qq',
    source: `qq:${playlist.tid || playlist.dirid || playlist.id}`,
    fetchedAt: new Date().toISOString(),
    playlistId: String(playlist.dirid || playlist.id || options.playlistId || playlist.tid),
    skipped: false,
    tracks,
  };
}

export async function listQQPlaylists(cookie, options = {}) {
  const parsed = requireQQCookie(cookie);
  const created = await getQQUserSonglists(cookie, options.uin || parsed.uin, options.fetchImpl);
  return (created?.list || []).map((item, index) => normalizeQQPlaylist(item, index));
}

export async function fetchQQPlaylistSnapshot(cookie, playlistId, options = {}) {
  if (!playlistId) throw new Error('缺少 QQ 音乐目标歌单 ID');
  requireQQCookie(cookie);
  const playlist = await resolveQQPlaylistInfo(cookie, playlistId, options);
  const tracks = await fetchQQPlaylistTracks(cookie, playlist);
  return {
    platform: 'qq',
    source: `qq-playlist:${playlist.tid || playlist.dirid || playlist.id}`,
    fetchedAt: new Date().toISOString(),
    playlistId: String(playlist.dirid || playlist.id || playlistId),
    skipped: false,
    tracks,
  };
}

export async function searchQQTracks(cookie, query, options = {}) {
  const keywords = String(query || '').trim();
  if (!keywords) return [];

  const limit = Math.min(30, Math.max(1, Number(options.limit || 12)));
  const retries = Math.max(0, Number(options.retries ?? 2));
  return enqueueQQSearch(() => searchQQTracksWithRetry({
    cookie,
    keywords,
    limit,
    retries,
    onRetry: options.onRetry,
  }));
}

export async function resolveQQTrackMedia(cookie, track = {}, options = {}) {
  const { uin } = requireQQCookie(cookie);
  const mid = String(track.mid || track.songmid || track.songMid || '').trim();
  const id = String(track.id || track.songid || track.songId || '').trim();
  if (!mid && !id) throw new Error('缺少 QQ 音乐歌曲标识，无法解析试听。');

  const songType = qqSongType(track);
  const guid = String(options.guid || '2796982635');
  const initialMediaMid = qqTrackMediaMid(track) || mid;
  const payload = buildQQMediaPayload({
    cookie,
    guid,
    id,
    mediaMid: initialMediaMid,
    mid,
    songType,
    uin,
    includeDetail: true,
  });
  const request = options.fetchImpl || fetch;
  let result = await requestQQMediaPayload(request, cookie, payload);
  const detail = result?.req_1?.data?.track_info || result?.req_1?.data?.songinfo || {};
  const resolvedMediaMid = qqTrackMediaMid(track, detail) || initialMediaMid;
  if (resolvedMediaMid && resolvedMediaMid !== initialMediaMid) {
    result = await requestQQMediaPayload(request, cookie, buildQQMediaPayload({
      cookie,
      guid,
      id,
      mediaMid: resolvedMediaMid,
      mid,
      songType,
      uin,
      includeDetail: false,
    }));
  }

  const vkeyData = result?.req_0?.data || {};
  const info = vkeyData.midurlinfo?.find((item) => String(item?.purl || '').trim()) || {};
  const sip = String(vkeyData.sip?.[0] || '').trim();
  const purl = String(info.purl || '').trim();
  const previewUrl = normalizeHttpUrl(purl ? new URL(purl, sip || 'https://isure.stream.qqmusic.qq.com/').toString() : '');
  const albumMid = detail?.album?.mid || detail?.album?.pmid || '';
  const artworkUrl = qqArtworkUrl(albumMid, options.artworkSize)
    || trackArtworkUrl({ ...track, platform: 'qq' }, { size: options.artworkSize });

  return {
    platform: 'qq',
    artworkUrl,
    previewUrl,
    playable: Boolean(previewUrl),
    reason: previewUrl ? '' : 'QQ 音乐未返回可播放地址，可能受版权、会员或地区限制。',
    expiresAt: previewUrl ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : '',
  };
}

function buildQQMediaPayload({ cookie, guid, id, includeDetail, mediaMid, mid, songType, uin }) {
  const filename = mediaMid ? `M500${mediaMid}.mp3` : '';
  return {
    comm: buildQQMusicuComm(cookie),
    req_0: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param: {
        guid,
        songmid: mid ? [mid] : [],
        songtype: [0],
        uin: String(uin),
        loginflag: 1,
        platform: '20',
        filename: filename ? [filename] : [],
      },
    },
    ...(includeDetail ? { req_1: {
      module: 'music.pf_song_detail_svr',
      method: 'get_song_detail_yqq',
      param: {
        song_mid: mid,
        song_type: songType,
        song_id: Number(id || 0),
      },
    } } : {}),
  };
}

async function requestQQMediaPayload(request, cookie, payload) {
  const response = await qqRequest(QQ_MUSICU_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json;charset=utf-8',
      referer: 'https://y.qq.com/',
      cookie: rawCookieHeader(cookie),
    },
    body: JSON.stringify(payload),
  }, request);
  const text = await response.text();
  if (!response.ok) throw new Error(`QQ 音乐试听地址读取失败：HTTP ${response.status}`);
  return decodeQQJson(text);
}

function qqTrackMediaMid(track = {}, detail = {}) {
  return String(
    detail?.file?.media_mid
    || detail?.file?.mediaMid
    || track.mediaMid
    || track.media_mid
    || track.raw?.file?.media_mid
    || track.raw?.file?.mediaMid
    || track.raw?.raw?.file?.media_mid
    || track.raw?.data?.file?.media_mid
    || '',
  ).trim();
}

export async function createQQPlaylist(cookie, options = {}) {
  const name = String(options.name || '').trim();
  if (!name) throw new Error('缺少 QQ 音乐歌单名');
  requireQQCookie(cookie);
  const result = await createQQSonglist(cookie, name);
  const dirid = result?.dirid || result?.id;
  if (!dirid) throw new Error('QQ 音乐歌单创建失败：没有返回 dirid');
  const playlist = await resolveQQPlaylistInfo(cookie, dirid, { name }).catch(() => null);
  return {
    id: String(dirid),
    dirid: String(dirid),
    tid: playlist?.tid ? String(playlist.tid) : '',
    name,
    privacy: 'default',
  };
}

export async function addQQTracksToPlaylist(cookie, playlistId, tracks, options = {}) {
  const ids = normalizeQQWriteTracks(tracks);
  if (!playlistId) throw new Error('缺少 QQ 音乐目标歌单 dirid；写入“我喜欢”可填 201');
  requireQQCookie(cookie);
  if (!ids.length) {
    return {
      requested: 0,
      submitted: 0,
      accepted: 0,
      added: 0,
      alreadyPresent: 0,
      verified: false,
      missingIds: [],
      alreadyPresentIds: [],
      batches: [],
    };
  }

  const playlist = await resolveQQPlaylistInfo(cookie, playlistId);
  const batchSize = Math.min(100, Math.max(1, Number(options.batchSize || 80)));
  const verify = options.verify !== false;
  const verifyRetries = Math.max(0, Number(options.verifyRetries ?? 4));
  const verifyDelayMs = Math.max(0, Number(options.verifyDelayMs ?? 1200));
  let beforeIds = emptyQQTrackSet();
  if (verify) {
    beforeIds = await fetchQQPlaylistTrackSet(cookie, playlist);
  }

  const alreadyPresentTracks = verify ? ids.filter((track) => hasQQTrack(beforeIds, track)) : [];
  const idsToAdd = verify ? ids.filter((track) => !hasQQTrack(beforeIds, track)) : ids;
  const idTracks = idsToAdd.filter((track) => track.id && Number.isFinite(Number(track.id)));
  const midOnlyTracks = idsToAdd.filter((track) => !track.id && track.mid);
  const batches = [];
  for (const chunk of chunkArray(idTracks, batchSize)) {
    try {
      const data = await addQQSongsViaMusicu(cookie, playlist, chunk);
      batches.push({
        requested: chunk.length,
        code: 0,
        provider: 'musicu',
        retCode: data?.retCode ?? 0,
      });
    } catch (error) {
      const fallbackTracks = chunk.filter((track) => track.mid);
      if (fallbackTracks.length === chunk.length) {
        try {
          await addQQSongsByMid(cookie, playlist.dirid, fallbackTracks);
          batches.push({
            requested: chunk.length,
            code: 100,
            provider: 'legacy',
            fallbackReason: formatErrorMessage(error),
          });
        } catch (fallbackError) {
          batches.push({
            requested: chunk.length,
            code: 200,
            provider: 'musicu',
            error: `${formatErrorMessage(error)}; fallback: ${formatErrorMessage(fallbackError)}`,
          });
        }
      } else {
        batches.push({
          requested: chunk.length,
          code: 200,
          provider: 'musicu',
          error: formatErrorMessage(error),
        });
      }
    }
  }

  for (const chunk of chunkArray(midOnlyTracks, batchSize)) {
    try {
      await addQQSongsByMid(cookie, playlist.dirid, chunk);
      batches.push({
        requested: chunk.length,
        code: 100,
        provider: 'legacy',
      });
    } catch (error) {
      // QQ can return "invalid request" even when the add operation is applied.
      // Keep going and let the post-write playlist verification decide success.
      batches.push({
        requested: chunk.length,
        code: 200,
        error: formatErrorMessage(error),
      });
    }
  }

  let missingIds = [];
  let playlistTrackCount = null;
  if (verify) {
    let actualIds = await fetchQQPlaylistTrackSet(cookie, playlist, {
      expected: ids,
      retries: verifyRetries,
      delayMs: verifyDelayMs,
    });
    missingIds = ids.filter((track) => !hasQQTrack(actualIds, track)).map(qqWriteTrackPublicId);
    playlistTrackCount = actualIds.count;

    const fallbackTracks = idsToAdd.filter((track) => (
      track.mid && missingIds.includes(qqWriteTrackPublicId(track))
    ));
    for (const chunk of chunkArray(fallbackTracks, batchSize)) {
      try {
        await addQQSongsByMid(cookie, playlist.dirid, chunk);
        batches.push({
          requested: chunk.length,
          code: 100,
          provider: 'legacy-post-verify',
        });
      } catch (error) {
        batches.push({
          requested: chunk.length,
          code: 200,
          provider: 'legacy-post-verify',
          error: formatErrorMessage(error),
        });
      }
    }

    if (fallbackTracks.length) {
      actualIds = await fetchQQPlaylistTrackSet(cookie, playlist, {
        expected: ids,
        retries: verifyRetries,
        delayMs: verifyDelayMs,
      });
      missingIds = ids.filter((track) => !hasQQTrack(actualIds, track)).map(qqWriteTrackPublicId);
      playlistTrackCount = actualIds.count;
    }
  }

  const added = verify
    ? idsToAdd.filter((track) => !missingIds.includes(qqWriteTrackPublicId(track))).length
    : idsToAdd.length;

  return {
    requested: ids.length,
    submitted: idsToAdd.length,
    accepted: verify ? added : Math.min(idsToAdd.length, acceptedQQBatchCount(batches)),
    added,
    alreadyPresent: alreadyPresentTracks.length,
    verified: verify,
    playlistTrackCount,
    missingIds,
    alreadyPresentIds: alreadyPresentTracks.map(qqWriteTrackPublicId),
    batches,
  };
}

export async function removeQQTracksFromPlaylist(cookie, playlistId, tracks, options = {}) {
  const ids = normalizeQQWriteTracks(tracks);
  if (!playlistId) throw new Error('缺少 QQ 音乐目标歌单 dirid；写入“我喜欢”可填 201');
  if (!ids.length) {
    return emptyQQMutationResult();
  }
  requireQQCookie(cookie);

  const playlist = await resolveQQPlaylistInfo(cookie, playlistId);
  const batchSize = Math.min(100, Math.max(1, Number(options.batchSize || 80)));
  const verify = options.verify !== false;
  const verifyRetries = Math.max(0, Number(options.verifyRetries ?? 4));
  const verifyDelayMs = Math.max(0, Number(options.verifyDelayMs ?? 1200));
  let beforeIds = emptyQQTrackSet();
  if (verify) {
    beforeIds = await fetchQQPlaylistTrackSet(cookie, playlist);
  }

  const alreadyAbsentTracks = verify ? ids.filter((track) => !hasQQTrack(beforeIds, track)) : [];
  const idsToRemove = verify ? ids.filter((track) => hasQQTrack(beforeIds, track)) : ids;
  const idTracks = idsToRemove.filter((track) => track.id && Number.isFinite(Number(track.id)));
  const unsupportedTracks = idsToRemove.filter((track) => !track.id && track.mid);
  const batches = [];

  for (const chunk of chunkArray(idTracks, batchSize)) {
    try {
      await removeQQSongsViaMusicu(cookie, playlist, chunk);
      batches.push({
        requested: chunk.length,
        code: 100,
        provider: 'musicu',
      });
    } catch (error) {
      try {
        await removeQQSongsById(cookie, playlist.dirid, chunk.map((track) => track.id));
        batches.push({
          requested: chunk.length,
          code: 100,
          provider: 'legacy',
          fallbackReason: formatErrorMessage(error),
        });
      } catch (fallbackError) {
        batches.push({
          requested: chunk.length,
          code: 200,
          provider: 'musicu',
          error: `${formatErrorMessage(error)}; fallback: ${formatErrorMessage(fallbackError)}`,
        });
      }
    }
  }

  let stillPresentIds = [];
  let playlistTrackCount = null;
  if (verify) {
    const actualIds = await fetchQQPlaylistTrackSet(cookie, playlist, {
      retries: verifyRetries,
      delayMs: verifyDelayMs,
    });
    stillPresentIds = ids
      .filter((track) => hasQQTrack(actualIds, track))
      .map(qqWriteTrackPublicId);
    playlistTrackCount = actualIds.count;
  }

  const unsupportedIds = unsupportedTracks.map(qqWriteTrackPublicId);
  const removed = verify
    ? idTracks.filter((track) => !stillPresentIds.includes(qqWriteTrackPublicId(track))).length
    : idTracks.length;
  return {
    requested: ids.length,
    submitted: idTracks.length,
    accepted: verify ? removed : Math.min(idTracks.length, acceptedQQBatchCount(batches)),
    removed,
    alreadyAbsent: alreadyAbsentTracks.length,
    verified: verify,
    playlistTrackCount,
    stillPresentIds,
    alreadyAbsentIds: alreadyAbsentTracks.map(qqWriteTrackPublicId),
    unsupportedIds,
    batches,
  };
}

async function findLikedPlaylist(cookie, uin) {
  const created = await getQQUserSonglists(cookie, uin);
  const lists = (created?.list || []).map((item, index) => normalizeQQPlaylist(item, index));
  const liked = lists.find((item) => Number(item.dirid) === 201)
    || lists.find((item) => /我喜欢|喜欢/i.test(item.name || ''));
  return liked || null;
}

async function getQQUserSonglists(cookie, uin, fetchImpl) {
  const parsed = parseCookie(cookie);
  const hostuin = String(uin || parsed.uin || '').replace(/\D/g, '');
  try {
    return await getQQUserSonglistsViaMusicu(cookie, hostuin, fetchImpl);
  } catch (modernError) {
    try {
      return await getQQUserSonglistsLegacy(cookie, hostuin, fetchImpl);
    } catch (legacyError) {
      throw new Error(
        `QQ 音乐获取用户歌单失败：${formatErrorMessage(modernError)}；兼容接口：${formatErrorMessage(legacyError)}`,
      );
    }
  }
}

async function getQQUserSonglistsViaMusicu(cookie, hostuin, fetchImpl) {
  const result = await postQQMusicu(cookie, {
    req_0: {
      module: 'music.musicasset.PlaylistBaseRead',
      method: 'GetPlaylistByUin',
      param: {
        uin: hostuin,
        bWithoutStatus: false,
      },
    },
  }, fetchImpl);
  const response = result?.req_0 || {};
  const code = Number(response.code ?? result?.code ?? 0);
  const list = response.data?.v_playlist;
  if (code !== 0 || !Array.isArray(list)) {
    throw new Error(`GetPlaylistByUin code ${code || 'empty response'}`);
  }
  return {
    list,
    creator: {
      hostuin,
    },
  };
}

async function getQQUserSonglistsLegacy(cookie, hostuin, fetchImpl) {
  const result = await qqFetchJson({
    fetchImpl,
    url: 'https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss',
    data: {
      hostUin: 0,
      hostuin,
      sin: 0,
      size: 200,
      g_tk: qqGtk(parseCookie(cookie)),
      loginUin: hostuin || 0,
      format: 'json',
      inCharset: 'utf8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.json',
      needNewCode: 0,
    },
    headers: {
      referer: 'https://y.qq.com/portal/profile.html',
    },
    cookie,
  });
  if (Number(result.code) === 4000) {
    throw new Error('check privacy error');
  }
  if (!result.data?.disslist) {
    throw new Error(`QQ 音乐获取用户歌单失败：code ${Number(result.code)}`);
  }
  const list = [...result.data.disslist];
  const liked = list.find((item) => Number(item.dirid) === 201);
  if (!liked) {
    list.unshift({
      diss_name: '我喜欢',
      diss_cover: 'http://y.gtimg.cn/mediastyle/global/img/cover_like.png',
      song_cnt: 0,
      listen_num: 0,
      dirid: 201,
      tid: '',
      dir_show: 1,
    });
  }
  return {
    list,
    creator: {
      hostuin,
      encrypt_uin: result.data.encrypt_uin,
      hostname: result.data.hostname,
    },
  };
}

function normalizeQQPlaylist(item = {}, index = 0) {
  const name = String(item.diss_name || item.dirName || item.name || item.title || '').trim();
  const dirid = String(item.dirid ?? item.dirId ?? '').trim();
  const tid = String(item.tid || '').trim();
  const dissid = String(item.dissid || '').trim();
  const id = String(item.id || '').trim();
  return {
    index: index + 1,
    name,
    dirid,
    tid,
    dissid,
    id,
    songCount: Number(item.song_cnt ?? item.songNum ?? item.song_count ?? item.total_song_num ?? 0) || 0,
    listenCount: Number(item.listen_num ?? item.play_cnt ?? item.listenCount ?? 0) || 0,
    isLiked: Number(dirid) === 201 || /我喜欢|喜欢/i.test(name),
  };
}

async function getQQSonglist(cookie, id) {
  if (!id) throw new Error('缺少 QQ 音乐歌单 ID');
  const result = await qqFetchJson({
    url: 'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg',
    data: {
      type: 1,
      utf8: 1,
      disstid: id,
      loginUin: 0,
    },
    cookie,
    headers: {
      referer: 'https://y.qq.com/n/yqq/playlist',
    },
  });
  const detail = result.cdlist?.[0];
  if (!detail) {
    throw new Error(`QQ 音乐读取歌单失败：code ${Number(result.code)}`);
  }
  return detail;
}

export async function verifyQQWriteAuth(cookie, options = {}) {
  const parsed = parseCookie(cookie);
  const expired = () => Object.assign(new Error('QQ 音乐写入凭据已失效。'), { authExpired: true });
  if (!Number(parsed.uin) || !(parsed.qm_keyst || parsed.qqmusic_key)) throw expired();
  const url = new URL('https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getmyfav.fcg');
  url.search = new URLSearchParams({ dirid: 201, dirinfo: 1, g_tk: qqGtk(parsed, true), format: 'json' });
  const response = await qqRequest(url, {
    headers: { cookie: normalizeCookieHeader(cookie), referer: 'https://y.qq.com/n/yqq/playlist' },
    signal: AbortSignal.timeout(15000),
  }, options.fetchImpl);
  if ([401, 403].includes(response.status)) throw expired();
  if (!response.ok) throw new Error('QQ 音乐暂时不可达。');
  const result = decodeQQJson(await response.text());
  if (result?.code == null || Number(result.code) !== 0) throw expired();
  return true;
}

async function getQQSonglistMap(cookie, dirid) {
  const result = await qqFetchJson({
    url: 'https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getmyfav.fcg',
    data: {
      dirid,
      dirinfo: 1,
      g_tk: qqGtk(parseCookie(cookie)),
      format: 'json',
    },
    cookie,
    headers: {
      referer: 'https://y.qq.com/n/yqq/playlist',
    },
  });
  if (Number(result.code) === 1000) throw new Error('QQ 音乐未登录');
  return {
    id: result.map,
    mid: result.mapmid,
  };
}

async function createQQSonglist(cookie, name) {
  const parsed = parseCookie(cookie);
  const result = await qqFetchJson({
    url: `https://c.y.qq.com/splcloud/fcgi-bin/create_playlist.fcg?g_tk=${qqGtk(parseCookie(cookie))}`,
    method: 'POST',
    data: {
      loginUin: parsed.uin,
      hostUin: 0,
      format: 'json',
      inCharset: 'utf8',
      outCharset: 'utf8',
      notice: 0,
      platform: 'yqq',
      needNewCode: 0,
      g_tk: qqGtk(parseCookie(cookie)),
      uin: parsed.uin,
      name,
      show: 1,
      formsender: 1,
      utf8: 1,
      qzreferrer: 'https://y.qq.com/portal/profile.html#sub=other&tab=create&',
    },
    cookie,
    headers: {
      referer: 'https://y.qq.com/n/yqq/playlist',
    },
  });
  if (Number(result.code) === 21) throw new Error('QQ 音乐歌单创建失败：歌单重名');
  if (Number(result.code) === 1) throw new Error('QQ 音乐未登录');
  if (Number(result.code || 0) !== 0) {
    throw new Error(`QQ 音乐歌单创建失败：code ${Number(result.code)}`);
  }
  return {
    dirid: result.dirid,
    id: result.dirid,
  };
}

async function addQQSongsByMid(cookie, dirid, tracks) {
  const list = tracks.filter((track) => track.mid);
  if (!list.length) return;
  const result = await qqFetchJson({
    url: `https://c.y.qq.com/splcloud/fcgi-bin/fcg_music_add2songdir.fcg?g_tk=${qqGtk(parseCookie(cookie))}`,
    data: {
      midlist: list.map((track) => track.mid).join(','),
      typelist: list.map(qqSongType).join(','),
      dirid,
      addtype: '',
      formsender: 4,
      r2: 0,
      r3: 1,
      utf8: 1,
      g_tk: qqGtk(parseCookie(cookie)),
    },
    cookie,
  });
  if (Number(result.code || 0) === 1000) throw new Error('QQ 音乐未登录');
  if (Number(result.code || 0) !== 0) {
    throw new Error(`QQ 音乐添加歌曲失败：code ${Number(result.code)}`);
  }
}

async function removeQQSongsById(cookie, dirid, ids) {
  const parsed = parseCookie(cookie);
  const list = ids.filter(Boolean);
  if (!list.length) return;
  const result = await qqFetchJson({
    url: `https://c.y.qq.com/qzone/fcg-bin/fcg_music_delbatchsong.fcg?g_tk=${qqGtk(parseCookie(cookie))}`,
    data: {
      loginUin: parsed.uin,
      hostUin: 0,
      format: 'json',
      inCharset: 'utf8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.post',
      needNewCode: 0,
      uin: parsed.uin,
      dirid,
      ids: list.join(','),
      source: 103,
      types: new Array(list.length).fill(3).join(','),
      formsender: 4,
      flag: 2,
      utf8: 1,
      from: 3,
    },
    cookie,
  });
  if (Number(result.code || 0) === 1000) throw new Error('QQ 音乐未登录');
  if (Number(result.code || 0) !== 0) {
    throw new Error(`QQ 音乐删除歌曲失败：code ${Number(result.code)}`);
  }
}

async function qqFetchJson(options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const url = new URL(options.url);
  const data = options.data || {};
  const headers = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    ...options.headers,
  };
  if (options.cookie) headers.cookie = normalizeCookieHeader(options.cookie);

  const fetchOptions = {
    method,
    headers,
  };

  if (method === 'GET') {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  } else {
    headers['content-type'] = headers['content-type'] || 'application/x-www-form-urlencoded; charset=UTF-8';
    fetchOptions.body = new URLSearchParams(
      Object.entries(data)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)]),
    ).toString();
  }

  const response = await qqRequest(url, fetchOptions, options.fetchImpl);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`QQ 音乐请求失败：HTTP ${response.status}`);
  }
  return parseQQJsonText(text);
}

function parseQQJsonText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return {};
  const unwrapped = trimmed
    .replace(/^callback\(/, '')
    .replace(/^MusicJsonCallback\(/, '')
    .replace(/^jsonCallback\(/, '')
    .replace(/\);?$/, '');
  return decodeQQJson(unwrapped);
}

function normalizeQQTrack(item) {
  const data = item.data || item;
  const singers = data.singer || data.singers || [];
  const track = normalizeTrack({
    id: data.songid || data.id,
    mid: data.songmid || data.mid,
    title: data.songname || data.name || data.title,
    isrc: data.isrc || data.isrcCode,
    songType: qqSongType(data),
    artists: singers.map((singer) => singer.name || singer.title || singer),
    album: data.albumname || data.album?.name || data.albumName,
    artworkUrl: qqArtworkUrl(data.album?.mid || data.album?.pmid),
    duration: data.interval || data.duration,
    aliases: {
      titles: [data.transname, data.subtitle].filter(Boolean),
      artists: singers.flatMap((singer) => [singer?.transName, singer?.transname, singer?.subtitle].filter(Boolean)),
      albums: [data.album?.transName, data.album?.transname].filter(Boolean),
    },
    raw: item,
  }, 'qq');
  return track;
}

async function searchQQTracksWithRetry({ cookie, keywords, limit, retries, onRetry }) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await directSearchQQ(cookie, keywords, limit);
    } catch (error) {
      lastError = error;
      if (attempt >= retries) break;
      const delay = Math.min(5000, 800 * (attempt + 1));
      await notifyRetry(onRetry, { attempt: attempt + 1, retries, delay });
      await sleep(delay);
    }
  }
  throw lastError;
}

async function directSearchQQ(cookie, keywords, limit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QQ_REQUEST_TIMEOUT_MS);
  try {
    const payload = {
      comm: {
        g_tk: qqGtk(parseCookie(cookie)),
        uin: parseCookie(cookie).uin || '0',
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        notice: 0,
        platform: 'h5',
        needNewCode: 1,
        ct: 23,
        cv: 0,
      },
      req: {
        method: 'DoSearchForQQMusicDesktop',
        module: 'music.search.SearchCgiService',
        param: {
          grp: 1,
          searchid: String(Date.now()) + String(Math.floor(Math.random() * 100000)),
          search_type: 0,
          query: keywords,
          page_num: 1,
          num_per_page: limit,
        },
      },
    };
    const response = await qqRequest(QQ_SEARCH_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json;charset=utf-8',
        referer: 'https://y.qq.com/',
        cookie: normalizeCookieHeader(cookie),
      },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`QQ 音乐搜索失败：HTTP ${response.status}`);
    }
    const result = decodeQQJson(text);
    const code = Number(result?.req?.code ?? result?.code ?? 0);
    if (code === 2001) {
      return [];
    }
    if (code !== 0) {
      throw new Error(`QQ 音乐搜索失败：code ${code}`);
    }
    const list = result?.req?.data?.body?.song?.list || [];
    const uniqueTracks = new Map();
    for (const item of list) {
      for (const row of [item, ...(Array.isArray(item.grp) ? item.grp : [])]) {
        if (!row) continue;
        const track = normalizeQQTrack(row);
        const key = track.mid || track.id;
        if (key && !uniqueTracks.has(key)) uniqueTracks.set(key, track);
      }
    }
    return [...uniqueTracks.values()];
  } finally {
    clearTimeout(timer);
  }
}

async function resolveQQPlaylistInfo(cookie, playlistId, options = {}) {
  requireQQCookie(cookie);
  const id = String(playlistId || '').trim();
  if (!id) throw new Error('缺少 QQ 音乐目标歌单 dirid');

  const lists = await listQQPlaylists(cookie);
  const name = String(options.name || '').trim();
  const matched = lists.find((item) => String(item.dirid || '') === id)
    || lists.find((item) => String(item.tid || item.dissid || item.id || '') === id)
    || (name ? lists.find((item) => String(item.name || '') === name) : null);
  if (matched) {
    return {
      id,
      dirid: String(matched.dirid || id),
      tid: matched.tid ? String(matched.tid) : '',
      name: matched.name || matched.diss_name || matched.title || name || '',
    };
  }

  return {
    id,
    dirid: id,
    tid: Number(id) > 1000000 ? id : '',
    name: name || '',
  };
}

async function fetchQQPlaylistTrackSet(cookie, playlist, options = {}) {
  const expected = options.expected || [];
  const retries = Math.max(0, Number(options.retries || 0));
  const delayMs = Math.max(0, Number(options.delayMs || 0));
  let last = emptyQQTrackSet();
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    last = await fetchQQPlaylistTrackSetOnce(cookie, playlist);
    if (!expected.length || expected.every((track) => hasQQTrack(last, track))) return last;
    if (attempt < retries && delayMs) await sleep(delayMs);
  }
  return last;
}

async function fetchQQPlaylistTrackSetOnce(cookie, playlist) {
  requireQQCookie(cookie);
  const ids = emptyQQTrackSet();
  const tracks = await fetchQQPlaylistTracks(cookie, playlist);
  for (const track of tracks) addQQTrackToSet(ids, track);
  ids.count = tracks.length;
  return ids;
}

async function fetchQQPlaylistTracks(cookie, playlist) {
  requireQQCookie(cookie);
  try {
    return await fetchQQPlaylistTracksViaMusicu(cookie, playlist);
  } catch (modernError) {
    return fetchQQPlaylistTracksLegacy(cookie, playlist, modernError);
  }
}

async function fetchQQPlaylistTracksViaMusicu(cookie, playlist) {
  const detailId = Number(playlist.tid || playlist.id || playlist.dirid);
  if (!Number.isFinite(detailId) || detailId <= 0) throw new Error('缺少 QQ 音乐歌单 tid');

  const tracks = [];
  const pageSize = 500;
  let begin = 0;
  let total = Number.POSITIVE_INFINITY;

  while (begin < total) {
    const result = await postQQMusicu(cookie, {
      req_0: {
        module: 'music.srfDissInfo.aiDissInfo',
        method: 'uniform_get_Dissinfo',
        param: {
          disstid: detailId,
          userinfo: 1,
          tag: 1,
          orderlist: 1,
          song_begin: begin,
          song_num: pageSize,
          onlysonglist: 0,
          enc_host_uin: '',
        },
      },
    });
    const response = result?.req_0 || {};
    const data = response.data || {};
    const code = Number(response.code ?? result?.code ?? 0);
    const dataCode = Number(data.code ?? 0);
    if (code !== 0 || dataCode !== 0 || !Array.isArray(data.songlist)) {
      throw new Error(`uniform_get_Dissinfo code ${code} / ${dataCode}`);
    }

    const page = data.songlist;
    total = Number(data.total_song_num ?? tracks.length + page.length) || 0;
    tracks.push(...page.map((item) => normalizeQQTrack(item)));
    if (!page.length || tracks.length >= total || data.hasmore === 0) break;
    begin += page.length;
  }

  return tracks;
}

async function fetchQQPlaylistTracksLegacy(cookie, playlist, modernError) {
  const detailId = playlist.tid || playlist.id || playlist.dirid;
  try {
    const detail = await getQQSonglist(cookie, detailId);
    const rawTracks = detail.songlist || detail.songList || detail.list || [];
    return rawTracks.map((item) => normalizeQQTrack(item));
  } catch (error) {
    try {
      const result = await getQQSonglistMap(cookie, playlist.dirid || playlist.id);
      const ids = parseQQMapIds(result?.id || result?.map || result?.ids || result?.songid);
      const mids = parseQQMapIds(result?.mid || result?.mapmid || result?.mids || result?.songmid);
      const length = Math.max(ids.length, mids.length);
      return Array.from({ length }, (_, index) => ({
        platform: 'qq',
        id: ids[index] || '',
        mid: mids[index] || '',
      })).filter((track) => track.id || track.mid);
    } catch {
      throw new Error(`QQ 音乐读取目标歌单失败：${formatErrorMessage(modernError)}；兼容接口：${formatErrorMessage(error)}。如果是已有歌单，请填写 QQ 的 dirid；写入“我喜欢”可填 201。`);
    }
  }
}

async function addQQSongsViaMusicu(cookie, playlist, tracks) {
  const result = await postQQMusicuSigned(cookie, {
    req_1: {
      module: 'music.musicasset.PlaylistDetailWrite',
      method: 'AddSonglist',
      param: {
        dirId: Number(playlist.dirid || playlist.id),
        v_songInfo: tracks.map((track) => ({
          songId: Number(track.id),
          songType: qqSongType(track),
        })),
      },
    },
  });
  const response = result?.req_1 || result?.req_0 || {};
  const code = Number(response.code ?? result?.code ?? 0);
  const data = response.data || {};
  const retCode = Number(data.retCode ?? data.code ?? 0);
  if (code !== 0 || retCode !== 0) {
    throw new Error(`QQ 音乐添加歌曲失败：code ${code} / retCode ${retCode}`);
  }
  return data;
}

async function removeQQSongsViaMusicu(cookie, playlist, tracks) {
  const result = await postQQMusicuSigned(cookie, {
    req_1: {
      module: 'music.musicasset.PlaylistDetailWrite',
      method: 'DelSonglist',
      param: {
        dirId: Number(playlist.dirid || playlist.id),
        v_songInfo: tracks.map((track) => ({
          songId: Number(track.id),
          songType: qqSongType(track),
        })),
      },
    },
  });
  const response = result?.req_1 || result?.req_0 || {};
  const code = Number(response.code ?? result?.code ?? 0);
  const data = response.data || {};
  const retCode = Number(data.retCode ?? data.code ?? 0);
  if (code !== 0 || retCode !== 0) {
    throw new Error(`QQ 音乐删除歌曲失败：code ${code} / retCode ${retCode}`);
  }
  return data;
}

async function postQQMusicu(cookie, payload, fetchImpl) {
  const response = await qqRequest(QQ_MUSICU_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json;charset=utf-8',
      'user-agent': 'QQMusic 14090008(android 14)',
    },
    body: JSON.stringify({
      comm: buildQQMusicuComm(cookie),
      ...payload,
    }),
  }, fetchImpl);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`QQ 音乐请求失败：HTTP ${response.status}`);
  }
  return decodeQQJson(text);
}

async function postQQMusicuSigned(cookie, payload) {
  const requestPayload = JSON.stringify({
    comm: buildQQWebComm(cookie),
    ...payload,
  });
  const body = await encodeAG1Request(requestPayload);
  const url = new URL(QQ_SIGNED_MUSICU_URL);
  url.searchParams.set('_', String(Date.now()));
  url.searchParams.set('encoding', 'ag-1');
  url.searchParams.set('sign', zzcSign(requestPayload));
  const response = await qqRequest(url, {
    method: 'POST',
    headers: {
      'content-type': 'text/plain;charset=UTF-8',
      origin: 'https://y.qq.com',
      referer: 'https://y.qq.com/',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
      cookie: rawCookieHeader(cookie),
    },
    body,
  });
  const encrypted = await response.arrayBuffer();
  if (!response.ok) {
    throw new Error(`QQ 音乐签名写请求失败：HTTP ${response.status}`);
  }
  return decodeQQJson(decodeAG1Response(encrypted));
}

function buildQQMusicuComm(cookie) {
  const parsed = parseCookie(cookie);
  const guid = '2796982635';
  const authst = parsed.qm_keyst || parsed.qqmusic_key || parsed.p_skey || '';
  return {
    ct: 11,
    cv: 14090008,
    v: 14090008,
    chid: '10003505',
    qq: String(parsed.uin || ''),
    authst,
    tmeAppID: 'qqmusic',
    tmeLoginType: Number(parsed.login_type || 2),
    QIMEI: '',
    QIMEI36: '',
    OpenUDID: guid,
    udid: guid,
    OpenUDID2: guid,
    aid: 'f4f65db268f95d9a',
    os_ver: '14',
    phonetype: 'M2012K11AC',
    devicelevel: '34',
    newdevicelevel: '34',
    rom: 'google/sdk_gphone64_x86_64/emu64xa:14/UPB5.230623.003/12077816:user/release-keys',
  };
}

function buildQQWebComm(cookie) {
  const parsed = parseCookie(cookie);
  const uin = Number(parsed.uin || 0);
  return {
    cv: 4747474,
    ct: 24,
    format: 'json',
    inCharset: 'utf-8',
    outCharset: 'utf-8',
    notice: 0,
    platform: 'yqq.json',
    needNewCode: 1,
    uin,
    g_tk_new_20200303: qqGtk(parsed, true),
    g_tk: qqGtk(parsed, false),
  };
}

function qqGtk(parsed = {}, preferMusicKey = false) {
  const key = preferMusicKey
    ? parsed.qqmusic_key || parsed.qm_keyst || parsed.p_skey || parsed.skey || parsed.p_lskey || parsed.lskey || ''
    : parsed.skey || parsed.qqmusic_key || parsed.qm_keyst || '';
  let hash = 5381;
  for (let index = 0; index < key.length; index += 1) {
    hash += (hash << 5) + key.charCodeAt(index);
  }
  return hash & 0x7fffffff;
}

function parseQQMapIds(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeQQWriteTracks(values) {
  const seen = new Set();
  const result = [];
  for (const value of values || []) {
    const track = typeof value === 'object' && value
      ? {
        id: String(value.id || value.songid || value.songId || '').trim(),
        mid: String(value.mid || value.songmid || value.songMid || '').trim(),
        songType: qqSongType(value),
      }
      : {
        id: '',
        mid: String(value || '').trim(),
        songType: 13,
      };
    const key = track.mid || track.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(track);
  }
  return result;
}

function emptyQQTrackSet() {
  return {
    ids: new Set(),
    mids: new Set(),
    count: 0,
  };
}

function emptyQQMutationResult() {
  return {
    requested: 0,
    submitted: 0,
    accepted: 0,
    added: 0,
    removed: 0,
    alreadyPresent: 0,
    alreadyAbsent: 0,
    verified: false,
    missingIds: [],
    stillPresentIds: [],
    alreadyPresentIds: [],
    alreadyAbsentIds: [],
    unsupportedIds: [],
    batches: [],
  };
}

function addQQTrackToSet(set, track = {}) {
  const id = String(track.id || track.songid || track.songId || '').trim();
  const mid = String(track.mid || track.songmid || track.songMid || '').trim();
  if (id) set.ids.add(id);
  if (mid) set.mids.add(mid);
  set.count = Math.max(set.count || 0, set.ids.size, set.mids.size);
}

function hasQQTrack(set, track = {}) {
  const id = String(track.id || '').trim();
  const mid = String(track.mid || '').trim();
  return Boolean((mid && set.mids.has(mid)) || (id && set.ids.has(id)));
}

function qqWriteTrackPublicId(track = {}) {
  return String(track.mid || track.id || '').trim();
}

function acceptedQQBatchCount(batches = []) {
  return batches.reduce((total, batch) => (
    Number(batch?.code || 0) < 200 && !batch?.error
      ? total + Math.max(0, Number(batch?.requested || 0))
      : total
  ), 0);
}

function requireQQCookie(cookie) {
  if (!String(cookie || '').trim()) throw new Error('缺少 QQ 音乐 cookie，请先登录并抓取 QQ Cookie');
  const parsed = parseCookie(cookie);
  if (!parsed.uin) throw new Error('QQ Cookie 中没有 uin/wxuin，请重新抓取 QQ Cookie');
  return parsed;
}

export function parseCookie(cookie) {
  const result = {};
  for (const part of String(cookie || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key) result[key] = value;
  }
  if (Number(result.login_type) === 2 && result.wxuin) result.uin = result.wxuin;
  if (result.uin) result.uin = String(result.uin).replace(/\D/g, '');
  return result;
}

function normalizeCookieHeader(cookie) {
  return Object.entries(parseCookie(cookie))
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('; ');
}

function rawCookieHeader(cookie) {
  return String(cookie || '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('; ');
}

function enqueueQQSearch(task) {
  const run = qqSearchQueue.catch(() => null).then(async () => {
    await waitForQQSearchSlot();
    return task();
  });
  qqSearchQueue = run.catch(() => null);
  return run;
}

async function waitForQQSearchSlot() {
  const elapsed = Date.now() - lastQQSearchAt;
  if (elapsed < QQ_SEARCH_INTERVAL_MS) {
    await sleep(QQ_SEARCH_INTERVAL_MS - elapsed);
  }
  lastQQSearchAt = Date.now();
}

async function notifyRetry(callback, payload) {
  if (typeof callback === 'function') await callback(payload);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunkArray(values, size) {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function unique(values) {
  const seen = new Set();
  const result = [];
  for (const value of values || []) {
    const text = String(value || '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function skipped(platform, reason) {
  return {
    platform,
    source: null,
    fetchedAt: new Date().toISOString(),
    skipped: true,
    reason,
    tracks: [],
  };
}
