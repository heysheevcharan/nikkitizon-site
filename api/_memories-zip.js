/**
 * Accepts only the zip that Self Studio itself builds (public/selfstudio/app.js → buildZipBlob):
 * uncompressed, one photo strip, up to 3 poses and one video, nothing hidden between or after
 * the files. Anything else is refused, so the endpoint can't be used to mail arbitrary files.
 */
const DATE = '\\d{4}-\\d{2}-\\d{2}';
const KINDS = [
  { key: 'strip', max: 1, name: new RegExp(`^self-studio-strip-${DATE}\\.png$`), is: isPng },
  { key: 'pose', max: 3, name: new RegExp(`^self-studio-pose-[1-3]-${DATE}\\.jpg$`), is: isJpeg },
  { key: 'mp4', max: 1, name: new RegExp(`^self-studio-video-${DATE}\\.mp4$`), is: isMp4 },
  { key: 'webm', max: 1, name: new RegExp(`^self-studio-video-${DATE}\\.webm$`), is: isWebm },
];

function isPng(d) {
  return d.length > 24 && d.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}
function isJpeg(d) {
  return d.length > 4 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff;
}
function isMp4(d) {
  return d.length > 12 && d.toString('latin1', 4, 8) === 'ftyp';
}
function isWebm(d) {
  return d.length > 4 && d.readUInt32BE(0) === 0x1a45dfa3;
}

export function isMemoriesZip(zip) {
  try {
    const end = zip.length - 22;
    if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt16LE(end + 20) !== 0) return false;
    const count = zip.readUInt16LE(end + 10);
    const centralStart = zip.readUInt32LE(end + 16);
    if (count < 1 || count > 5 || zip.readUInt16LE(end + 8) !== count) return false;
    if (centralStart + zip.readUInt32LE(end + 12) !== end) return false;

    const seen = {};
    const names = new Set();
    let local = 0;
    let central = centralStart;

    for (let i = 0; i < count; i++) {
      if (zip.readUInt32LE(local) !== 0x04034b50 || zip.readUInt32LE(central) !== 0x02014b50) return false;

      const nameLength = zip.readUInt16LE(local + 26);
      const size = zip.readUInt32LE(local + 18);
      const name = zip.toString('utf8', local + 30, local + 30 + nameLength);
      const dataStart = local + 30 + nameLength;
      const dataEnd = dataStart + size;

      // stored (not compressed), no extra fields, and both directories agree
      if (zip.readUInt16LE(local + 8) !== 0 || zip.readUInt32LE(local + 22) !== size) return false;
      if (zip.readUInt16LE(local + 28) !== 0 || dataEnd > centralStart) return false;
      if (zip.readUInt16LE(central + 10) !== 0 || zip.readUInt32LE(central + 20) !== size) return false;
      if (zip.readUInt32LE(central + 24) !== size || zip.readUInt16LE(central + 28) !== nameLength) return false;
      if (zip.readUInt16LE(central + 30) !== 0 || zip.readUInt16LE(central + 32) !== 0) return false;
      if (zip.readUInt32LE(central + 42) !== local) return false;
      if (zip.toString('utf8', central + 46, central + 46 + nameLength) !== name) return false;

      const kind = KINDS.find((k) => k.name.test(name));
      if (!kind || names.has(name) || !kind.is(zip.subarray(dataStart, dataEnd))) return false;
      names.add(name);
      seen[kind.key] = (seen[kind.key] || 0) + 1;
      if (seen[kind.key] > kind.max) return false;

      local = dataEnd;
      central += 46 + nameLength;
    }

    return local === centralStart && central === end && seen.strip === 1 && !(seen.mp4 && seen.webm);
  } catch {
    return false; // truncated or malformed
  }
}
