// Brisbane Streets: the public build's switches (written by tools/build_release.mjs from src/config.js; see there).
export const PUBLIC = true;   // (set by tools/build_release.mjs)
export const CONFIG = Object.freeze({
  "public": true,
  "agentService": true,
  "aiService": "https://5-223-57-189.sslip.io",
  "aiAuth": true,
  "openMic": false,
  "talkCooldown": 4.5,
  "staticVoices": true,
  "faultReporter": false,
  "audioLogUpload": false,
  "devKeys": false,
  "liveRadio": false,
  "turnstileSiteKey": "0x4AAAAAAFPZ9A2Yclu7mylp",
  "mpService": "https://brisbane-streets-mp-production.brisbanestreets2.workers.dev",
  "mpEnv": "production",
  "worldFp": "21db3c42208e0447",
  "online": true
});
