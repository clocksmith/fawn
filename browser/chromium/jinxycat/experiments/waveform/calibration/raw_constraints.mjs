// Option B Capture & Loopback Qualification Kit — Module 3: Raw 48 kHz getUserMedia Constraints & Validator.
// Zero external dependencies. Fail-closed verification against OS/browser audio DSP contamination.

export const REQUIRED_SAMPLE_RATE = 48000;

export const DSP_TOGGLE_FIELDS = Object.freeze([
  'echoCancellation',
  'noiseSuppression',
  'autoGainControl',
]);

export const OPTIONAL_DSP_FIELDS = Object.freeze([
  'voiceIsolation',
]);

/**
 * Build strict W3C MediaStreamConstraints requesting raw, unprocessed 48 kHz microphone capture.
 * Rejects any attempt to request non-48 kHz capture or enabled DSP.
 */
export function buildRawAudioConstraints(opts = {}) {
  const {
    deviceId = undefined,
    channelCount = 1,
    sampleRate = REQUIRED_SAMPLE_RATE,
    latency = 0,
    includeVoiceIsolation = true,
    includeLegacyChromiumFlags = false,
  } = opts;

  if (sampleRate !== REQUIRED_SAMPLE_RATE) {
    throw new RangeError(`Raw Option B capture requires sampleRate=${REQUIRED_SAMPLE_RATE} Hz, got ${sampleRate}`);
  }
  if (!Number.isInteger(channelCount) || channelCount < 1 || channelCount > 8) {
    throw new RangeError(`channelCount must be an integer in [1, 8], got ${channelCount}`);
  }
  if (!Number.isFinite(latency) || latency < 0) {
    throw new RangeError(`latency must be >= 0, got ${latency}`);
  }

  const audio = {
    echoCancellation: { exact: false },
    noiseSuppression: { exact: false },
    autoGainControl: { exact: false },
    sampleRate: { exact: sampleRate },
    channelCount: { exact: channelCount },
    latency: { ideal: latency },
  };
  if (includeVoiceIsolation) {
    audio.voiceIsolation = { exact: false };
  }
  if (deviceId !== undefined && deviceId !== null && String(deviceId).length > 0) {
    audio.deviceId = { exact: String(deviceId) };
  }
  if (includeLegacyChromiumFlags) {
    audio.googEchoCancellation = false;
    audio.googAutoGainControl = false;
    audio.googNoiseSuppression = false;
    audio.googHighpassFilter = false;
    audio.googTypingNoiseDetection = false;
  }

  return { video: false, audio };
}

/**
 * Fail-closed validator for MediaStreamTrack.getSettings() (and optional AudioContext.sampleRate).
 * Rejects:
 *  - Missing/non-object settings
 *  - Missing or non-48000 Hz sampleRate
 *  - Any DSP flag (echoCancellation, noiseSuppression, autoGainControl) that is true OR missing/non-boolean
 *  - voiceIsolation === true (warns if omitted, rejects if enabled)
 *  - AudioContext sampleRate mismatch if provided
 *  - channelCount < requiredChannelCount
 */
export function validateRawTrackSettings(settings, opts = {}) {
  const {
    requiredSampleRate = REQUIRED_SAMPLE_RATE,
    requiredChannelCount = 1,
    requireVoiceIsolationFalse = false,
    audioContextSampleRate = undefined,
    expectedDeviceId = undefined,
  } = opts;

  const errors = [];
  const warnings = [];

  if (!settings || typeof settings !== 'object') {
    return {
      ok: false,
      errors: ['track.getSettings() returned null/non-object'],
      warnings,
      summary: null,
    };
  }

  if (settings.sampleRate !== requiredSampleRate) {
    errors.push(`sampleRate mismatch: expected ${requiredSampleRate}, got ${String(settings.sampleRate)}`);
  }
  if (audioContextSampleRate !== undefined && audioContextSampleRate !== requiredSampleRate) {
    errors.push(`AudioContext.sampleRate mismatch: expected ${requiredSampleRate}, got ${String(audioContextSampleRate)}`);
  }

  if (!Number.isInteger(settings.channelCount) || settings.channelCount < requiredChannelCount) {
    errors.push(`channelCount too low/missing: expected >= ${requiredChannelCount}, got ${String(settings.channelCount)}`);
  }

  for (const field of DSP_TOGGLE_FIELDS) {
    const val = settings[field];
    if (val !== false) {
      errors.push(`${field} must be strictly false (fail-closed), got ${String(val)}`);
    }
  }

  for (const field of OPTIONAL_DSP_FIELDS) {
    const val = settings[field];
    if (val === true) {
      errors.push(`${field} is enabled (true); must be disabled for raw capture`);
    } else if (val === undefined) {
      if (requireVoiceIsolationFalse) {
        errors.push(`${field} is missing and requireVoiceIsolationFalse=true`);
      } else {
        warnings.push(`${field} not reported by browser track.getSettings()`);
      }
    } else if (val !== false) {
      errors.push(`${field} has invalid non-boolean value ${String(val)}`);
    }
  }

  if (expectedDeviceId !== undefined && settings.deviceId !== expectedDeviceId) {
    errors.push(`deviceId mismatch: expected ${expectedDeviceId}, got ${String(settings.deviceId)}`);
  }

  if (Number.isFinite(settings.sampleSize) && settings.sampleSize < 16) {
    errors.push(`sampleSize too low: ${settings.sampleSize} bits (< 16)`);
  } else if (Number.isFinite(settings.sampleSize) && settings.sampleSize < 24) {
    warnings.push(`browser reported sampleSize=${settings.sampleSize} bits (prefer 24-bit/Float32 interface capture)`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      sampleRate: settings.sampleRate ?? null,
      channelCount: settings.channelCount ?? null,
      echoCancellation: settings.echoCancellation ?? null,
      noiseSuppression: settings.noiseSuppression ?? null,
      autoGainControl: settings.autoGainControl ?? null,
      voiceIsolation: settings.voiceIsolation ?? null,
      deviceId: settings.deviceId ?? null,
      latency: settings.latency ?? null,
    },
  };
}
