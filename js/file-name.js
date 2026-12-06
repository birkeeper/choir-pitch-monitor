// The name of a downloaded take.

const pad = (n) => String(n).padStart(2, '0');

/** take_YYMMDD_HH-MM-SS, in local time. */
export function defaultTakeName(date = new Date()) {
    const day = `${pad(date.getFullYear() % 100)}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
    return `take_${day}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

// A name that ends in one of these is taken to have an extension of its own, which is not wanted:
// the file is FLAC. Any other ending, as in "Mass in G. Take 2", is part of the name.
const AUDIO_ENDING = /\.(flac|wav|mp3|ogg|oga|opus|m4a|aac|aif|aiff|wma)$/i;

/**
 * What the user typed as a file name, without an extension and without what file systems reject
 * (the characters / \ : * ? " < > | and control characters), or `fallback` if nothing is left.
 */
export function cleanFileName(text, fallback) {
    const cleaned = String(text ?? '')
        .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '')
        .trim()
        .replace(AUDIO_ENDING, '')
        // A name of dots only, or that starts with dots, would hide the file or mean a directory.
        .replace(/^\.+/, '')
        .replace(/[. ]+$/, '')
        .trim();
    return cleaned.length > 0 ? cleaned : fallback;
}
