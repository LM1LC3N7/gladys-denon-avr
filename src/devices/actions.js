// -----------------------------------------------------------------------------
// The manifest `actions` of the Configuration screen: "Test connection",
// "Select input", "Ad-break report" and "Qobuz: check" (gladys.onAction in
// index.js).
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { adBreakReport } from '../adbreak/index.js';
import { reportText } from '../adbreak/insights.js';
import { POWER_MODE, ZONE, buildSourceCommand, normalizeZone } from '../denon/protocol.js';
import { visibleSourceCodes } from './features.js';
import { getHeos, getSession, getState, getTelnet } from './registry.js';
import { initialQueries } from './session.js';
import { describePowerMode, getPowerMode } from './power.js';
import { QobuzUnavailableError, listQobuzPlaylists } from './qobuz.js';
import { qobuzDiagnostics, servicesReport } from './qobuz-check.js';
import { redact } from '../heos/qobuz.js';
import { heosRebootState } from './reboot.js';
import { noteInputCommand } from './takeover.js';

const logger = createLogger({ name: 'avr' });

// The French twin of describePowerMode() (./power.js), for "Test connection".
const POWER_MODE_FR = {
  [POWER_MODE.UNKNOWN]: 'zones pas encore détectées : ZMON/ZMOFF',
  [POWER_MODE.ZONE]: 'ampli à zones : ZMON/ZMOFF',
  [POWER_MODE.SYSTEM]: 'ampli sans zones : PWON/PWSTANDBY',
};

// Playlist names shown by "Qobuz: check" (the rest is counted).
const SHOWN_PLAYLISTS = 30;

/**
 * `test_connection` manifest action: query the device and report its last
 * known state. `config` is optional (same rationale as onSetValue() in ./commands.js)
 * so the source index line is simply omitted for a caller that doesn't pass
 * it.
 */
export async function runTestConnectionAction(gladys, { fields, config }) {
  const externalId = fields.device;
  const telnet = getTelnet(externalId);
  if ((!telnet || !telnet.isConnected()) && getSession(externalId)?.heosOnly) {
    // A HEOS-only speaker (./speaker.js): no Telnet to test.
    const heos = getHeos(externalId);
    const state = getState(externalId);
    const linked = heos?.pid != null && heos.client?.isConnected();
    return {
      en:
        `HEOS speaker${heos?.model ? ` (${heos.model})` : ''} without AVR Control (Telnet port 23 refused). ` +
        `HEOS: ${linked ? `player id ${heos.pid}` : 'not connected right now'}. Volume ${state.volume ?? '?'} %. ` +
        'Volume, mute, playback and announcements work; power, inputs and sound modes are not available.',
      fr:
        `Enceinte HEOS${heos?.model ? ` (${heos.model})` : ''} sans contrôle AVR (Telnet port 23 refusé). ` +
        `HEOS : ${linked ? `lecteur ${heos.pid}` : 'non connecté pour le moment'}. Volume ${state.volume ?? '?'} %. ` +
        'Volume, sourdine, lecture et annonces fonctionnent ; marche/veille, entrées et modes son ne sont pas disponibles.',
    };
  }
  if (!telnet || !telnet.isConnected()) {
    return {
      en: 'Not connected to this AVR. Check the host/network and the integration logs.',
      fr: "Pas de connexion à cet ampli. Vérifiez l'hôte/le réseau et les logs de l'intégration.",
    };
  }

  const zone = normalizeZone(config?.zone);
  for (const query of initialQueries(zone)) {
    telnet.send(query);
  }
  // Bounded pause: the replies are asynchronous pushed lines, not a
  // request/response pair — give them a moment to land before reading the
  // (fresh-by-then) cache back.
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const state = getState(externalId);
  const power = state.power === 1 ? 'ON' : state.power === 0 ? 'STANDBY' : '?';
  const mute = state.mute === 1 ? 'ON' : state.mute === 0 ? 'OFF' : '?';
  // Same visible-list computation as buildFeatures()/onSetValue() — reports
  // "?" rather than a wrong number when the current source isn't in it
  // (hidden by source_overrides, or not yet known).
  const sourceIndex = visibleSourceCodes(config?.sourceOverrides).findIndex(
    (code) => code.value === state.source,
  );
  const sourceIndexText = sourceIndex === -1 ? '?' : sourceIndex;

  // Surfaced here specifically so a user whose "Speak on a speaker"/playback
  // buttons silently do nothing has one place to check without digging
  // through debug logs: those features require a matched HEOS player id
  // (see FEATURE.PLAY_NOTIFICATION/onSetValue()), and a scene swallows a
  // failed action without showing an error, so this line is often the only
  // visible confirmation of whether HEOS actually works for this receiver.
  const heos = getHeos(externalId);
  const reboot = heosRebootState(externalId);
  const rebooting = reboot?.inProgress === true && heos?.pid == null;
  const heosStatusEn = rebooting
    ? `rebooting (asked from Gladys ${Math.round(reboot.sinceMs / 1000)} s ago), back on its own in about a minute`
    : heos?.pid != null
      ? `player id ${heos.pid} matched${heos.client?.isConnected() ? '' : ', but currently disconnected'}`
      : heos?.client?.isConnected()
        ? 'connected, but no player id matched — Speak on a speaker will not work on this receiver'
        : 'not connected (no HEOS module, unreachable, or not confirmed yet)';
  const heosStatusFr = rebooting
    ? `redémarre (demandé depuis Gladys il y a ${Math.round(reboot.sinceMs / 1000)} s), de retour tout seul dans environ une minute`
    : heos?.pid != null
      ? `identifiant lecteur ${heos.pid} trouvé${heos.client?.isConnected() ? '' : ', mais actuellement déconnecté'}`
      : heos?.client?.isConnected()
        ? 'connecté, mais aucun identifiant lecteur trouvé — Parler sur une enceinte ne fonctionnera pas sur cet ampli'
        : 'non connecté (pas de module HEOS, injoignable, ou pas encore confirmé)';

  // Which power commands the main zone gets (./power.js); a secondary zone
  // always gets its own Z2/Z3 ones.
  const isMain = zone === ZONE.MAIN;
  const powerModeEn = isMain ? ` (${describePowerMode(externalId)})` : '';
  const powerModeFr = isMain ? ` (${POWER_MODE_FR[getPowerMode(externalId)]})` : '';

  return {
    en: `Zone: ${zone}. Power: ${power}${powerModeEn}, Volume: ${state.volume ?? '?'}%, Mute: ${mute}, Source: ${state.source ?? '?'} (index ${sourceIndexText}), Sound mode: ${state.sound_mode ?? '?'}. HEOS: ${heosStatusEn}.`,
    fr: `Zone : ${zone}. Alimentation : ${power}${powerModeFr}, Volume : ${state.volume ?? '?'}%, Muet : ${mute}, Source : ${state.source ?? '?'} (index ${sourceIndexText}), Mode sonore : ${state.sound_mode ?? '?'}. HEOS : ${heosStatusFr}.`,
  };
}

/** `select_source` manifest action: switch the receiver's input. */
export async function runSelectSourceAction(gladys, { fields, config }) {
  const telnet = getTelnet(fields.device);
  if (!telnet || !telnet.isConnected()) {
    throw new Error('This AVR is not connected');
  }
  if (!telnet.send(buildSourceCommand(fields.source, normalizeZone(config?.zone)))) {
    throw new Error('Failed to send the source command');
  }
  noteInputCommand(fields.device, fields.source);
  return {
    en: `Source command sent: ${fields.source}.`,
    fr: `Commande source envoyée : ${fields.source}.`,
  };
}

/**
 * "Ad-break report" manifest action: what the radio ad-break detection
 * learned of every station (src/adbreak/insights.js), as text.
 */
export async function runAdBreakReportAction() {
  const stations = await adBreakReport();
  return { en: reportText(stations, 'en'), fr: reportText(stations, 'fr') };
}

/**
 * "Qobuz: check" manifest action: every music source HEOS lists on one
 * receiver (signed in or not, its search criteria), then what HEOS shows of
 * Qobuz (the source, the first level of its tree, the playlists found), as text,
 * and the raw structure in the logs (./qobuz-check.js, lines "Qobuz check"):
 * what a user sends back to fix the lookup rules of src/heos/qobuz.js. With
 * an artist, also what "latest album" and "artist" would play (nothing is
 * played).
 */
export async function runQobuzCheckAction({ fields }) {
  const services = await servicesReport(fields.device);
  for (const line of services.lines) {
    logger.info(`${fields.device}: Qobuz check: ${line}`);
  }
  const answer = await runQobuzPart(fields);
  return { en: `${services.en} ${answer.en}`, fr: `${services.fr} ${answer.fr}` };
}

/** The Qobuz part of "Qobuz: check" (the playlists, the structure, an artist). */
async function runQobuzPart(fields) {
  const externalId = fields.device;
  const artist = String(fields.artist ?? '').trim();
  let result;
  try {
    result = await listQobuzPlaylists(externalId, { refresh: true });
  } catch (err) {
    logger.warn(`${externalId}: Qobuz check failed: ${err.message}`);
    if (err instanceof QobuzUnavailableError && err.reason === 'missing') {
      const seen = err.sources.join(', ') || '-';
      return {
        en: `HEOS lists no Qobuz source on this receiver (sources seen: ${seen}). Add Qobuz in the HEOS app (Music services, Add more music), then restart the integration: HEOS only shows a newly added service to a new connection.`,
        fr: `HEOS ne liste pas de source Qobuz sur cet ampli (sources vues : ${seen}). Ajoutez Qobuz dans l'application HEOS (Services de musique, Ajouter des services), puis redémarrez l'intégration : HEOS ne montre un service ajouté qu'à une nouvelle connexion.`,
      };
    }
    if (err instanceof QobuzUnavailableError) {
      return {
        en: 'HEOS lists Qobuz, but no Qobuz account is signed in: sign in to Qobuz in the HEOS app, then try again.',
        fr: "HEOS liste Qobuz, mais aucun compte Qobuz n'y est connecté : connectez-vous à Qobuz dans l'application HEOS, puis réessayez.",
      };
    }
    return {
      en: `Qobuz could not be read through HEOS: ${err.message}`,
      fr: `Impossible de lire Qobuz via HEOS : ${err.message}`,
    };
  }
  const { source, topLevel, opened, playlists } = result;
  const names = playlists.slice(0, SHOWN_PLAYLISTS).map((item) => item.name);
  const more = playlists.length - names.length;
  const list = names.join(', ') + (more > 0 ? ` (+${more})` : '');
  const hidden = source.hidden ?? [];
  logger.info(
    redact(
      `${externalId}: Qobuz check: source ${source.sid} "${source.name}", top level [${topLevel.join(' | ')}], opened [${opened.join(' | ')}], ${playlists.length} playlists`,
      hidden,
    ),
  );
  const diagnostics = await qobuzDiagnostics(externalId, {
    sid: source.sid,
    opened,
    artist,
    hidden,
  });
  for (const line of diagnostics.lines) {
    logger.info(`${externalId}: Qobuz check: ${line}`);
  }
  let artistEn = '';
  let artistFr = '';
  const tested = diagnostics.artist;
  if (tested) {
    const latestEn = tested.latest
      ? `latest album "${tested.latest}" (found by: ${tested.latestMethod})`
      : 'no latest album found';
    const latestFr = tested.latest
      ? `dernier album « ${tested.latest} » (trouvé par : ${tested.latestMethod})`
      : 'aucun dernier album trouvé';
    const playEn = tested.playMethod
      ? `artist played by: ${tested.playMethod}`
      : 'artist not playable';
    const playFr = tested.playMethod
      ? `artiste joué par : ${tested.playMethod}`
      : 'artiste non jouable';
    artistEn = ` Artist "${tested.name}": ${latestEn}, ${playEn}.`;
    artistFr = ` Artiste « ${tested.name} » : ${latestFr}, ${playFr}.`;
  }
  return {
    en: `Qobuz found (HEOS source ${source.sid}). First level: ${topLevel.join(', ') || '-'}. ${playlists.length} playlists${playlists.length ? `: ${list}` : ' found: tell the integration author which entry above holds them'}.${artistEn} Details: the "Qobuz check" lines of the integration logs.`,
    fr: `Qobuz trouvé (source HEOS ${source.sid}). Premier niveau : ${topLevel.join(', ') || '-'}. ${playlists.length} playlists${playlists.length ? ` : ${list}` : " trouvées : indiquez à l'auteur de l'intégration quelle entrée ci-dessus les contient"}.${artistFr} Détails : lignes « Qobuz check » des logs de l'intégration.`,
  };
}
