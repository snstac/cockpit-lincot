import { defaultFormFromConf, shellQuoteValue } from '@snstac/cockpit-shared';
import cockpit from 'cockpit';
import { CONF_PARAMS } from './conf';

const _ = cockpit.gettext;
const password = 'PYTAK_TLS_CLIENT_PASSWORD';

interface Assignment {
    index: number;
    prefix: string;
    quote: string;
    suffix: string;
}

function malformed(line: number): never {
    throw new Error(_('Invalid or multiline assignment on line {0}').replace('{0}', String(line + 1)));
}

// Keep the original physical lines. Only the last assignment to each
// managed key takes effect; rewriting earlier duplicates loses information.
export function parseConfig(text: string) {
    const lines = text.split('\n');
    const form = defaultFormFromConf(CONF_PARAMS);
    const assignments = new Map<string, Assignment>();
    const preview = [...lines];
    lines.forEach((line, index) => {
        if (line.includes('\0') || /\r./.test(line))
            malformed(index);
        const match = line.match(/^([ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*)([^\r]*)(\r?)$/);
        if (!match) return;
        const [, prefix, key, raw, cr] = match;
        const quote = /^['"]/.test(raw) ? raw[0] : '';
        let value = '';
        let i = quote.length;
        let padding = 0;
        // Scan even unknown assignments: a continuation could otherwise
        // masquerade as an editable key on the next line.
        for (; i < raw.length; i++) {
            const c = raw[i];
            if (c === quote || (!quote && c === '#' && padding))
                break;
            padding = !quote && /[ \t]/.test(c) ? padding + 1 : 0;
            if (c === '\\' && quote !== "'") {
                const next = raw[++i];
                if (!next) malformed(index);
                if (quote && !['\\', '"', '$', '\x60'].includes(next))
                    value += '\\';
                value += next;
            } else {
                value += c;
            }
        }
        if (quote) {
            if (raw[i] !== quote || !/^(?:[ \t]+#.*|[ \t]*)$/.test(raw.slice(i + 1)))
                malformed(index);
            i++;
        } else if (padding) {
            i -= padding;
            value = value.slice(0, -padding);
        }
        if (!Object.prototype.hasOwnProperty.call(CONF_PARAMS, key)) return;
        if (CONF_PARAMS[key].type === 'boolean' && CONF_PARAMS[key].validation?.test(value))
            value = String(/^(true|yes|1)$/i.test(value));
        form[key] = value;
        assignments.set(key, { index, prefix, quote, suffix: raw.slice(i) + cr });
        if (key === password) preview[index] = prefix + '[redacted]' + cr;
    });
    return { lines, form, assignments, preview: preview.join('\n') };
}

export function serializeConfig(config: ReturnType<typeof parseConfig>, form: Record<string, string>): string {
    const lines = [...config.lines];
    const added: string[] = [];
    for (const [key, def] of Object.entries(CONF_PARAMS)) {
        const value = form[key];
        if (/[\r\n\0]/.test(value))
            throw new Error(_('Environment values must be single-line text.'));
        const item = config.assignments.get(key);
        if (!item) {
            if (def.required || value !== def.defaultValue)
                added.push(key + '=' + shellQuoteValue(value, def));
        } else if (config.form[key] !== value) {
            const { index, prefix, quote, suffix } = item;
            const encoded = quote === "'" && !value.includes("'")
                ? "'" + value + "'"
                : shellQuoteValue(value, { ...def, requiresQuoting: !!quote });
            lines[index] = prefix + encoded + suffix;
        }
    }
    const eol = lines[0].endsWith('\r') ? '\r\n' : '\n';
    let result = lines.join('\n');
    if (result && !result.endsWith('\n')) result += eol;
    if (added.length)
        result += (result ? eol : '') + ['# Added by Cockpit LINCOT', ...added, ''].join(eol);
    return result;
}
