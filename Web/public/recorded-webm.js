// Streaming WebM can lack the metadata FFmpeg needs for duration and frame seeks.
(() => {
  const SEGMENT = 0x18538067;
  const INFO = 0x1549a966;
  const SCALE = 0x2ad7b1;
  const DURATION = 0x4489;
  const TRACKS = 0x1654ae6b;
  const TRACK_ENTRY = 0xae;
  const DEFAULT_DURATION = 0x23e383;
  const SEEK_HEAD = 0x114d9b74;
  const CUES = 0x1c53bb6b;

  function readVint(bytes, offset, isId = false) {
    let marker = 128;
    let width = 1;
    while (marker && !(bytes[offset] & marker)) { marker >>= 1; width++; }
    if (!marker || offset + width > bytes.length) throw new Error('Cabecera WebM incompleta.');
    let value = isId ? bytes[offset] : bytes[offset] & (marker - 1);
    let unknown = !isId && value === marker - 1;
    for (let index = 1; index < width; index++) {
      value = value * 256 + bytes[offset + index];
      unknown &&= bytes[offset + index] === 255;
    }
    if (!unknown && !Number.isSafeInteger(value)) throw new Error('Tamaño WebM fuera de rango.');
    return {width, value, unknown};
  }

  function readElement(bytes, offset, limit) {
    const id = readVint(bytes, offset, true);
    const sizeOffset = offset + id.width;
    const size = readVint(bytes, sizeOffset);
    const data = sizeOffset + size.width;
    const end = size.unknown ? limit : data + size.value;
    if (end > limit) throw new Error('Elemento WebM incompleto.');
    return {id: id.value, offset, sizeOffset, size, data, end};
  }

  function findElement(bytes, id, first, limit) {
    for (let offset = first; offset < limit;) {
      const element = readElement(bytes, offset, limit);
      if (element.id === id) return element;
      offset = element.end;
    }
    return null;
  }

  function encodeSize(size, minimumWidth) {
    let width = minimumWidth;
    while (size >= 2 ** (7 * width) - 1) width++;
    const result = new Uint8Array(width);
    for (let index = width - 1; index >= 0; index--) {
      result[index] = size % 256;
      size = Math.floor(size / 256);
    }
    result[0] |= 1 << (8 - width);
    return result;
  }

  function updatedElement(bytes, element, offset, end, parts) {
    const payload = new Blob([bytes.subarray(element.data, offset), ...parts, bytes.subarray(end, element.end)]);
    return new Blob([bytes.subarray(element.offset, element.sizeOffset), encodeSize(payload.size, element.size.width), payload]);
  }

  window.finalizeRecordedWebM = async (blob, milliseconds, framesPerSecond) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const segment = findElement(bytes, SEGMENT, 0, bytes.length);
    const info = segment && findElement(bytes, INFO, segment.data, segment.end);
    const tracks = segment && findElement(bytes, TRACKS, segment.data, segment.end);
    const video = tracks && findElement(bytes, TRACK_ENTRY, tracks.data, tracks.end);
    if (!info || info.size.unknown || !tracks || tracks.size.unknown || !video || video.size.unknown) {
      throw new Error('Faltan los metadatos WebM.');
    }
    const duration = findElement(bytes, DURATION, info.data, info.end);
    const rate = findElement(bytes, DEFAULT_DURATION, video.data, video.end);
    if (duration && rate) return blob;
    const replacements = [];
    if (!duration) {
      const scaleElement = findElement(bytes, SCALE, info.data, info.end);
      let scale = 1_000_000;
      if (scaleElement) {
        scale = 0;
        for (let offset = scaleElement.data; offset < scaleElement.end; offset++) scale = scale * 256 + bytes[offset];
      }
      if (!Number.isSafeInteger(scale) || scale < 1) throw new Error('Escala de tiempo WebM inválida.');
      const field = new Uint8Array(11);
      field.set([0x44, 0x89, 0x88]);
      new DataView(field.buffer).setFloat64(3, milliseconds * 1_000_000 / scale);
      replacements.push([info, updatedElement(bytes, info, info.end, info.end, [field])]);
    }
    if (!rate) {
      const field = new Uint8Array(8);
      field.set([0x23, 0xe3, 0x83, 0x84]);
      new DataView(field.buffer).setUint32(4, Math.round(1_000_000_000 / framesPerSecond));
      const track = updatedElement(bytes, video, video.end, video.end, [field]);
      replacements.push([tracks, updatedElement(bytes, tracks, video.offset, video.end, [track])]);
    }
    // Offsets in the optional index point into the original segment. Drop that
    // index so decoders can rebuild it from the unchanged clusters.
    for (const id of [SEEK_HEAD, CUES]) {
      const index = findElement(bytes, id, segment.data, segment.end);
      if (index) replacements.push([index, new Blob()]);
    }
    const parts = [];
    let offset = segment.data;
    for (const [element, replacement] of replacements.sort(([a], [b]) => a.offset - b.offset)) {
      parts.push(bytes.subarray(offset, element.offset), replacement);
      offset = element.end;
    }
    parts.push(bytes.subarray(offset, segment.end));
    const payload = new Blob(parts);
    const segmentSize = segment.size.unknown
      ? bytes.subarray(segment.sizeOffset, segment.data)
      : encodeSize(payload.size, segment.size.width);
    return new Blob([
      bytes.subarray(0, segment.sizeOffset), segmentSize, payload, bytes.subarray(segment.end)
    ], {type: 'video/webm'});
  };
})();
