// Writes a take to a WAV file in the origin private file system, as it is recorded.
//
// The file lives on disk, not in memory, so a take of half an hour (hundreds of megabytes) costs the
// page nothing. The audio is 16-bit integer at the rate the microphone delivered, interleaved. The
// header is written first with sizes of zero and patched at every pause and at the end, when the file
// is closed so that the page can read it (playback, FLAC); a resume reopens it and carries on at the
// end.
//
// Requests have an id and are answered {id, ok:true, ...} or {id, error}. Audio blocks are messages
// without an id; a failed write is reported unasked as {type:'WRITE_ERROR'}.

let fileName = '';
let directory = null;
let fileHandle = null;
let handle = null;        // the sync access handle, while open
let offset = 0;           // bytes written, header included
let rate = 0;
let channels = 0;
let failed = false;

function header(dataBytes) {
    const bytes = new ArrayBuffer(44);
    const view = new DataView(bytes);
    const text = (at, string) => { for (let i = 0; i < string.length; i++) { view.setUint8(at + i, string.charCodeAt(i)); } };
    text(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);                    // size of the fmt chunk
    view.setUint16(20, 1, true);                     // PCM
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * 2, true);   // bytes per second
    view.setUint16(32, channels * 2, true);          // bytes per frame
    view.setUint16(34, 16, true);                    // bits per sample
    text(36, 'data');
    view.setUint32(40, dataBytes, true);
    return new Uint8Array(bytes);
}

/** Make the file a valid WAV of what has been written so far, and let go of it. */
function close() {
    if (!handle) { return; }
    handle.write(header(offset - 44), { at: 0 });
    handle.flush();
    handle.close();
    handle = null;
}

async function request(type, data) {
    switch (type) {
        case 'START': {
            fileName = data.name;
            rate = data.rate;
            channels = data.channels;
            failed = false;
            directory = await navigator.storage.getDirectory();
            await directory.removeEntry(fileName).catch(() => {});
            fileHandle = await directory.getFileHandle(fileName, { create: true });
            handle = await fileHandle.createSyncAccessHandle();
            handle.truncate(0);
            handle.write(header(0), { at: 0 });
            offset = 44;
            return {};
        }
        case 'PAUSE':
        case 'FINISH':
            close();
            return { bytes: offset, frames: (offset - 44) / (2 * channels) };
        case 'RESUME':
            if (!handle) { handle = await fileHandle.createSyncAccessHandle(); }
            return {};
        case 'DISCARD':
            close();
            await directory?.removeEntry(fileName).catch(() => {});
            return {};
        default:
            throw new Error(`unknown request ${type}`);
    }
}

self.onmessage = async (event) => {
    const { id, type } = event.data;
    if (id === undefined) {
        // An audio block.
        if (!handle || failed) { return; }
        try {
            const bytes = new Uint8Array(event.data.samples);
            const written = handle.write(bytes, { at: offset });
            if (written !== bytes.length) { throw new Error('the disk is full'); }
            offset += written;
        } catch (error) {
            failed = true;
            self.postMessage({ type: 'WRITE_ERROR', message: error.message || String(error) });
        }
        return;
    }
    try {
        self.postMessage({ id, ok: true, ...(await request(type, event.data)) });
    } catch (error) {
        self.postMessage({ id, error: error.message || String(error) });
    }
};
