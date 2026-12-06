// node tests/file-name.test.mjs
import { defaultTakeName, cleanFileName } from '../js/file-name.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}
const same = (input, expected) => {
    const got = cleanFileName(input, 'FALLBACK');
    check(`${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, got === expected, got);
};

check('default name', defaultTakeName(new Date(2026, 11, 6, 18, 5, 9)) === 'take_261206_18-05-09', defaultTakeName(new Date(2026, 11, 6, 18, 5, 9)));
check('default name, single digits', defaultTakeName(new Date(2031, 0, 2, 3, 4, 5)) === 'take_310102_03-04-05');
check('default name pattern', /^take_\d{6}_\d{2}-\d{2}-\d{2}$/.test(defaultTakeName()));

same('my take', 'my take');
same('  my take  ', 'my take');
same('Mass in G. Take 2', 'Mass in G. Take 2');
same('rehearsal.flac', 'rehearsal');
same('rehearsal.FLAC', 'rehearsal');
same('rehearsal.wav', 'rehearsal');
same('v1.2', 'v1.2');
same('a/b\\c:d*e?f"g<h>i|j', 'abcdefghij');
same('tab\there\nnewline', 'tabherenewline');
same('..hidden', 'hidden');
same('name...', 'name');
same('name. ', 'name');
same('', 'FALLBACK');
same('   ', 'FALLBACK');
same('.flac', 'FALLBACK');
same('///', 'FALLBACK');
same('...', 'FALLBACK');
same('Sopraan – mei éè', 'Sopraan – mei éè');
same(null, 'FALLBACK');

process.exit(failures ? 1 : 0);
