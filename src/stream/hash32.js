// A fast 32-bit content hash (FNV-1a over 32-bit little-endian words, then the tail bytes) -> 8 hex digits. Used to check
// the baked gameplay data's parts (tools/bake/bake_world.mjs writes it into the manifest, src/stream/gamedata.js checks
// it on the phone): not cryptographic - it catches a truncated, mixed or corrupted deploy, not tampering.
// No imports: the bake (Node) and the game both load it.
export function hash32(u8) {
  if (!(u8 instanceof Uint8Array)) u8 = new Uint8Array(u8);
  const n4 = u8.byteLength >> 2;
  const words = u8.byteOffset % 4 === 0 ? new Uint32Array(u8.buffer, u8.byteOffset, n4) : new Uint32Array(u8.slice(0, n4 * 4).buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < n4; i++) h = Math.imul(h ^ words[i], 16777619);
  for (let i = n4 * 4; i < u8.byteLength; i++) h = Math.imul(h ^ u8[i], 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}
