// A take on disk: the recorder (a worker writing a WAV file in the origin private file system) and
// the Take that stands for the finished file.
//
// The raw take is a 24-bit WAV and is never changed. Each loudness setting ('raw', 'loudness',
// 'claps'; see worker/take-gain.js) has its own derived files, made when they are first needed: a
// 16-bit WAV copy to play ('loudness', 'claps') and a 16-bit FLAC to download.

import '../worker/take-gain.js';

const { chooseGain } = globalThis.TakeGain;

// The files of this page's take all start with its prefix. Another tab of the app has its own, so two
// tabs cannot delete each other's recording.
const ID = (globalThis.crypto?.randomUUID?.() ?? String(Math.random()).slice(2)).slice(0, 8);
const PREFIX = `take-${ID}`;
const WAV = `${PREFIX}.wav`;
const STALE_MS = 24 * 3600 * 1000;

/** The loudness settings: the raw take, normalised, and normalised with the claps turned down. */
export const MODES = ['raw', 'loudness', 'claps'];

/** The file name of the 16-bit copy that is played for a mode. */
export function playbackFileName(mode) { return `${PREFIX}-${mode}.wav`; }

/** The file name of the FLAC download for a mode. */
export function flacFileName(mode) { return `${PREFIX}-${mode}.flac`; }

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

/** Delete this page's take files; with `keepRaw`, all but the raw recording. */
export async function removeTakeFiles({ keepRaw = false } = {}) {
    try {
        const directory = await root();
        const names = [];
        for await (const [name] of directory.entries()) {
            if (name.startsWith(PREFIX) && !(keepRaw && name === WAV)) { names.push(name); }
        }
        for (const name of names) { await directory.removeEntry(name).catch(() => {}); }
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

    /** @param {Int32Array} samples interleaved 24-bit values; the buffer is handed over */
    write(samples) { this.#worker.postMessage({ samples: samples.buffer }, [samples.buffer]); }

    /** Close the file up to here, so that it can be played. Returns its File, the frames and the levels. */
    async pause() {
        const { frames, levels } = await this.#request('PAUSE');
        return { file: await openTakeFile(WAV), frames, levels };
    }

    resume() { return this.#request('RESUME'); }

    /** End the take. Returns its File, the frames in it and its levels. */
    async finish() {
        const { frames, levels } = await this.#request('FINISH');
        this.#ended = true;
        this.#worker.terminate();
        return { file: await openTakeFile(WAV), frames, levels };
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
    /** The FLAC File of each mode, once made. */
    flacs = new Map();
    /** The 16-bit copy to play of each mode but 'raw', once made. */
    copies = new Map();

    /**
     * @param {File} file the raw 24-bit WAV file
     * @param {{rate:number, channels:number, frames:number, levels:{peak:number, voice:number}}} format
     *   frames at the device rate; levels linear, as measured by the recorder
     */
    constructor(file, { rate, channels, frames, levels }) {
        this.file = file;
        this.rate = rate;
        this.channels = channels;
        this.frames = frames;
        this.levels = levels ?? { peak: 0, voice: 0 };
    }

    get duration() { return this.frames / this.rate; }

    /** The linear gain of a mode. */
    gain(mode) { return mode === 'raw' ? 1 : chooseGain(this.levels, mode === 'claps'); }

    /** The bytes of a 16-bit copy of the take. */
    get copyBytes() { return 44 + this.frames * this.channels * 2; }

    /** Forget the copies to play of the modes other than `keep`, and delete their files. */
    async dropCopies(keep = null) {
        for (const mode of [...this.copies.keys()]) {
            if (mode === keep) { continue; }
            this.copies.delete(mode);
            const directory = await root().catch(() => null);
            await directory?.removeEntry(playbackFileName(mode)).catch(() => {});
        }
    }

    /** Delete everything made from the raw take (copies, FLACs): it is about to grow. */
    dropDerived() {
        this.copies.clear();
        this.flacs.clear();
        return removeTakeFiles({ keepRaw: true });
    }

    get info() {
        return {
            name: 'recording',
            bytes: this.file.size,
            decodedChannels: this.channels,
            decodedSampleRate: this.rate,
        };
    }

    /** The File the playback URL is of, while there is one. */
    playing = null;

    /** A URL for an <audio> element. Replaced by the next call. */
    playbackUrl(file = this.file) {
        this.#revoke();
        this.#url = URL.createObjectURL(file);
        this.playing = file;
        return this.#url;
    }

    #revoke() {
        if (this.#url) { URL.revokeObjectURL(this.#url); this.#url = null; }
        this.playing = null;
    }

    /** Let go of the playback URL (the file stays). */
    release() { this.#revoke(); }

    /** Let go of the URL and delete the files. */
    dispose() {
        this.#revoke();
        return removeTakeFiles();
    }
}
