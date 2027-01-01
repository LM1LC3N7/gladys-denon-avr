// -----------------------------------------------------------------------------
// HEOS CLI protocol — pure functions only.
//
// HEOS is Denon/Marantz's separate network-audio control plane (also used by
// their standalone HEOS speakers): a plain-text, line-based TCP service on
// port 1255, entirely independent from the legacy "AVR Control" Telnet
// service on port 23 (src/denon/protocol.js). On a HEOS-equipped AVR, a
// network/streaming source that goes through HEOS (Qobuz, TIDAL, Spotify
// Connect, TuneIn...) is actually driven by HEOS under the hood — the legacy
// NS9x transport commands only ever reach the older, non-HEOS Net/USB
// subsystem, which is why they were confirmed (real hardware, this
// integration's own changelog) to have no effect on HEOS-managed playback.
//
// Commands are `heos://` URIs terminated by "\r\n" (see src/heos/client.js);
// responses are JSON, one object per line, shaped:
//   { "heos": { "command": "...", "result": "success"|"fail", "message": "k=v&k=v" }, "payload": [...] }
// `message` is itself a URL-query-string of extra key/value pairs — never a
// bare string — including on event pushes.
//
// No official Denon-published spec exists the way the AVR Control PDF does;
// this is cross-checked against `pyheos` (github.com/andrewsayre/pyheos),
// the library behind Home Assistant's own official HEOS integration, plus
// the field names in the (unofficial, widely mirrored) HEOS CLI Protocol
// Specification. Confidence is "should work, matches a library used in
// production by Home Assistant" — NOT verified against this project's own
// real hardware (the S970H this integration is developed against has never
// had its HEOS features exercised by this codebase before). If it
// misbehaves on a real receiver, `node scripts/debug-heos.js <host>` is the
// tool to compare actual JSON traffic against what's expected here.
// -----------------------------------------------------------------------------

export const HEOS_PORT = 1255;

// HEOS' own values for a player's transport state (get_play_state /
// player_state_changed), distinct from Gladys' own MUSIC_PLAYBACK_STATE
// enum (PLAYING=1/PAUSED=0) that avr.js publishes — mapped in
// heosPlayStateToPlaybackState() below.
export const HEOS_PLAY_STATE = {
  PLAY: 'play',
  PAUSE: 'pause',
  STOP: 'stop',
};

// HEOS pushes these unprompted once `register_for_change_events` is on (see
// buildRegisterForChangeEventsCommand below). PLAYER_NOW_PLAYING_CHANGED
// carries no payload of its own (just the pid in `message`) — it's a
// "go re-fetch" signal, not the data itself; see buildGetNowPlayingMediaCommand.
export const HEOS_EVENT = {
  PLAYER_STATE_CHANGED: 'event/player_state_changed',
  PLAYER_NOW_PLAYING_CHANGED: 'event/player_now_playing_changed',
  PLAYER_VOLUME_CHANGED: 'event/player_volume_changed',
};

/**
 * `heos://system/reboot` — reboot the HEOS device this CLI connection is
 * open to (spec 4.1.6 "HEOS Speaker Reboot"; no parameter, no pid: the
 * connected device only). See src/devices/reboot.js.
 */
export function buildRebootCommand() {
  return 'system/reboot';
}

/** `heos://player/get_players` — list every HEOS player known to this system. */
export function buildGetPlayersCommand() {
  return 'player/get_players';
}

/** `heos://player/get_play_state?pid=<pid>` — query one player's transport state. */
export function buildGetPlayStateCommand(pid) {
  return `player/get_play_state?pid=${pid}`;
}

/** `heos://player/set_play_state?pid=<pid>&state=play|pause|stop`. */
export function buildSetPlayStateCommand(pid, state) {
  return `player/set_play_state?pid=${pid}&state=${state}`;
}

/** Convenience wrapper: play. */
export function buildPlayCommand(pid) {
  return buildSetPlayStateCommand(pid, HEOS_PLAY_STATE.PLAY);
}

/** Convenience wrapper: pause. */
export function buildPauseCommand(pid) {
  return buildSetPlayStateCommand(pid, HEOS_PLAY_STATE.PAUSE);
}

/** `heos://player/get_play_mode?pid=<pid>` — the message carries `repeat` and `shuffle`. */
export function buildGetPlayModeCommand(pid) {
  return `player/get_play_mode?pid=${pid}`;
}

/** `heos://player/set_play_mode?pid&repeat=on_all|on_one|off&shuffle=on|off`: always both. */
export function buildSetPlayModeCommand(pid, { repeat, shuffle }) {
  return `player/set_play_mode?pid=${pid}&repeat=${repeat}&shuffle=${shuffle}`;
}

/** `{ repeat, shuffle }` of a get_play_mode message, each null unless a value of the CLI spec. */
export function parsePlayMode(message) {
  const known = (value, values) => (values.includes(value) ? value : null);
  return {
    repeat: known(message?.repeat, ['on_all', 'on_one', 'off']),
    shuffle: known(message?.shuffle, ['on', 'off']),
  };
}

/** `heos://player/play_next?pid=<pid>`. */
export function buildPlayNextCommand(pid) {
  return `player/play_next?pid=${pid}`;
}

/** `heos://player/play_previous?pid=<pid>`. */
export function buildPlayPreviousCommand(pid) {
  return `player/play_previous?pid=${pid}`;
}

/**
 * `heos://player/get_volume?pid=<pid>` — query one player's own volume,
 * already on a 0-100 scale (unlike the legacy Telnet MV commands, which use
 * a 0-98 raw scale requiring percentToDenonVolume() — HEOS needs no such
 * conversion). Used as the fallback volume path for a HEOS-only speaker
 * (Denon Home, HEOS 1/3/5...) that has no "AVR Control" Telnet service at
 * all — see the routing comment in onSetValue()/connectDevice() in
 * ../devices/avr.js for why the legacy Telnet MV/MU commands stay
 * authoritative whenever they're actually reachable.
 */
export function buildGetVolumeCommand(pid) {
  return `player/get_volume?pid=${pid}`;
}

/** `heos://player/set_volume?pid=<pid>&level=<0-100>`, the level rounded and kept within 0-100. */
export function buildSetVolumeCommand(pid, level) {
  const value = Number(level);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid HEOS volume "${level}"`);
  }
  return `player/set_volume?pid=${pid}&level=${Math.round(Math.max(0, Math.min(100, value)))}`;
}

/** `heos://player/volume_up?pid=<pid>&step=<step>` (HEOS default step is 5). */
export function buildVolumeUpCommand(pid, step = 5) {
  return `player/volume_up?pid=${pid}&step=${step}`;
}

/** `heos://player/volume_down?pid=<pid>&step=<step>` (HEOS default step is 5). */
export function buildVolumeDownCommand(pid, step = 5) {
  return `player/volume_down?pid=${pid}&step=${step}`;
}

/** `heos://player/get_mute?pid=<pid>` — message reply carries `state=on|off`. */
export function buildGetMuteCommand(pid) {
  return `player/get_mute?pid=${pid}`;
}

/** `heos://player/set_mute?pid=<pid>&state=on|off`. */
export function buildSetMuteCommand(pid, muted) {
  return `player/set_mute?pid=${pid}&state=${muted ? 'on' : 'off'}`;
}

/**
 * `heos://player/get_now_playing_media?pid=<pid>` — the current track's
 * metadata (title/artist/album/art...) for one player. No equivalent
 * "set" — this is display-only, fed into FEATURE.NOW_PLAYING (see avr.js).
 */
export function buildGetNowPlayingMediaCommand(pid) {
  return `player/get_now_playing_media?pid=${pid}`;
}

/**
 * `heos://browse/play_stream?pid=<pid>&url=<url>` — play an arbitrary HTTP(S)
 * audio URL directly on one player, bypassing any music source/browse tree.
 * This is what backs Gladys' generic "Speak on a speaker" scene action
 * (`ACTIONS.MUSIC.PLAY_NOTIFICATION`): the core hands the integration a
 * ready-made TTS file URL (`self.gateway.getTTSApiUrl()`) and expects it
 * played immediately — see FEATURE.PLAY_NOTIFICATION in ../devices/avr.js.
 *
 * `url` is sent RAW, never percent-encoded — confirmed on real hardware
 * (an encoded URL was silently accepted by the receiver, registered a
 * generic "Url Stream" placeholder in its queue, and then never actually
 * played: `get_play_state` stayed `stop` forever) and against `pyheos`'s own
 * `HeosCommand` query encoder (`message.py`): every other parameter gets a
 * minimal `&`/`=`/`%` escape, but `url` is explicitly exempted and MUST be
 * the last parameter in the command instead — that positional rule, not
 * percent-encoding, is what lets an `&`/`?` inside the URL coexist with the
 * `pid=` parameter before it, since nothing follows `url=` for a receiver
 * parsing left-to-right to misinterpret. `pid` therefore must stay first.
 */
export function buildPlayStreamCommand(pid, url) {
  return `browse/play_stream?pid=${pid}&url=${url}`;
}

/**
 * `heos://player/clear_queue?pid=<pid>` — empty one player's play queue.
 *
 * Confirmed on real hardware: despite "4.4.10 Play URL" being documented as
 * its own command distinct from the explicit "add to queue" ones,
 * `browse/play_stream` in practice appends to the existing queue rather than
 * replacing it — triggering "Speak on a speaker" more than once in quick
 * succession queued every announcement instead of replacing the previous
 * one, so a receiver that hadn't finished playing announcement #1 yet would
 * play it, then #2, then #3..., each stacking behind the last. Called right
 * before buildPlayStreamCommand() in onSetValue() so every announcement
 * starts from an empty queue — the accepted tradeoff is that any other
 * HEOS-queued content (a playlist genuinely mid-playback) is cleared too,
 * same as any other announcement system interrupting regular playback.
 */
export function buildClearQueueCommand(pid) {
  return `player/clear_queue?pid=${pid}`;
}

/**
 * `heos://browse/play_preset?pid=<pid>&preset=<n>` — play the n-th entry
 * (1-based) of the HEOS account's Favorites, the "HEOS Favorites" list of
 * the HEOS app (HEOS CLI spec 1.17, "Play Preset Station"). Fails with an
 * eid when the account has fewer favorites or no HEOS account is signed in.
 */
export function buildPlayPresetCommand(pid, preset) {
  const position = Number(preset);
  if (!Number.isInteger(position) || position < 1) {
    throw new Error(`HEOS favorite ${preset} does not exist (1 or more)`);
  }
  return `browse/play_preset?pid=${pid}&preset=${position}`;
}

// HEOS' own sources, fixed ids of the CLI spec (unlike the music services,
// whose ids are only known from get_music_sources: Qobuz has none in the
// spec nor in pyheos, it is looked up by name — see ./qobuz.js).
export const HEOS_SOURCE = Object.freeze({
  PLAYLISTS: 1025,
  FAVORITES: 1028,
});

// `aid` of browse/add_to_queue (CLI spec "Add Container to Queue").
export const ADD_TO_QUEUE = Object.freeze({
  PLAY_NOW: 1,
  PLAY_NEXT: 2,
  ADD_TO_END: 3,
  REPLACE_AND_PLAY: 4,
});

/**
 * Escape one parameter value: HEOS reads `&`, `=` and `%` as separators and
 * escapes, so a search text or a container id carrying one must be quoted —
 * the same three characters pyheos' QUOTE_MAP escapes, and nothing else
 * (spaces and accents go through as is). Not for `url` of play_stream,
 * which HEOS takes raw (see buildPlayStreamCommand).
 */
export function escapeHeosValue(value) {
  return String(value).replace(/[%&=]/g, (c) => ({ '%': '%25', '&': '%26', '=': '%3D' })[c]);
}

/** `heos://browse/get_music_sources` — every source of the system, with its `sid`. */
export function buildGetMusicSourcesCommand() {
  return 'browse/get_music_sources';
}

/**
 * `heos://browse/browse?sid=<sid>[&cid=<cid>][&range=<start>,<end>]` — the
 * top level of a source, or one of its containers; `range` is inclusive and
 * 0-based (the spec caps a page at 100 items for most services).
 */
export function buildBrowseCommand(sid, cid, range) {
  let command = `browse/browse?sid=${escapeHeosValue(sid)}`;
  if (cid !== undefined && cid !== null && cid !== '') {
    command += `&cid=${escapeHeosValue(cid)}`;
  }
  if (Array.isArray(range)) {
    command += `&range=${Number(range[0])},${Number(range[1])}`;
  }
  return command;
}

/** `heos://browse/get_search_criteria?sid=<sid>` — what a service can search (Artist, Album…). */
export function buildGetSearchCriteriaCommand(sid) {
  return `browse/get_search_criteria?sid=${escapeHeosValue(sid)}`;
}

/** `heos://browse/search?sid=<sid>&search=<text>&scid=<scid>[&range=<start>,<end>]`. */
export function buildSearchCommand(sid, scid, text, range) {
  let command = `browse/search?sid=${escapeHeosValue(sid)}&search=${escapeHeosValue(text)}&scid=${escapeHeosValue(scid)}`;
  if (Array.isArray(range)) {
    command += `&range=${Number(range[0])},${Number(range[1])}`;
  }
  return command;
}

/**
 * `heos://browse/add_to_queue?pid=<pid>&sid=<sid>&cid=<cid>&aid=<aid>` — put
 * a whole container (playlist, album) in the queue of one player; the
 * default replaces the queue and plays it, like a tap on "Play" in the app.
 */
export function buildAddContainerToQueueCommand(
  pid,
  sid,
  cid,
  aid = ADD_TO_QUEUE.REPLACE_AND_PLAY,
) {
  return `browse/add_to_queue?pid=${pid}&sid=${escapeHeosValue(sid)}&cid=${escapeHeosValue(cid)}&aid=${aid}`;
}

// The Gladys music play modes (MUSIC_PLAY_MODES) as HEOS `aid` values.
export const PLAY_MODE_AID = Object.freeze({
  replace: ADD_TO_QUEUE.REPLACE_AND_PLAY,
  next: ADD_TO_QUEUE.PLAY_NEXT,
  append: ADD_TO_QUEUE.ADD_TO_END,
});

/** The `aid` of a play mode (`replace` | `next` | `append`); replace for anything else. */
export function aidOfMode(mode) {
  return PLAY_MODE_AID[mode] ?? ADD_TO_QUEUE.REPLACE_AND_PLAY;
}

/**
 * `heos://browse/add_to_queue?pid&sid&cid&mid&aid` — put one track in the
 * queue (CLI spec "Add Track to Queue"): `cid` is the container the track
 * was browsed or searched in.
 */
export function buildAddTrackToQueueCommand(
  pid,
  sid,
  cid,
  mid,
  aid = ADD_TO_QUEUE.REPLACE_AND_PLAY,
) {
  return `browse/add_to_queue?pid=${pid}&sid=${escapeHeosValue(sid)}&cid=${escapeHeosValue(cid)}&mid=${escapeHeosValue(mid)}&aid=${aid}`;
}

/**
 * `heos://browse/play_stream?pid&sid[&cid]&mid&name` — play a station (CLI
 * spec "Play Station"); `cid` is left out for a station found by a search.
 */
export function buildPlayStationCommand(pid, sid, cid, mid, name) {
  let command = `browse/play_stream?pid=${pid}&sid=${escapeHeosValue(sid)}`;
  if (cid !== undefined && cid !== null && cid !== '') {
    command += `&cid=${escapeHeosValue(cid)}`;
  }
  command += `&mid=${escapeHeosValue(mid)}`;
  if (name) {
    command += `&name=${escapeHeosValue(name)}`;
  }
  return command;
}

/**
 * `heos://browse/set_service_option?sid&option=13&scid&name` — "Create New
 * Station" from a search (CLI spec, Pandora and iHeartRadio there): answers
 * station items to play with buildPlayStationCommand().
 */
export function buildCreateStationCommand(sid, scid, name) {
  return `browse/set_service_option?sid=${escapeHeosValue(sid)}&option=13&scid=${escapeHeosValue(scid)}&name=${escapeHeosValue(name)}`;
}

/**
 * `heos://browse/play_input?pid[&spid]&input=inputs/…` — play an input
 * (CLI spec "Play Input Source"); `spid` is the player that has the input,
 * left out when it is the same one.
 */
export function buildPlayInputCommand(pid, input, spid) {
  const source =
    spid !== undefined && spid !== null && String(spid) !== String(pid) ? `&spid=${spid}` : '';
  return `browse/play_input?pid=${pid}${source}&input=${escapeHeosValue(input)}`;
}

/** `heos://player/get_queue?pid&range=start,end` (100 items at most per answer). */
export function buildGetQueueCommand(pid, range) {
  let command = `player/get_queue?pid=${pid}`;
  if (Array.isArray(range)) {
    command += `&range=${Number(range[0])},${Number(range[1])}`;
  }
  return command;
}

/** `heos://player/play_queue?pid&qid` — jump to one item of the queue. */
export function buildPlayQueueCommand(pid, qid) {
  return `player/play_queue?pid=${pid}&qid=${escapeHeosValue(qid)}`;
}

/**
 * Whether a reply is HEOS' "command under process" placeholder (a slow
 * command, typically a music service browse): the real answer to the same
 * command follows later, with the same command name.
 */
export function isCommandUnderProcess(parsed) {
  return Object.prototype.hasOwnProperty.call(parsed?.message ?? {}, 'command under process');
}

/**
 * `heos://system/register_for_change_events?enable=on` — ask the HEOS
 * system to push `event/player_state_changed` (and other `event/*` lines)
 * unprompted, the same "push, don't poll" model as the legacy Telnet
 * service. Without this, HEOS only ever answers direct queries.
 */
export function buildRegisterForChangeEventsCommand(enable = true) {
  return `system/register_for_change_events?enable=${enable ? 'on' : 'off'}`;
}

/**
 * decodeURIComponent() that never throws: HEOS escapes `&`/`=`/`%` in
 * message values, but a stray `%` (e.g. a free-text error message) is not a
 * valid escape and makes decodeURIComponent() throw a URIError. This runs
 * inside the socket 'data' handler (src/denon/telnet.js), where an uncaught
 * throw takes the whole container down — keep the raw text instead.
 */
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Parse a HEOS `key=value&key=value` message/query string into a plain object. */
function parseHeosQueryString(raw) {
  const result = {};
  if (!raw) {
    return result;
  }
  for (const pair of String(raw).split('&')) {
    if (pair.length === 0) {
      continue;
    }
    // Split on the FIRST "=" only: a value can itself carry one (unescaped
    // in some free-text fields), which split('=') used to silently truncate.
    const equalsIndex = pair.indexOf('=');
    const key = equalsIndex === -1 ? pair : pair.slice(0, equalsIndex);
    const value = equalsIndex === -1 ? '' : pair.slice(equalsIndex + 1);
    if (key) {
      result[safeDecode(key)] = safeDecode(value);
    }
  }
  return result;
}

/**
 * Parse ONE line received from the HEOS CLI socket into
 * `{ command, result, message, payload }`, or `null` if it isn't a
 * recognizable HEOS response/event (e.g. a stray empty line).
 *
 * `message` is already parsed from its raw `k=v&k=v` form into a plain
 * object — every caller in this codebase wants the fields, never the raw
 * string.
 */
export function parseMessage(rawLine) {
  const line = String(rawLine).trim();
  if (line.length === 0) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const heos = parsed?.heos;
  if (!heos || typeof heos.command !== 'string') {
    return null;
  }
  return {
    command: heos.command,
    result: heos.result,
    message: parseHeosQueryString(heos.message),
    payload: parsed.payload,
    // The "options" a browse, a search or the now playing media offer
    // (`[{ browse: [{ id, name }] }]`), when there are any.
    ...(parsed.options === undefined ? {} : { options: parsed.options }),
  };
}

/**
 * Given a `player/get_players` response's `payload` array, find the `pid`
 * of the player whose `ip` matches the receiver's known IP address (the
 * same IP this integration already uses for the legacy Telnet connection).
 * Returns `null` if no match is found (non-HEOS model, HEOS not reachable
 * yet, IP mismatch...).
 *
 * A multi-zone AVR can expose one HEOS player per zone, all sharing the
 * receiver's single IP (e.g. "Living room" and "Living room Zone 2"). Just
 * taking the first IP match would then pick whichever zone HEOS happened to
 * list first — and HEOS doesn't guarantee that order — so a "Speak on a
 * speaker" announcement or the play/pause buttons would land on Zone 2 one
 * day and on the main zone the next. `zone` ('main' by default, see ZONE in
 * ../denon/protocol.js) picks the player whose name designates that zone
 * ("Zone 2"/"Zone2"/"Z2"...), the main zone being the one whose name
 * designates no secondary zone. Ties (or no name telling them apart) fall
 * back to the lowest pid, so the choice at least stays stable across
 * reconnects instead of depending on list order.
 */
export function findPlayerIdByIp(payload, ip, zone = 'main') {
  if (!Array.isArray(payload) || !ip) {
    return null;
  }
  const candidates = payload
    .filter((p) => p?.ip === ip)
    .sort((a, b) => Number(a.pid) - Number(b.pid));
  if (candidates.length === 0) {
    return null;
  }
  const zoneNumber = zone === 'zone2' ? '2' : zone === 'zone3' ? '3' : null;
  const namedZone = (p) => /\bz(?:one)?\s*([23])\b/i.exec(String(p.name ?? ''))?.[1] ?? null;
  const preferred = candidates.find((p) => namedZone(p) === zoneNumber);
  return (preferred ?? candidates[0]).pid;
}

/**
 * Map a HEOS play-state string (from `get_play_state`'s message or a
 * `event/player_state_changed` push) to Gladys' MUSIC_PLAYBACK_STATE value
 * (1 = playing, 0 = paused/stopped/unknown).
 */
export function heosPlayStateToPlaybackState(state) {
  return state === HEOS_PLAY_STATE.PLAY ? 1 : 0;
}

/**
 * Map HEOS's own `state=on|off` mute string (from `get_mute`'s message or
 * the `mute` field of an `event/player_volume_changed` push) to Gladys'
 * plain 0/1, same convention as the legacy Telnet MUON/MUOFF parsing.
 */
export function heosMuteStateToBoolean(state) {
  return state === 'on' ? 1 : 0;
}

/**
 * Extract `{ title, artist }` from a `get_now_playing_media` response's
 * `payload` (the object itself, already parsed from the outer JSON line by
 * parseMessage() above — HEOS names the fields `song`/`artist`, not
 * `title`, hence the rename here so callers deal in one vocabulary).
 * Returns `null` when there's nothing playing (a station with no song
 * metadata yet, an empty payload...), so callers can tell "know it's
 * blank" apart from "haven't asked yet".
 *
 * `artist` falls back to HEOS's own separate `station` field (confirmed on
 * real hardware) when the receiver doesn't report one: many internet radio
 * streams carry no ICY/ID3 metadata, so `song` ends up holding a generic
 * stream description ("63 kbps aac") instead of an actual track, and
 * `artist` is empty — leaving Gladys' "Now playing" showing just
 * "63 kbps aac" with no indication of which station that even is, while the
 * receiver's own front display shows the station name it has separately
 * (e.g. "Oui FM"). Only used as a fallback, never overwriting a real artist
 * HEOS did report (a station playing an actual tagged track).
 */
export function parseNowPlayingMedia(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const title = typeof payload.song === 'string' ? payload.song.trim() : '';
  const artist = typeof payload.artist === 'string' ? payload.artist.trim() : '';
  const station = typeof payload.station === 'string' ? payload.station.trim() : '';
  if (!title && !artist && !station) {
    return null;
  }
  return { title, artist: artist || station };
}

/**
 * Extract `{ album, imageUrl }` from the same `get_now_playing_media`
 * payload, for the "Now playing" dashboard widget (src/widgets/). HEOS'
 * `image_url` is the cover art of the track or the logo of the station —
 * empty for many sources (Bluetooth, a USB file without embedded art...).
 * Only http(s) URLs are kept: the widget fetches it itself (Gladys never
 * loads a third-party URL in the browser), so nothing else is followed.
 */
export function parseNowPlayingArtwork(payload) {
  if (!payload || typeof payload !== 'object') {
    return { album: '', imageUrl: '' };
  }
  const album = typeof payload.album === 'string' ? payload.album.trim() : '';
  const rawUrl = typeof payload.image_url === 'string' ? payload.image_url.trim() : '';
  let imageUrl = '';
  try {
    const url = new URL(rawUrl);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      imageUrl = url.href;
    }
  } catch {
    // Empty or not a URL: no artwork.
  }
  return { album, imageUrl };
}
