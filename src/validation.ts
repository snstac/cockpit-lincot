import cockpit from 'cockpit';
import { CONF_PARAMS } from './conf';

const _ = cockpit.gettext;

function validHost(host: string): boolean {
    if (host.startsWith('[')) {
        try {
            return new URL('http://' + host).hostname.startsWith('[');
        } catch {
            return false;
        }
    }
    if (/^[\d.]+$/.test(host)) {
        const parts = host.split('.');
        return parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
    }
    return host.length <= 253 && host.split('.').every(p => /^[\da-z](?:[\da-z-]{0,61}[\da-z])?$/i.test(p));
}

function validPort(port: string): boolean {
    return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535;
}

// The scheme allowlist lives in CONF_PARAMS. Do not let URL() silently
// normalize a missing authority, credential, malformed IP or empty port.
function validDestination(value: string): boolean {
    const scheme = value.slice(0, value.indexOf(':'));
    const rest = value.slice(scheme.length + 3);
    if (scheme === 'file')
        return /^\/[^/][^?#\\]*$/.test(rest);
    if (scheme === 'log')
        return /^(stdout|stderr)$/.test(rest);
    const web = scheme === 'http' || scheme === 'https';
    const endpoint = rest.match(/^(\[[\da-f:.]+\]|[^:/?#]+)(?::(\d+))?([/?#].*)?$/i);
    if (!endpoint || !validHost(endpoint[1]) || (!web && endpoint[3]))
        return false;
    return endpoint[2] ? validPort(endpoint[2]) : web;
}

// LINCOT passes GPS_INFO_CMD to a shell. Accept a small argv grammar,
// not arbitrary executables, expansions, redirections or output files.
function validGpspipe(value: string): boolean {
    const args = value.split(/ +/).slice(1);
    let json = false;
    let count = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (!json && (arg === '--json' || arg === '-w')) {
            json = true;
        } else if (!count && (arg === '-n' || /^-n\d+$/.test(arg))) {
            const n = arg === '-n' ? args[++i] : arg.slice(2);
            if (!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > 2147483647)
                return false;
            count = true;
        } else {
            const target = arg.match(/^(\[[\da-f:.]+\]|[\w.-]+)(?::(\d+)(?::(\/[\w./-]+))?)?$/i);
            if (i !== args.length - 1 || !target || !validHost(target[1]) ||
                (target[2] && !validPort(target[2])) || target[3]?.split('/').includes('..'))
                return false;
        }
    }
    return json;
}

export function validateField(key: string, value: string): string {
    const def = CONF_PARAMS[key];
    if (value === '' && !def.required && key !== 'GPS_INFO_CMD')
        return '';
    if (/[\r\n\0]/.test(value) || (def.validation && !def.validation.test(value)) ||
        (def.type === 'number' && !Number.isFinite(Number(value))) ||
        (def.type === 'url' && !validDestination(value)) ||
        (key === 'GPS_INFO_CMD' && !validGpspipe(value)) ||
        (def.type === 'path' && value.split('/').includes('..')))
        return _('Invalid value');
    if (def.range && (Number(value) < def.range[0] || Number(value) > def.range[1]))
        return _('Value must be between ') + def.range[0] + ' and ' + def.range[1];
    if (def.type === 'enum' && def.options && !def.options.includes(value))
        return _('Invalid option');
    return '';
}

export function validateConfig(form: Record<string, string>): Record<string, string> {
    const errors: Record<string, string> = {};
    for (const key of Object.keys(CONF_PARAMS)) {
        const error = validateField(key, form[key]);
        if (error) errors[key] = error;
    }
    if (!!form.STATIC_LAT !== !!form.STATIC_LON)
        errors[form.STATIC_LAT ? 'STATIC_LON' : 'STATIC_LAT'] = _('Set both latitude and longitude for a fixed position.');
    return errors;
}
