// Lettura passiva. Formato e CRC_EXTRA da mavlink/c_library_v2:
// common/mavlink_msg_sys_status.h e standard/mavlink_msg_global_position_int.h.
const formats = new Map([
  [1, { size: 31, extra: 124 }],
  [33, { size: 28, extra: 104 }],
]);

function crc16(bytes, extra) {
  let crc = 0xffff;
  function add(byte) {
    const low = (crc ^ byte) & 255;
    const mixed = (low ^ (low << 4)) & 255;
    crc = (crc >>> 8) ^ (mixed << 8) ^ (mixed << 3) ^ (mixed >>> 4);
  }
  for (const byte of bytes) add(byte);
  add(extra);
  return crc;
}

function decode(id, bytes, size) {
  // MAVLink 2 omette gli zeri finali. Le estensioni SYS_STATUS non
  // modificano i campi base e sono già state incluse nel controllo CRC.
  const data = new DataView(new ArrayBuffer(size));
  new Uint8Array(data.buffer).set(bytes.subarray(0, size));
  if (id === 1) {
    const batteryLevel = data.getInt8(30);
    return batteryLevel >= 0 && batteryLevel <= 100 ? { batteryLevel } : null;
  }
  const latitude = data.getInt32(4, true) / 1e7;
  const longitude = data.getInt32(8, true) / 1e7;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const reading = {
    latitude, longitude,
    altitude: data.getInt32(16, true) / 1000, // metri rispetto a home
    speed: Math.hypot(data.getInt16(20, true), data.getInt16(22, true)) / 100,
  };
  const course = data.getUint16(26, true);
  if (course < 36000) reading.heading = course / 100;
  return reading;
}

export function mavlinkDecoder(systemId, onReading) {
  if (!Number.isInteger(systemId) || systemId < 1 || systemId > 255) {
    throw new Error('ID di sistema MAVLink non valido (1–255).');
  }
  let pending = new Uint8Array();
  return chunk => {
    const bytes = new Uint8Array(pending.length + chunk.length);
    bytes.set(pending);
    bytes.set(chunk, pending.length);
    let offset = 0;
    while (offset < bytes.length) {
      const v2 = bytes[offset] === 0xfd;
      if (!v2 && bytes[offset] !== 0xfe) { offset++; continue; }
      const header = v2 ? 10 : 6;
      if (bytes.length - offset < header) break;
      const frame = bytes.subarray(offset);
      const length = frame[1];
      const flags = v2 ? frame[2] : 0;
      const end = header + length;
      const total = end + 2 + (flags & 1 ? 13 : 0);
      if (frame.length < total) break;
      const id = v2 ? frame[7] | (frame[8] << 8) | (frame[9] << 16) : frame[5];
      const format = formats.get(id);
      // Niente chiavi nel browser: scartiamo frame firmati e flag sconosciuti.
      // Un candidato non valido fa avanzare di un byte: il campo length può
      // venire da rumore e non deve inghiottire un frame valido successivo.
      if (!format || flags || !length || (!v2 && length !== format.size)) {
        offset += 1;
        continue;
      }
      const crc = frame[end] | (frame[end + 1] << 8);
      if (crc !== crc16(frame.subarray(1, end), format.extra)) {
        offset += 1;
        continue;
      }
      if (frame[v2 ? 5 : 3] === systemId) {
        const reading = decode(id, frame.subarray(header, end), format.size);
        if (reading) onReading(reading);
      }
      offset += total;
    }
    pending = bytes.slice(offset);
  };
}

export async function connectMavlink({ baudRate = 57600, systemId = 1, onReading, onDisconnect, onError, signal }) {
  signal?.throwIfAborted();
  if (![57600, 115200].includes(baudRate)) throw new Error('Velocità seriale non supportata.');
  const parse = mavlinkDecoder(systemId, onReading);
  const serial = globalThis.navigator?.serial;
  if (!serial) throw new Error('Web Serial non disponibile in questo browser.');
  const port = await serial.requestPort();
  signal?.throwIfAborted();
  await port.open({ baudRate });
  let reader;
  try {
    signal?.throwIfAborted();
    reader = port.readable.getReader();
  } catch (err) {
    await port.close();
    throw err;
  }

  let stopped = false;
  async function listen() {
    try {
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        parse(value);
      }
    } catch (error) {
      if (!stopped) onError?.(error);
    } finally {
      stopped = true;
      signal?.removeEventListener('abort', disconnect);
      reader.releaseLock();
      try { await port.close(); } catch (error) { onError?.(error); }
      onDisconnect?.();
    }
  }

  const finished = listen();
  async function disconnect() {
    if (!stopped) {
      stopped = true;
      try { await reader.cancel(); } catch (error) { onError?.(error); }
    }
    await finished;
  }
  signal?.addEventListener('abort', disconnect, { once: true });
  return { name: 'MAVLink · SYS ' + systemId, disconnect };
}
