// Le API del browser mostrano il selettore soltanto da un gesto dell'utente.
// Qui si ricevono solo misure. L'identità sulla piattaforma è scelta dalla UI.
const bleProfiles = new Map([
  ['temperature', [0x181a, 0x2a6e]],
  ['battery', [0x180f, 0x2a19]],
  ['uart', ['6e400001-b5a3-f393-e0a9-e50e24dcca9e', '6e400003-b5a3-f393-e0a9-e50e24dcca9e']],
]);

export function supportFor(profile) {
  if (!globalThis.isSecureContext) return false;
  const nav = globalThis.navigator;
  return profile === 'serial'
    ? typeof nav?.serial?.requestPort === 'function'
    : bleProfiles.has(profile) && typeof nav?.bluetooth?.requestDevice === 'function';
}

// Accumulo in byte per preservare caratteri UTF-8 spezzati tra due letture.
// Dopo un overflow scarta il resto della riga, anche se sembra JSON valido.
function jsonReceiver(emit, fail) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const buffer = new Uint8Array(4096);
  let length = 0;
  let discard = false;
  function flush() {
    const bytes = buffer.subarray(0, length);
    length = 0;
    if (discard) {
      discard = false;
      return;
    }
    let data;
    try {
      const text = decoder.decode(bytes).trim();
      if (!text) return;
      data = JSON.parse(text);
    } catch {
      fail(new Error('Lettura JSON o UTF-8 non valida.'));
      return;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      fail(new Error('È richiesto un oggetto JSON.'));
      return;
    }
    emit(data);
  }
  return (bytes, notification = false) => {
    for (const byte of bytes) {
      if (byte === 10) flush();
      else if (!discard && length === buffer.length) {
        discard = true;
        fail(new Error('Lettura oltre il limite di 4096 byte.'));
      } else if (!discard) buffer[length++] = byte;
    }
    // Su BLE anche un singolo oggetto completo senza LF è una lettura.
    if (notification && length && !discard) {
      let end = length - 1;
      while (end >= 0 && [32, 13, 9].includes(buffer[end])) end--;
      if (buffer[end] === 125) {
        try {
          JSON.parse(decoder.decode(buffer.subarray(0, length)));
        } catch {
          return; // potrebbe terminare qui solo un oggetto annidato
        }
        flush();
      }
    }
    // Un overflow BLE senza LF riguarda solo questa notifica: la successiva
    // deve poter ripartire da zero invece di restare in scarto per sempre.
    if (notification && discard) {
      discard = false;
      length = 0;
    }
  };
}

async function serialConnection(session) {
  const port = await navigator.serial.requestPort();
  session.checkActive();
  await port.open({ baudRate: 115200 });
  let reader;
  const disconnected = () => session.close();
  session.release = async () => {
    port.removeEventListener('disconnect', disconnected);
    try {
      if (reader) await reader.cancel();
    } finally {
      reader?.releaseLock();
      await port.close();
    }
  };
  session.checkActive();
  port.addEventListener('disconnect', disconnected);
  reader = port.readable.getReader();
  const receive = jsonReceiver(session.emit, session.fail);
  async function pump() {
    try {
      while (!session.closed) {
        const { done, value } = await reader.read();
        if (done) break;
        receive(value);
      }
    } catch (error) {
      session.fail(error);
    } finally {
      await session.close();
    }
  }
  void pump();
  return 'USB / Seriale';
}

async function bluetoothConnection(profile, session) {
  const [serviceId, characteristicId] = bleProfiles.get(profile);
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [serviceId] }] });
  session.checkActive();
  const receive = jsonReceiver(session.emit, session.fail);
  let characteristic, timer;
  function decode(view) {
    if (profile === 'uart') {
      receive(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), true);
    } else if (profile === 'temperature' && view.byteLength === 2 && view.getInt16(0, true) >= -27315) {
      session.emit({ temperature: view.getInt16(0, true) / 100 });
    } else if (profile === 'battery' && view.byteLength === 1 && view.getUint8(0) <= 100) {
      session.emit({ batteryLevel: view.getUint8(0) });
    } else {
      session.fail(new Error('Misura Bluetooth non valida.'));
    }
  }
  const changed = event => decode(event.target.value);
  const disconnected = () => session.close();
  session.release = async () => {
    clearInterval(timer);
    device.removeEventListener('gattserverdisconnected', disconnected);
    characteristic?.removeEventListener('characteristicvaluechanged', changed);
    if (device.gatt?.connected) device.gatt.disconnect();
  };
  device.addEventListener('gattserverdisconnected', disconnected);
  const server = await device.gatt.connect();
  session.checkActive();
  const service = await server.getPrimaryService(serviceId);
  session.checkActive();
  characteristic = await service.getCharacteristic(characteristicId);
  session.checkActive();
  const { read, notify, indicate } = characteristic.properties;
  const readable = read && profile !== 'uart';
  if (readable) decode(await characteristic.readValue());
  session.checkActive();
  if (notify || indicate) {
    characteristic.addEventListener('characteristicvaluechanged', changed);
    await characteristic.startNotifications();
  } else if (readable) {
    let busy = false;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        decode(await characteristic.readValue());
      } catch (error) {
        session.fail(error);
        await session.close();
      } finally {
        busy = false;
      }
    }, 10000);
  } else {
    throw new Error('Il dispositivo non offre letture o notifiche compatibili.');
  }
  return device.name || 'Bluetooth LE';
}

export async function connectDevice({ profile, onReading, onDisconnect, onError, signal }) {
  signal?.throwIfAborted();
  if (!supportFor(profile)) throw new Error('Connessione non disponibile in questo browser o contesto.');
  let closing;
  const session = {
    closed: false,
    // Il selettore nativo e GATT non accettano AbortSignal. Controlla dopo
    // ogni attesa prima di avviare un'altra operazione sul dispositivo.
    checkActive() {
      signal?.throwIfAborted();
      if (session.closed) throw new Error('Dispositivo disconnesso.');
    },
    emit(data) {
      if (session.closed || signal?.aborted) return;
      try {
        Promise.resolve(onReading(data)).catch(session.fail);
      } catch (error) {
        session.fail(error);
      }
    },
    fail(error) {
      if (!session.closed) onError?.(error);
    },
    close() {
      if (!closing) {
        session.closed = true;
        signal?.removeEventListener('abort', session.close);
        closing = Promise.resolve().then(() => session.release?.())
          .catch(error => onError?.(error)).finally(() => onDisconnect?.());
      }
      return closing;
    },
  };
  try {
    const name = profile === 'serial'
      ? await serialConnection(session)
      : await bluetoothConnection(profile, session);
    session.checkActive();
    signal?.addEventListener('abort', session.close, { once: true });
    return { name, disconnect: session.close };
  } catch (error) {
    if (session.release) await session.close();
    throw error;
  }
}
