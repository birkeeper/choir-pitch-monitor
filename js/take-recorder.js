// A take on disk: the recorder (a worker writing a WAV file in the origin private file system) and
// the Take that stands for the finished file.

// The files of this page's take. Another tab of the app has its own, so two tabs cannot delete each
// other's recording.
const ID = (globalThis.crypto?.randomUUID?.() ?? String(Math.random()).slice(2)).slice(0, 8);
const WAV = `take-${ID}.wav`;
const FLAC = `take-${ID}.flac`;
const STALE_MS = 24 * 3600 * 1000;

async function root() { return navigator.storage.getDirectory(); }

/** The File of a take file, or null if there is none. */
export async function openTakeFile(name) {
    try {
        const handle = await (await root()).getFileHandle(name);
        return await handle.getFile();
    } catch {
        return null;
    }
}

/** Delete this page's take files. */
export async function removeTakeFiles() {
    try {
        const directory = await root();
        await directory.removeEntry(WAV).catch(() => {});
        await directory.removeEntry(FLAC).catch(() => {});
    } catch {
        // no file system: nothing to remove
    }
}

/** Delete the files of takes that were left behind by a page that crashed, more than a day ago. */
export async function removeStaleTakeFiles() {
    try {
        const directory = await root();
        for await (const [name, handle] of directory.entries()) {
            if (!name.startsWith('take-') || handle.kind !== 'file') { continue; }
            const file = await handle.getFile();
            if (Date.now() - file.lastModified > STALE_MS) { await directory.removeEntry(name).catch(() => {}); }
        }
    } catch {
        // cannot be listed: leave them
    }
}

export const TAKE_WAV = WAV;
export const TAKE_FLAC = FLAC;

export class TakeRecorder {
    #worker = new Worker(new URL('../worker/recorder-worker.js', import.meta.url), { type: 'module' });
    #pending = new Map();
    #next = 1;
    #ended = false;

    /** Called with a message when writing to disk fails. */
    onError = null;

    constructor() {
        this.#worker.onmessage = (event) => {
            const data = event.data;
            if (data.type === 'WRITE_ERROR') { this.onError?.(data.message); return; }
            const request = this.#pending.get(data.id);
            if (!request) { return; }
            this.#pending.delete(data.id);
            if (data.error) { request.reject(new Error(data.error)); } else { request.resolve(data); }
        };
        this.#worker.onerror = (event) => this.onError?.(event.message || 'the recorder failed');
    }

    #request(type, data = {}) {
        return new Promise((resolve, reject) => {
            const id = this.#next++;
            this.#pending.set(id, { resolve, reject });
            this.#worker.postMessage({ id, type, ...data });
        });
    }

    /** Begin a new take, replacing the file of the last. */
    start({ rate, channels }) { return this.#request('START', { rate, channels, name: WAV }); }

    /** @param {Int16Array} samples interleaved; the buffer is handed over */
    write(samples) { this.#worker.postMessage({ samples: samples.buffer }, [samples.buffer]); }

    /** Close the file up to here, so that it can be played. Returns its File and the frames in it. */
    async pause() {
        const { frames } = await this.#request('PAUSE');
        return { file: await openTakeFile(WAV), frames };
    }

    resume() { return this.#request('RESUME'); }

    /** End the take. Returns its File and the frames in it. */
    async finish() {
        const { frames } = await this.#request('FINISH');
        this.#ended = true;
        this.#worker.terminate();
        return { file: await openTakeFile(WAV), frames };
    }

    async discard() {
        if (!this.#ended) { await this.#request('DISCARD').catch(() => {}); }
        this.#ended = true;
        this.#worker.terminate();
    }
}

/** A finished (or paused) take: its WAV file, ready to play, and what is known about it. */
export class Take {
    #url = null;
    /** True once the user has downloaded it. */
    downloaded = false;
    /** The FLAC File, once made. */
    flac = null;

    /**
     * @param {File} file the WAV file
     * @param {{rate:number, channels:number, frames:number}} format frames at the device rate
     */
    constructor(file, { rate, channels, frames }) {
        this.file = file;
        this.rate = rate;
        this.channels = channels;
        this.frames = frames;
    }

    get duration() { return this.frames / this.rate; }

    get info() {
        return {
            name: 'recording',
            bytes: this.file.size,
            decodedChannels: this.channels,
            decodedSampleRate: this.rate,
        };
    }

    /** A URL for an <audio> element. Replaced by the next call. */
    playbackUrl(file = this.file) {
        this.#revoke();
        this.#url = URL.createObjectURL(file);
        return this.#url;
    }

    #revoke() {
        if (this.#url) { URL.revokeObjectURL(this.#url); this.#url = null; }
    }

    /** Let go of the playback URL (the file stays). */
    release() { this.#revoke(); }

    /** Let go of the URL and delete the files. */
    dispose() {
        this.#revoke();
        return removeTakeFiles();
    }
}
