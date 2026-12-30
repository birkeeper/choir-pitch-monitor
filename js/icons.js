// Button icons (Bootstrap Icons), inlined so they work offline and follow the text colour.
// Same icons as Choir-practice-midi-player.

/**
 * @param size {number}
 * @returns {string}
 */
export function getPlaySvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="currentColor" viewBox="0 0 16 16">
        <path d="m11.596 8.697-6.363 3.692c-.54.313-1.233-.066-1.233-.697V4.308c0-.63.692-1.01 1.233-.696l6.363 3.692a.802.802 0 0 1 0 1.393z"></path>
    </svg>`;
}

/**
 * @param size {number}
 * @returns {string}
 */
export function getPauseSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="currentColor" viewBox="0 0 16 16">
        <path d="M5.5 3.5A1.5 1.5 0 0 1 7 5v6a1.5 1.5 0 0 1-3 0V5a1.5 1.5 0 0 1 1.5-1.5zm5 0A1.5 1.5 0 0 1 12 5v6a1.5 1.5 0 0 1-3 0V5a1.5 1.5 0 0 1 1.5-1.5z"></path>
    </svg>`;
}

/**
 * @param size {number}
 * @returns {string}
 */
export function getFileOpenSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="currentColor" viewBox="0 0 16 16">
        <path d="M1 3.5A1.5 1.5 0 0 1 2.5 2h2.764c.958 0 1.76.56 2.311 1.184C7.985 3.648 8.48 4 9 4h4.5A1.5 1.5 0 0 1 15 5.5v.64c.57.265.94.876.856 1.546l-.64 5.124A2.5 2.5 0 0 1 12.733 15H3.266a2.5 2.5 0 0 1-2.481-2.19l-.64-5.124A1.5 1.5 0 0 1 1 6.14zM2 6h12v-.5a.5.5 0 0 0-.5-.5H9c-.964 0-1.71-.629-2.174-1.154C6.374 3.334 5.82 3 5.264 3H2.5a.5.5 0 0 0-.5.5zm-.367 1a.5.5 0 0 0-.496.562l.64 5.124A1.5 1.5 0 0 0 3.266 14h9.468a1.5 1.5 0 0 0 1.489-1.314l.64-5.124A.5.5 0 0 0 14.367 7z"></path>
    </svg>`;
}

/**
 * @param size {number}
 * @returns {string}
 */
export function getRecordSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="currentColor" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="5"></circle>
    </svg>`;
}

export function getStopSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="currentColor" class="bi bi-stop-fill" viewBox="0 0 16 16">
  <path d="M5 3.5h6A1.5 1.5 0 0 1 12.5 5v6a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 11V5A1.5 1.5 0 0 1 5 3.5z"></path>
</svg>`;
}

export function getEmptyMicSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size * 0.8}" height="${size * 0.8}" fill="currentColor" class="bi bi-mic" viewBox="0 0 16 16">
  <path d="M3.5 6.5A.5.5 0 0 1 4 7v1a4 4 0 0 0 8 0V7a.5.5 0 0 1 1 0v1a5 5 0 0 1-4.5 4.975V15h3a.5.5 0 0 1 0 1h-7a.5.5 0 0 1 0-1h3v-2.025A5 5 0 0 1 3 8V7a.5.5 0 0 1 .5-.5"></path>
  <path d="M10 8a2 2 0 1 1-4 0V3a2 2 0 1 1 4 0zM8 0a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V3a3 3 0 0 0-3-3"></path>
</svg>`;
}

export function getMicSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size * 0.9}" height="${size * 0.9}" fill="currentColor" class="bi bi-mic-fill" viewBox="0 0 16 16">
  <path d="M5 3a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z"></path>
  <path d="M3.5 6.5A.5.5 0 0 1 4 7v1a4 4 0 0 0 8 0V7a.5.5 0 0 1 1 0v1a5 5 0 0 1-4.5 4.975V15h3a.5.5 0 0 1 0 1h-7a.5.5 0 0 1 0-1h3v-2.025A5 5 0 0 1 3 8V7a.5.5 0 0 1 .5-.5"></path>
</svg>`;
}

export function getDownloadSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="currentColor" class="bi bi-download" viewBox="0 0 16 16">
  <path d="M.5 9.9a.5.5 0 0 1 .5.5v2.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5a.5.5 0 0 1 1 0v2.5a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2v-2.5a.5.5 0 0 1 .5-.5z"></path>
  <path d="M7.646 11.854a.5.5 0 0 0 .708 0l3-3a.5.5 0 0 0-.708-.708L8.5 10.293V1.5a.5.5 0 0 0-1 0v8.793L5.354 8.146a.5.5 0 1 0-.708.708l3 3z"></path>
</svg>`;
}

/**
 * "Consult instructions for use" (ISO 15223-1, 5.4.3): an open book with an i.
 *
 * @param size {number}
 * @returns {string}
 */
export function getInstructionsSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 6C9.5 4 5.5 3.5 2 4.5v14c3.500-1 7.500-.5 10 1.5 2.500-2 6.500-2.500 10-1.500v-14c-3.500-1-7.500-.5-10 1.500zM12 6v14"></path>
        <path d="M17 10.500v5" stroke-width="2"></path>
        <circle cx="17" cy="7.800" r="1.300" fill="currentColor" stroke="none"></circle>
    </svg>`;
}

/**
 * Four arrows into the corners, pointing outwards.
 *
 * @param size {number}
 * @returns {string}
 */
export function getExpandSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 16 16">
        <path d="M6 6 2 2M2 5.5V2h3.5M10 6l4-4M10.5 2H14v3.5M6 10l-4 4M2 10.5V14h3.5M10 10l4 4M14 10.5V14h-3.5"></path>
    </svg>`;
}

/**
 * Four arrows from the corners, pointing inwards.
 *
 * @param size {number}
 * @returns {string}
 */
export function getShrinkSvg(size)
{
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 16 16">
        <path d="M1.5 1.5 6 6M2.5 6H6V2.5M14.5 1.5 10 6M13.5 6H10V2.5M1.5 14.5 6 10M2.5 10H6v3.5M14.5 14.5 10 10M13.5 10H10v3.5"></path>
    </svg>`;
}
