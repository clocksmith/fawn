// Jinxycat: a second voice that listens to a person and speaks with them.
export { MelFrontend, SmoothStopGate, HOP_MS } from './unison.mjs';                      // hearing, and stopping
export { LiveCompanion } from './live.mjs';                                              // any words
export { UnisonFollower, WSOLASynth, prepareUnison, trimTake } from './unison.mjs';      // a sentence it already knows
export { mixVoice, createMicrophone } from './mic.mjs';                                  // the microphone in a page
export { createSegmenter, createEcho, pauses, RATE as ROOM_RATE } from './room.mjs';                // whole lines in a room, and its own words coming back
