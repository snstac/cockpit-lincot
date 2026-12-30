import React, { useState } from 'react';
import { Card, CardBody, CardExpandableContent, CardHeader, CardTitle } from '@patternfly/react-core';
import type { ToastMessage } from '@snstac/cockpit-shared';
import cockpit from 'cockpit';

const _ = cockpit.gettext;
const dir = '/etc/lincot/tls';
const files = [
    { kind: 'cert', name: 'client.crt', label: _('Client certificate (.crt / .pem)') },
    { kind: 'key', name: 'client.key', label: _('Client key') },
    { kind: 'ca', name: 'ca.crt', label: _('CA bundle (optional)') },
] as const;
type Kind = typeof files[number]['kind'];
type Paths = Partial<Record<Kind, string>>;
type Upload = { kind: Kind; name: string; body: string };

// Check every block, not just the first one OpenSSL would read. Never
// pass PEM data or passwords in argv or echo parser diagnostics in a toast.
async function checkPem({ kind, body }: Upload, password: string): Promise<string> {
    const key = kind === 'key';
    const blocks = body.trim().split(/(?=-----BEGIN )/)
            .map(block => block.trim());
    if ((key && blocks.length !== 1) || blocks.length > 512)
        throw new Error(_('Invalid PEM bundle.'));
    let first = '';
    for (const block of blocks) {
        const match = block.match(/^-----BEGIN ([A-Z ]+)-----\r?\n[\s\S]+\r?\n-----END \1-----$/);
        if (!match || (key ? !/^(?:(?:RSA|EC|DSA|ENCRYPTED) )?PRIVATE KEY$/.test(match[1]) : match[1] !== 'CERTIFICATE'))
            throw new Error(_('Expected a PEM certificate or private key in the matching field.'));
        const args = key ? ['pkey', '-pubout', '-passin', 'stdin'] : ['x509', '-noout', '-pubkey'];
        try {
            const publicKey = await cockpit.spawn(['openssl', ...args], { err: 'ignore' })
                    .input((key ? password + '\n' : '') + block + '\n');
            first ||= publicKey;
        } catch {
            throw new Error(_('Cannot read PEM. Check the files, key password and OpenSSL installation.'));
        }
    }
    return first;
}

async function install(uploads: Upload[], password: string): Promise<Paths> {
    const keys: Paths = {};
    for (const upload of uploads)
        keys[upload.kind] = await checkPem(upload, password);
    if (keys.cert && keys.key && keys.cert !== keys.key)
        throw new Error(_('Client certificate and key do not match.'));

    const run = (args: string[]) => cockpit.spawn(args, { superuser: 'require', err: 'message' });
    await run(['install', '-d', '-m', '0750', '-o', 'root', '-g', 'lincot', dir]);
    // Keep partial writes private. Publish only after all files are ready.
    const stage = (await run(['mktemp', '-d', dir + '/.upload.XXXXXXXX'])).trim();
    if (!/^\/etc\/lincot\/tls\/\.upload\.[a-zA-Z0-9]{8}$/.test(stage))
        throw new Error(_('Invalid TLS staging directory.'));
    const paths: Paths = {};
    const staged = uploads.map(file => stage + '/' + file.name);
    try {
        for (const [i, upload] of uploads.entries()) {
            await cockpit.file(staged[i], { superuser: 'require' }).replace(upload.body, '-');
            paths[upload.kind] = dir + '/' + upload.name;
        }
        await run(['chown', 'root:lincot', ...staged]);
        await run(['chmod', '0640', ...staged]);
        await run(['mv', '-t', dir, ...staged]);
        return paths;
    } finally {
        await run(['rm', '-f', ...staged]);
        await run(['rmdir', stage]);
    }
}

interface Props {
    disabled: boolean;
    busy: boolean;
    setBusy: (busy: boolean) => void;
    password: string;
    onToast: (toast: ToastMessage) => void;
    onInstalledPaths: (paths: Paths) => void;
}

export function TlsUploadCard({ disabled, busy, setBusy, password, onToast, onInstalledPaths }: Props) {
    const [expanded, setExpanded] = useState(false);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (disabled) return;
        const form = event.currentTarget;
        setBusy(true);
        try {
            const uploads: Upload[] = [];
            for (const { kind, name } of files) {
                const input = form.elements.namedItem('tls-' + kind) as HTMLInputElement;
                const file = input.files?.[0];
                if (!file) continue;
                if (!file.size || file.size > 1024 * 1024)
                    throw new Error(_('Choose nonempty PEM files up to 1 MiB each.'));
                uploads.push({ kind, name, body: await file.text() });
            }
            if (!uploads.length) {
                onToast({ variant: 'warning', title: _('Choose at least one file to upload.') });
                return;
            }
            onInstalledPaths(await install(uploads, password));
            onToast({ variant: 'success', title: _('TLS files installed. Save the configuration to apply the paths.') });
            form.reset();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            onToast({ variant: 'danger', title: _('TLS install failed: ') + message });
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card isExpanded={expanded} className="lincot-expandable-card" data-testid="lincot-tls-card">
            <CardHeader
                className="ct-card-expandable-header"
                onExpand={() => setExpanded(!expanded)}
                toggleButtonProps={{
                    id: 'lincot-tls-expand',
                    'aria-label': expanded ? _('Collapse TLS upload') : _('Expand TLS upload'),
                }}
            >
                <CardTitle>{_('TLS certificates')}</CardTitle>
            </CardHeader>
            <CardExpandableContent>
                <CardBody>
                    <p>{_('Upload PEM files to')} <code>{dir}</code>. {_('For encrypted keys, enter PYTAK_TLS_CLIENT_PASSWORD first.')}</p>
                    <form onSubmit={submit}>
                        {files.map(({ kind, label }) => (
                            <div key={kind}>
                                <label htmlFor={'tls-' + kind}>{label}</label>
                                <input type="file" id={'tls-' + kind} name={'tls-' + kind} disabled={disabled} />
                            </div>
                        ))}
                        <button type="submit" className="pf-c-button pf-m-primary" disabled={disabled}>
                            {busy ? _('Installing…') : _('Install TLS files')}
                        </button>
                    </form>
                </CardBody>
            </CardExpandableContent>
        </Card>
    );
}
