// @vitest-environment jsdom
/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

// jsdom: the cockpit-shared barrel also exports PatternFly components whose
// CSS side-effect imports only resolve through the browser-condition build.

import { parseConfig, serializeConfig } from './env';
import { validateConfig, validateField } from './validation';
import { describe, expect, test } from 'vitest';

import { CONF_PARAMS } from './conf';

const VALID_TYPES = ['boolean', 'string', 'number', 'enum', 'path', 'url'];
const ENTRIES = Object.entries(CONF_PARAMS);

const regexFor = (key: string): RegExp => {
    const re = CONF_PARAMS[key]?.validation;
    if (!re)
        throw new Error(`${key} has no validation regex`);
    return re;
};

describe('CONF_PARAMS definitions', () => {
    test.each(ENTRIES)('%s has a description, a valid type and a string default', (_key, def) => {
        expect(typeof def.description).toBe('string');
        expect(def.description.trim()).not.toBe('');
        expect(VALID_TYPES).toContain(def.type);
        expect(typeof def.defaultValue).toBe('string');
    });

    test.each(ENTRIES.filter(([, d]) => d.validation && d.defaultValue !== ''))(
        '%s default passes its own validation',
        (_key, def) => {
            expect(def.validation?.test(def.defaultValue)).toBe(true);
        });

    test.each(ENTRIES.filter(([, d]) => d.type === 'number' && d.range && d.defaultValue !== ''))(
        '%s default lies inside its range',
        (_key, def) => {
            const [min, max] = def.range ?? [0, 0];
            const n = Number(def.defaultValue);
            expect(n).toBeGreaterThanOrEqual(min);
            expect(n).toBeLessThanOrEqual(max);
        });

    test.each(ENTRIES.filter(([, d]) => d.type === 'boolean'))(
        '%s boolean default is true/false',
        (_key, def) => {
            expect(['true', 'false']).toContain(def.defaultValue);
        });

    test('every number and boolean entry carries a validation regex', () => {
        for (const [key, def] of ENTRIES) {
            if (def.type === 'number' || def.type === 'boolean' || def.type === 'path' || def.type === 'url')
                expect(def.validation, key).toBeInstanceOf(RegExp);
        }
    });

    test('COT_URL is the only required key', () => {
        const required = ENTRIES.filter(([, d]) => d.required === true).map(([k]) => k);
        expect(required).toEqual(['COT_URL']);
    });
});

describe('validation regexes', () => {
    const cases: [string[], string[], string[]][] = [
        [
            ['COT_URL'],
            [
                'udp+wo://239.2.3.1:6969',
                'tls://takserver:8089',
                'tcp://h:1',
                'file:///tmp/x',
                'udp://239.2.3.1:6969',
                'tcp+wo://10.0.0.1:8087',
                'udp+broadcast://255.255.255.255:6969',
                'http://example.com/cot',
                'https://example.com/cot',
                'log://stdout',
            ],
            [
                'http://exa mple.com',
                'tcp://h:1 ',
                'ftp://x',
                'takserver:8089',
                'takserver',
                'tls://',
                '',
            ],
        ],
        [
            ['COCKPIT_URL'],
            ['http://pi.local:9090', 'https://10.0.0.5:9090/lincot'],
            ['', 'ftp://pi.local', 'tcp://pi.local:9090', 'pi.local:9090', 'https://pi local', 'https://'],
        ],
        [
            ['STATIC_LAT', 'STATIC_LON', 'STATIC_HAE'],
            ['-12.5', '45', '0', '-0.000001', '123.456'],
            ['1e5', '12.', '.5', 'abc', '+12', '1,5', '', ' 12', '--1'],
        ],
        [
            ['POLL_INTERVAL', 'COT_STALE', 'TAK_PROTO'],
            ['0', '1', '61', '86400'],
            ['-1', '1.5', '1e3', 'abc', '', ' 1', '0x10'],
        ],
        [
            ['COT_TYPE'],
            ['a-f-G-E-S', 'a-f-G_U.C', 'b-m-p-s-p-loc', ''],
            ['a f G', 'a-f-G;rm', 'a/f', 'a-f-G\n'],
        ],
        [
            ['DEBUG', 'PYTAK_TLS_DONT_VERIFY', 'PYTAK_TLS_DONT_CHECK_HOSTNAME'],
            ['true', 'false', 'TRUE', 'False', 'yes', 'No', 'YES', '1', '0'],
            ['', 'y', 'n', 'on', 'off', '2', 'truee', ' true'],
        ],
        [
            ['PREF_PACKAGE', 'PYTAK_TLS_CLIENT_CERT', 'PYTAK_TLS_CLIENT_KEY', 'PYTAK_TLS_CLIENT_CAFILE'],
            ['', '/etc/lincot/pref.zip', '/etc/ssl/certs/client-cert.pem', '/opt/tak/my_ca.p12'],
            ['foo/bar', 'pref.zip', './pref.zip', '/etc/my certs/a.pem', '/etc/a.pem ', '~/a.pem'],
        ],
    ];

    for (const [keys, accept, reject] of cases) {
        for (const key of keys) {
            describe(key, () => {
                test.each(accept)(`accepts %j`, value => {
                    expect(regexFor(key).test(value)).toBe(true);
                });
                test.each(reject)(`rejects %j`, value => {
                    expect(regexFor(key).test(value)).toBe(false);
                });
            });
        }
    }

    test('COCKPIT_URL is optional, so an empty value is allowed although the regex rejects it', () => {
        const def = CONF_PARAMS.COCKPIT_URL;
        expect(def?.required).toBe(false);
        expect(def?.defaultValue).toBe('');
        expect(def?.validation?.test('')).toBe(false);
    });

    test('POLL_INTERVAL range is enforced separately from its digits-only regex', () => {
        const def = CONF_PARAMS.POLL_INTERVAL;
        expect(def?.range).toEqual([1, 86400]);
        expect(def?.validation?.test('0')).toBe(true);
    });
});

describe('/etc/default/lincot round trip', () => {
    const SAMPLE = [
        '# Configuration for LINCOT',
        '# See https://github.com/snstac/lincot',
        '',
        'COT_URL=tls://takserver:8089',
        'export CALLSIGN=Rover-1',
        'POLL_INTERVAL=30',
        '# Fixed position',
        'STATIC_LAT=-12.5',
        'STATIC_LON=45',
        'REMARKS_EXTRA="Vehicle 7 - north gate"',
        'GPS_INFO_CMD="gpspipe --json -n 5"',
        'DEBUG=true',
        'PYTAK_TLS_CLIENT_CERT=/etc/lincot/client.pem',
        'SOME_UNKNOWN_SETTING=keep me',
        '#COT_STALE=120',
        '',
    ].join('\n');

    test('parses known keys, stripping quotes and the export prefix', () => {
        const { form } = parseConfig(SAMPLE);

        expect(form).toMatchObject({
            COT_URL: 'tls://takserver:8089',
            CALLSIGN: 'Rover-1',
            POLL_INTERVAL: '30',
            STATIC_LAT: '-12.5',
            STATIC_LON: '45',
            REMARKS_EXTRA: 'Vehicle 7 - north gate',
            GPS_INFO_CMD: 'gpspipe --json -n 5',
            DEBUG: 'true',
            PYTAK_TLS_CLIENT_CERT: '/etc/lincot/client.pem',
        });
        expect(validateConfig(form)).toEqual({});
        expect(form).not.toHaveProperty('SOME_UNKNOWN_SETTING');
        expect(form.COT_STALE).toBe('3600');
    });

    test('serializing the unmodified form reproduces the file byte for byte', () => {
        const config = parseConfig(SAMPLE);
        expect(serializeConfig(config, config.form)).toBe(SAMPLE);
    });

    test('editing only touches the effective assignment, including with CRLF and inline comments', () => {
        const text = "# keep\r\nCALLSIGN=earlier\r\n  export  CALLSIGN = 'A # B'  # note\r\n" +
            'DEBUG=YES\r\nCOT_URL=tls://tak:8089\r\nUNKNOWN="x=y"\r\nconstructor=other\r\n\r\n';
        const config = parseConfig(text);
        expect(config.form).toMatchObject({ CALLSIGN: 'A # B', DEBUG: 'true' });
        expect(serializeConfig(config, config.form)).toBe(text);
        expect(serializeConfig(config, { ...config.form, CALLSIGN: 'Rover' })).toBe(text.replace('A # B', 'Rover'));
        const added = serializeConfig(config, { ...config.form, COT_UID: 'new' });
        expect(added).toBe(text + '\r\n# Added by Cockpit LINCOT\r\nCOT_UID=new\r\n');
    });

    test('spaces, escapes, dollar signs, backticks and quotes survive repeated edits', () => {
        const config = parseConfig("REMARKS_EXTRA='old'\nCALLSIGN=\"a\\qb\"\nCOT_UID=ab\\ cd # note");
        expect(config.form).toMatchObject({ CALLSIGN: 'a\\qb', COT_UID: 'ab cd' });
        const value = " John's \"a=b\" $HOME \x60test\x60 # " + '\\';
        const out = serializeConfig(config, { ...config.form, REMARKS_EXTRA: value, CALLSIGN: 'new', COT_UID: 'id' });
        expect(out).toContain('CALLSIGN="new"\nCOT_UID=id # note\n');
        const next = parseConfig(out);
        expect(next.form.REMARKS_EXTRA).toBe(value);
        expect(serializeConfig(next, next.form)).toBe(out);
    });

    test('escaped trailing spaces are data, not padding', () => {
        const config = parseConfig('CALLSIGN=Rover\\   # original\n');
        expect(config.form.CALLSIGN).toBe('Rover ');
        expect(serializeConfig(config, { ...config.form, CALLSIGN: 'New' })).toContain('CALLSIGN=New  # original\n');
    });

    test('an empty file only gets the required COT_URL appended', () => {
        const config = parseConfig('');
        expect(serializeConfig(config, config.form)).toBe('# Added by Cockpit LINCOT\nCOT_URL=udp+wo://239.2.3.1:6969\n');
    });

    test.each(['CALLSIGN="foo', "FOO='bar\nCALLSIGN=bad", 'A=\\\nDEBUG=true', 'CALLSIGN="x"junk', 'a\rb', 'a\0b'])(
        'refuses ambiguous input %j', text => expect(() => parseConfig(text)).toThrow(/line 1/)
    );

    test.each(['\0', '\n', '\r'])('rejects embedded %j even when bypassing the form', c => {
        const config = parseConfig('');
        const CALLSIGN = 'a' + c + 'COT_STALE=1';
        expect(validateField('CALLSIGN', CALLSIGN)).toBeTruthy();
        expect(() => serializeConfig(config, { ...config.form, CALLSIGN })).toThrow(/single-line/);
    });
});

describe('LINCOT field validation', () => {
    const cases: [string, string[], string[]][] = [
        ['GPS_INFO_CMD', [
            'gpspipe --json -n 12', 'gpspipe -n 5 -w localhost', '/usr/bin/gpspipe -w -n5 10.0.0.2:2947',
            'gpspipe -w receiver.local:2947:/dev/ttyUSB0', 'gpspipe --json [::1]:2947',
        ], [
            '', ' ', 'gpspipe', 'gpspipe -w -n', 'gpspipe -n 0 -w', 'gpspipe -n -1 -w', 'gpspipe --json -n 1.2',
            'gpspipe --json -o /tmp/out', 'gpspipe -w -w', 'gpspipe -w h:0', 'gpspipe -w h:65536',
            'gpspipe -w h:bad', 'gpspipe -w 999.0.0.1', 'gpspipe -w h:2947:/dev/../tmp',
            'gpspipe -w a b', 'gpspipe -w --help', 'gpspipe -w; echo', 'gpspipe -w $(id)',
            'gpspipe -w | cat', 'gpspipe -w > out', 'sh -c gpspipe', '/tmp/gpspipe --json',
        ]],
        ['COT_URL', [
            'udp+wo://239.2.3.1:6969', 'udp+broadcast://255.255.255.255:6969', 'tcp+wo://host:1',
            'tls://[2001:db8::1]:65535', 'https://host/cot?q=1', 'file:///tmp/test', 'log://stdout',
        ], [
            '', 'udp://:1', 'tcp://host', 'tls://h:', 'tcp://h:0', 'tcp://h:65536', 'udp://h:abc',
            'tcp://user@host:3', 'tcp://a..b:1', 'tls://[::z]:8089', 'udp://[:::]:1', 'udp://1.2.3.256:1',
            'tcp://host:3/path', 'file://host/path', 'log://', 'https:///path', 'tcp://foo:1://bar',
        ]],
        ['COT_STALE', ['1', '3600', '86400', '2147483647'], ['0', '-1', '1.5', '1e2', '2147483648']],
        ['GPS_INFO_TIMEOUT', ['0.001', '15'], ['0', '0.0001', '1e2']],
        ['STATIC_LAT', ['-90', '90'], ['-90.01', '91']],
        ['STATIC_LON', ['-180', '180'], ['180.1', '-181']],
        ['STATIC_HAE', ['-0.5'], ['9'.repeat(310)]],
        ['PYTAK_TLS_CLIENT_KEY', ['/etc/key.pem'], ['/etc/../key.pem']],
    ];
    for (const [key, valid, invalid] of cases) {
        describe(key, () => {
            test.each(valid)('accepts %j', value => expect(validateField(key, value)).toBe(''));
            test.each(invalid)('rejects %j', value => expect(validateField(key, value)).toBeTruthy());
        });
    }

    test('GPSd is the fallback only when neither coordinate is set', () => {
        const { form } = parseConfig('');
        expect(validateConfig(form)).toEqual({});
        expect(validateConfig({ ...form, STATIC_LON: '0' })).toHaveProperty('STATIC_LAT');
        expect(validateConfig({ ...form, STATIC_LAT: '0' })).toHaveProperty('STATIC_LON');
        expect(validateConfig({ ...form, STATIC_LAT: '0', STATIC_LON: '0' })).toEqual({});
    });
});
