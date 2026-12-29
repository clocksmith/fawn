// Option B Capture & Loopback Qualification Kit — Module 4: Consent Schema & Raw 48 kHz WAV Validator.
// Zero external dependencies. Pure Node ESM RIFF/WAVE parser (PCM24, IEEE Float32, WAVE_FORMAT_EXTENSIBLE)
// + SHA-256 verification + consent.json schema check + continuous uncut non-zero-gapped room-floor check.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CONSENT_SCHEMA_VERSION = 'option_b_consent_v1';

export const DEFAULT_WAV_VALIDATION_CONFIG = Object.freeze({
  requiredSampleRate: 48000,
  allowedFormats: Object.freeze(['pcm24', 'float32']),
  maxZeroRunSamples: 480,      // >= 10 ms exact digital zeros indicates muted/gated/spliced gap
  minFloorRms: 1e-6,           // -120 dBFS: reject completely dead/digital-zero recordings
  maxClipRatio: 0.001,         // <= 0.1% samples at >= 0.999 full scale
  clipThreshold: 0.999,
  minDurationS: 1.0,
  windowMs: 20,                // 20 ms chunks for quiet-floor percentile estimation
});

const PLACEHOLDER_RE = /^(tbd|todo|unknown|n\/a|none|placeholder|test|example)$/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

// WAVE_FORMAT_EXTENSIBLE SubFormat GUIDs (little-endian raw 16 bytes)
// KSDATAFORMAT_SUBTYPE_PCM:        00000001-0000-0010-8000-00aa00389b71
// KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: 00000003-0000-0010-8000-00aa00389b71
const GUID_PCM_HEX = '0100000000001000800000aa00389b71';
const GUID_FLOAT_HEX = '0300000000001000800000aa00389b71';

function isNonEmptyRealString(v) {
  return typeof v === 'string' && v.trim().length > 0 && !PLACEHOLDER_RE.test(v.trim());
}

/**
 * Validate machine-readable consent.json metadata.
 */
export function validateConsentSchema(consent) {
  const errors = [];
  const warnings = [];

  if (!consent || typeof consent !== 'object' || Array.isArray(consent)) {
    return { ok: false, errors: ['consent.json must be a JSON object'], warnings };
  }

  if (consent.schema_version !== CONSENT_SCHEMA_VERSION) {
    errors.push(`schema_version must be "${CONSENT_SCHEMA_VERSION}", got ${String(consent.schema_version)}`);
  }
  if (!isNonEmptyRealString(consent.session_id)) {
    errors.push('session_id must be a non-empty string');
  }
  if (!isNonEmptyRealString(consent.speaker_alias)) {
    errors.push('speaker_alias must be a non-empty pseudonymous alias');
  } else if (EMAIL_RE.test(consent.speaker_alias)) {
    errors.push('speaker_alias must not contain PII/email addresses');
  }

  if (typeof consent.consent_timestamp_iso !== 'string' || !ISO_UTC_RE.test(consent.consent_timestamp_iso) || Number.isNaN(Date.parse(consent.consent_timestamp_iso))) {
    errors.push(`consent_timestamp_iso must be a valid ISO-8601 timestamp, got ${String(consent.consent_timestamp_iso)}`);
  }

  if (!Array.isArray(consent.consent_scope) || consent.consent_scope.length === 0) {
    errors.push('consent_scope must be a non-empty array of explicit scope tokens');
  } else {
    if (!consent.consent_scope.every((s) => isNonEmptyRealString(s))) {
      errors.push('consent_scope entries must be non-empty strings');
    }
    if (!consent.consent_scope.includes('local_offline_eval')) {
      errors.push('consent_scope must explicitly include "local_offline_eval"');
    }
  }

  if (consent.no_redistribution !== true) {
    errors.push('no_redistribution must be explicitly true');
  }

  const ai = consent.audio_interface;
  if (!ai || typeof ai !== 'object') {
    errors.push('audio_interface metadata object is required');
  } else {
    if (!isNonEmptyRealString(ai.name)) errors.push('audio_interface.name is required');
    if (!isNonEmptyRealString(ai.driver)) errors.push('audio_interface.driver is required (e.g. CoreAudio, ALSA, PipeWire, ASIO)');
    if (ai.sample_rate_hz !== 48000) errors.push(`audio_interface.sample_rate_hz must be 48000, got ${String(ai.sample_rate_hz)}`);
    if (!Number.isInteger(ai.buffer_frames) || ai.buffer_frames <= 0) {
      errors.push(`audio_interface.buffer_frames must be a positive integer, got ${String(ai.buffer_frames)}`);
    }
  }

  const hp = consent.headphones;
  if (!hp || typeof hp !== 'object') {
    errors.push('headphones metadata object is required');
  } else {
    if (!isNonEmptyRealString(hp.model)) errors.push('headphones.model is required');
    if (!isNonEmptyRealString(hp.type)) errors.push('headphones.type is required (e.g. wired_closed_back)');
    else if (/bluetooth|wireless/i.test(hp.type)) {
      errors.push(`headphones.type "${hp.type}" is disallowed for low-latency Option B evaluation (wired required)`);
    }
  }

  const mic = consent.microphone;
  if (!mic || typeof mic !== 'object') {
    errors.push('microphone metadata object is required');
  } else {
    if (!isNonEmptyRealString(mic.model)) errors.push('microphone.model is required');
    if (!isNonEmptyRealString(mic.type)) errors.push('microphone.type is required');
  }

  const rec = consent.recording;
  if (!rec || typeof rec !== 'object') {
    errors.push('recording metadata object is required');
  } else {
    if (!isNonEmptyRealString(rec.filename)) errors.push('recording.filename is required');
    if (typeof rec.sha256 !== 'string' || !SHA256_RE.test(rec.sha256)) {
      errors.push(`recording.sha256 must be a 64-char lowercase hex SHA-256, got ${String(rec.sha256)}`);
    }
    if (rec.sample_rate_hz !== 48000) {
      errors.push(`recording.sample_rate_hz must be 48000, got ${String(rec.sample_rate_hz)}`);
    }
    if (!['pcm24', 'float32'].includes(rec.format)) {
      errors.push(`recording.format must be "pcm24" or "float32", got ${String(rec.format)}`);
    }
    if (!Number.isInteger(rec.channels) || rec.channels < 1) {
      errors.push(`recording.channels must be an integer >= 1, got ${String(rec.channels)}`);
    }
    if (!Number.isFinite(rec.duration_s) || rec.duration_s <= 0) {
      errors.push(`recording.duration_s must be > 0, got ${String(rec.duration_s)}`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Parse a RIFF/WAVE Buffer supporting PCM24 (format 1, 24-bit), IEEE Float32 (format 3, 32-bit),
 * and WAVE_FORMAT_EXTENSIBLE (0xFFFE) with PCM24 or Float32 SubFormat GUIDs.
 */
export function parseWavBuffer(buf) {
  if (!Buffer.isBuffer(buf)) throw new TypeError('buf must be a Node Buffer');
  if (buf.length < 44) return { ok: false, errors: [`WAV too small (${buf.length} bytes < 44)`] };
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { ok: false, errors: ['Missing RIFF/WAVE magic header'] };
  }
  const declaredRiffSize = buf.readUInt32LE(4);
  const riffEnd = declaredRiffSize + 8;
  if (riffEnd !== buf.length) {
    return {
      ok: false,
      errors: [`RIFF size mismatch: header declares ${riffEnd} total bytes (riffSize=${declaredRiffSize}), actual file is ${buf.length} bytes`],
    };
  }

  let fmt = null;
  let dataOffset = -1;
  let dataSize = -1;
  let offset = 12;

  while (offset + 8 <= riffEnd) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > riffEnd) {
      return { ok: false, errors: [`Truncated chunk "${id}" (needs ${bodyEnd} bytes, RIFF end is ${riffEnd})`] };
    }
    if (id === 'fmt ') {
      if (size < 16) return { ok: false, errors: [`fmt chunk too small (${size} < 16)`] };
      const audioFormat = buf.readUInt16LE(bodyStart);
      const channels = buf.readUInt16LE(bodyStart + 2);
      const sampleRate = buf.readUInt32LE(bodyStart + 4);
      const byteRate = buf.readUInt32LE(bodyStart + 8);
      const blockAlign = buf.readUInt16LE(bodyStart + 12);
      const bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      let resolvedFormat = null;
      if (audioFormat === 1 && bitsPerSample === 24) resolvedFormat = 'pcm24';
      else if (audioFormat === 3 && bitsPerSample === 32) resolvedFormat = 'float32';
      else if (audioFormat === 0xfffe && size >= 40) {
        const subGuid = buf.subarray(bodyStart + 24, bodyStart + 40).toString('hex');
        if (subGuid === GUID_PCM_HEX && bitsPerSample === 24) resolvedFormat = 'pcm24';
        else if (subGuid === GUID_FLOAT_HEX && bitsPerSample === 32) resolvedFormat = 'float32';
      }
      fmt = { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample, resolvedFormat };
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataSize = size;
    }
    offset = bodyEnd + (size & 1); // RIFF chunks are word-aligned
  }

  const errors = [];
  if (!fmt) errors.push('Missing fmt chunk');
  if (dataOffset < 0) errors.push('Missing data chunk');
  if (errors.length) return { ok: false, errors };

  const bytesPerSample = fmt.bitsPerSample / 8;
  const expectedBlockAlign = fmt.channels * bytesPerSample;
  if (fmt.blockAlign !== expectedBlockAlign) {
    errors.push(`Invalid blockAlign ${fmt.blockAlign} (expected ${expectedBlockAlign})`);
  }
  if (fmt.byteRate !== fmt.sampleRate * fmt.blockAlign) {
    errors.push(`Invalid byteRate ${fmt.byteRate} (expected ${fmt.sampleRate * fmt.blockAlign})`);
  }
  if (dataSize % fmt.blockAlign !== 0) {
    errors.push(`dataSize (${dataSize}) is not an integer multiple of blockAlign (${fmt.blockAlign})`);
  }
  if (!fmt.resolvedFormat) {
    errors.push(`Unsupported WAV format (audioFormat=0x${fmt.audioFormat.toString(16)}, bitsPerSample=${fmt.bitsPerSample}); require PCM24 or Float32`);
  }
  if (errors.length) return { ok: false, fmt, errors };

  const frameCount = dataSize / fmt.blockAlign;
  const channelsData = Array.from({ length: fmt.channels }, () => new Float32Array(frameCount));

  if (fmt.resolvedFormat === 'pcm24') {
    const scale = 1 / 8388608; // 2^23
    let pos = dataOffset;
    for (let f = 0; f < frameCount; f++) {
      for (let c = 0; c < fmt.channels; c++) {
        let v = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16);
        if (v & 0x800000) v |= 0xff000000; // sign extend 24-bit
        channelsData[c][f] = v * scale;
        pos += 3;
      }
    }
  } else {
    let pos = dataOffset;
    for (let f = 0; f < frameCount; f++) {
      for (let c = 0; c < fmt.channels; c++) {
        channelsData[c][f] = buf.readFloatLE(pos);
        pos += 4;
      }
    }
  }

  return {
    ok: true,
    fmt,
    frameCount,
    durationS: frameCount / fmt.sampleRate,
    channelsData,
    errors: [],
  };
}

/**
 * Inspect decoded channel waveforms for continuous uncut non-zero-gapped recording integrity.
 */
export function inspectWavContinuity(channelsData, sampleRate, opts = {}) {
  const cfg = { ...DEFAULT_WAV_VALIDATION_CONFIG, ...opts };
  const errors = [];
  const channelStats = [];
  const winN = Math.max(16, Math.round((cfg.windowMs / 1000) * sampleRate));

  for (let c = 0; c < channelsData.length; c++) {
    const x = channelsData[c];
    let nonFinite = 0;
    let clipped = 0;
    let peak = 0;
    let sumSq = 0;
    let zeroRun = 0;
    let maxZeroRun = 0;
    let maxZeroRunStart = -1;
    let curZeroStart = -1;

    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      if (!Number.isFinite(v)) {
        nonFinite++;
        continue;
      }
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (a >= cfg.clipThreshold) clipped++;
      sumSq += v * v;
      if (v === 0) {
        if (zeroRun === 0) curZeroStart = i;
        zeroRun++;
        if (zeroRun > maxZeroRun) {
          maxZeroRun = zeroRun;
          maxZeroRunStart = curZeroStart;
        }
      } else {
        zeroRun = 0;
      }
    }

    const winRmsList = [];
    for (let s = 0; s + winN <= x.length; s += winN) {
      let wSq = 0;
      for (let j = s; j < s + winN; j++) wSq += x[j] * x[j];
      winRmsList.push(Math.sqrt(wSq / winN));
    }
    winRmsList.sort((a, b) => a - b);
    const p10Rms = winRmsList.length ? winRmsList[Math.floor((winRmsList.length - 1) * 0.1)] : 0;
    const overallRms = Math.sqrt(sumSq / Math.max(1, x.length));
    const clipRatio = clipped / Math.max(1, x.length);

    if (nonFinite > 0) errors.push(`ch${c}: ${nonFinite} non-finite samples`);
    if (maxZeroRun >= cfg.maxZeroRunSamples) {
      errors.push(
        `ch${c}: continuous digital-zero gap of ${maxZeroRun} samples (${((maxZeroRun * 1000) / sampleRate).toFixed(2)} ms) starting at sample ${maxZeroRunStart} >= limit ${cfg.maxZeroRunSamples}`,
      );
    }
    if (p10Rms < cfg.minFloorRms) {
      errors.push(`ch${c}: quiet-floor p10 RMS (${p10Rms.toExponential(2)}) < minFloorRms (${cfg.minFloorRms.toExponential(2)}) — suspicious digital gating/silence`);
    }
    if (clipRatio > cfg.maxClipRatio) {
      errors.push(`ch${c}: clipping ratio ${(clipRatio * 100).toFixed(3)}% > ${(cfg.maxClipRatio * 100).toFixed(3)}%`);
    }

    channelStats.push({
      channel: c,
      samples: x.length,
      peak: Number(peak.toFixed(6)),
      overallRms: Number(overallRms.toFixed(6)),
      floorP10Rms: Number(p10Rms.toFixed(6)),
      floorP10Dbfs: Number((20 * Math.log10(Math.max(p10Rms, 1e-12))).toFixed(2)),
      maxZeroRunSamples: maxZeroRun,
      maxZeroRunMs: Number(((maxZeroRun * 1000) / sampleRate).toFixed(3)),
      clipRatio: Number(clipRatio.toFixed(6)),
      nonFinite,
    });
  }

  return { ok: errors.length === 0, errors, channelStats };
}

/**
 * End-to-end validator for a recording package ({ consent, wavBuffer } or paths on disk).
 */
export function validateRecordingPackage({ consent, wavBuffer, consentPath, wavPath }, opts = {}) {
  const cfg = { ...DEFAULT_WAV_VALIDATION_CONFIG, ...opts };
  let consentObj = consent;
  if (!consentObj && consentPath) {
    consentObj = JSON.parse(fs.readFileSync(consentPath, 'utf8'));
  }
  const schemaResult = validateConsentSchema(consentObj);

  let buf = wavBuffer;
  let resolvedWavPath = wavPath;
  if (!buf) {
    if (!resolvedWavPath && consentPath && consentObj?.recording?.filename) {
      resolvedWavPath = path.join(path.dirname(consentPath), consentObj.recording.filename);
    }
    if (!resolvedWavPath || !fs.existsSync(resolvedWavPath)) {
      return {
        ok: false,
        schemaResult,
        errors: [...schemaResult.errors, `WAV file not found: ${String(resolvedWavPath)}`],
      };
    }
    buf = fs.readFileSync(resolvedWavPath);
  }

  const actualSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const wavParsed = parseWavBuffer(buf);
  const errors = [...schemaResult.errors];

  if (!wavParsed.ok) {
    errors.push(...wavParsed.errors);
    return { ok: false, actualSha256, schemaResult, wavParsed, errors };
  }

  if (wavParsed.fmt.sampleRate !== cfg.requiredSampleRate) {
    errors.push(`WAV sampleRate is ${wavParsed.fmt.sampleRate} Hz, required ${cfg.requiredSampleRate} Hz`);
  }
  if (!cfg.allowedFormats.includes(wavParsed.fmt.resolvedFormat)) {
    errors.push(`WAV format "${wavParsed.fmt.resolvedFormat}" not in allowed formats [${cfg.allowedFormats.join(', ')}]`);
  }
  if (wavParsed.durationS < cfg.minDurationS) {
    errors.push(`WAV duration ${wavParsed.durationS.toFixed(3)}s < minDurationS ${cfg.minDurationS}s`);
  }

  if (consentObj?.recording) {
    if (consentObj.recording.sha256 !== actualSha256) {
      errors.push(`SHA-256 mismatch: consent.json declares ${consentObj.recording.sha256}, actual WAV is ${actualSha256}`);
    }
    if (consentObj.recording.format && consentObj.recording.format !== wavParsed.fmt.resolvedFormat) {
      errors.push(`Format mismatch: consent.json declares ${consentObj.recording.format}, WAV is ${wavParsed.fmt.resolvedFormat}`);
    }
    if (Number.isInteger(consentObj.recording.channels) && consentObj.recording.channels !== wavParsed.fmt.channels) {
      errors.push(`Channel mismatch: consent.json declares ${consentObj.recording.channels}, WAV has ${wavParsed.fmt.channels}`);
    }
    if (Number.isFinite(consentObj.recording.duration_s) && Math.abs(consentObj.recording.duration_s - wavParsed.durationS) > 0.05) {
      errors.push(`Duration mismatch: consent.json declares ${consentObj.recording.duration_s}s, WAV is ${wavParsed.durationS.toFixed(4)}s`);
    }
  }

  const continuity = inspectWavContinuity(wavParsed.channelsData, wavParsed.fmt.sampleRate, cfg);
  if (!continuity.ok) errors.push(...continuity.errors);

  return {
    ok: errors.length === 0,
    actualSha256,
    header: {
      format: wavParsed.fmt.resolvedFormat,
      audioFormatCode: wavParsed.fmt.audioFormat,
      sampleRate: wavParsed.fmt.sampleRate,
      bitsPerSample: wavParsed.fmt.bitsPerSample,
      channels: wavParsed.fmt.channels,
      frameCount: wavParsed.frameCount,
      durationS: Number(wavParsed.durationS.toFixed(4)),
    },
    schemaResult,
    continuity,
    errors,
  };
}
