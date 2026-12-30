// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { Application } from './app';
import cockpit, { mock } from './test/cockpit-mock';

const dir = '/etc/lincot/tls';
const stage = dir + '/.upload.1234abcd';
const cert = '-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n';
const key = '-----BEGIN ENCRYPTED PRIVATE KEY-----\nZGVm\n-----END ENCRYPTED PRIVATE KEY-----\n';
const config = '/etc/default/lincot';

beforeEach(async () => {
    mock.reset();
    cockpit.dbus.mockReturnValue({ call: async () => [{ v: 'active' }], close: vi.fn() });
    mock.state.files.set(config, 'PYTAK_TLS_CLIENT_CERT=/old/cert.pem\nPYTAK_TLS_CLIENT_PASSWORD=secret\n');
    mock.onSpawn(proc => proc.resolve(proc.args[0] === 'mktemp' ? stage + '\n' : 'public key'));
    await act(async () => { render(<Application />) });
    fireEvent.click(screen.getByRole('button', { name: 'Expand TLS upload' }));
});

afterEach(cleanup);

function select(kind: string, body: string | File) {
    const file = typeof body === 'string' ? new File([body], '../../untrusted.pem') : body;
    fireEvent.change(document.getElementById('tls-' + kind)!, { target: { files: [file] } });
}

function field(suffix: string) {
    return (document.getElementById('envvar-input-PYTAK_TLS_CLIENT_' + suffix) as HTMLInputElement).value;
}

function submit() {
    fireEvent.click(screen.getByRole('button', { name: 'Install TLS files' }));
}

async function failure(message: RegExp) {
    submit();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(field('CERT')).toBe('/old/cert.pem');
    expect(field('KEY')).toBe('');
    expect(field('CAFILE')).toBe('');
    expect(screen.queryByText(/unsaved changes/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Install TLS files' }).hasAttribute('disabled')).toBe(false);
}

describe('TLS upload through the real configuration form', () => {
    test('requires a selection', async () => {
        await failure(/Choose at least one/);
        expect(cockpit.spawn).not.toHaveBeenCalled();
    });

    test.each([
        ['cert', '', /nonempty/],
        ['ca', 'not a PEM', /Expected a PEM/],
        ['key', cert, /Expected a PEM/],
        ['key', key + key, /Invalid PEM bundle/],
        ['cert', key, /Expected a PEM/],
        ['ca', cert + key, /Expected a PEM/],
        ['cert', cert + 'extra', /Expected a PEM/],
    ] as const)('rejects invalid %s input (case %#) before any privileged operation', async (kind, body, error) => {
        select(kind, body);
        await failure(error);
        expect(mock.state.spawns.some(p => p.options?.superuser)).toBe(false);
        expect(mock.state.files.size).toBe(1);
    });

    test('checks the entire selection before staging, including size limits', async () => {
        select('cert', cert);
        select('ca', 'a'.repeat(1024 * 1024 + 1));
        await failure(/nonempty/);
        expect(cockpit.spawn).not.toHaveBeenCalled();
    });

    test('file read failures release the form', async () => {
        const file = new File([cert], 'unreadable.pem');
        vi.spyOn(file, 'text').mockRejectedValue(new Error('read error'));
        select('cert', file);
        await failure(/read error/);
        expect(cockpit.spawn).not.toHaveBeenCalled();
    });

    test('a parse failure never echoes OpenSSL output or changes live paths', async () => {
        mock.onSpawn(proc => proc.reject(new Error('sensitive parser details')));
        select('key', key);
        await failure(/Cannot read PEM/);
        expect(document.body.textContent).not.toContain('sensitive parser details');
        expect(mock.spawnsFor('install')).toHaveLength(0);
    });

    test('mismatched client inputs do not reach staging', async () => {
        mock.onSpawn(proc => proc.resolve(proc.args[1]));
        select('cert', cert);
        select('key', key);
        await failure(/do not match/);
        expect(mock.spawnsFor('install')).toHaveLength(0);
    });

    test('validates each certificate and only publishes fixed names with restricted permissions', async () => {
        select('cert', cert);
        select('key', key);
        select('ca', (cert + cert).replace(/\n/g, '\r\n'));
        submit();
        expect(await screen.findByText(/TLS files installed/)).toBeTruthy();
        expect(mock.spawnsFor('openssl x509')).toHaveLength(3);
        expect(mock.spawnsFor('openssl pkey')[0].input).toHaveBeenCalledWith('secret\n' + key);
        expect(mock.state.spawns.map(p => p.args.join(' ')).join(' ')).not.toMatch(/secret|untrusted|BEGIN/);
        const paths = ['client.crt', 'client.key', 'ca.crt'].map(name => stage + '/' + name);
        expect(mock.state.spawns.slice(4).map(p => p.args)).toEqual([
            ['install', '-d', '-m', '0750', '-o', 'root', '-g', 'lincot', dir],
            ['mktemp', '-d', dir + '/.upload.XXXXXXXX'],
            ['chown', 'root:lincot', ...paths],
            ['chmod', '0640', ...paths],
            ['mv', '-t', dir, ...paths],
            ['rm', '-f', ...paths],
            ['rmdir', stage],
        ]);
        expect(mock.state.spawns.slice(4).every(p => p.options?.superuser === 'require')).toBe(true);
        expect(mock.state.files.get(paths[1])).toBe(key);
        expect(cockpit.file).toHaveBeenCalledWith(paths[1], { superuser: 'require' });
        expect(field('CERT')).toBe(dir + '/client.crt');
        expect(field('KEY')).toBe(dir + '/client.key');
        expect(field('CAFILE')).toBe(dir + '/ca.crt');
        expect(screen.getByText(/unsaved changes/)).toBeTruthy();
        expect(mock.state.files.get(config)).not.toContain(dir);
    });

    test('a certificate-only rotation leaves the existing CA and key paths alone', async () => {
        select('cert', cert);
        submit();
        expect(await screen.findByText(/TLS files installed/)).toBeTruthy();
        expect(field('CERT')).toBe(dir + '/client.crt');
        expect(field('KEY')).toBe('');
        expect(field('CAFILE')).toBe('');
    });

    test('prevents a duplicate submit or save and applies only the selected CA path', async () => {
        mock.onSpawn(proc => {
            if (proc.args[0] !== 'openssl') proc.resolve(stage);
        });
        select('ca', cert);
        submit();
        await waitFor(() => expect(mock.spawnsFor('openssl')).toHaveLength(1));
        const button = screen.getByRole('button', { name: 'Installing…' }) as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        expect(screen.getByRole('button', { name: 'Validate & Save' }).hasAttribute('disabled')).toBe(true);
        fireEvent.submit(button.form!);
        await act(async () => mock.spawnsFor('openssl')[0].resolve('public key'));
        expect(await screen.findByText(/TLS files installed/)).toBeTruthy();
        expect(mock.spawnsFor('mv')).toHaveLength(1);
        expect(field('CAFILE')).toBe(dir + '/ca.crt');
        expect(field('CERT')).toBe('/old/cert.pem');
        expect(field('KEY')).toBe('');
    });

    test('rejects unexpected staging paths without writing or removing anything there', async () => {
        mock.onSpawn(proc => proc.resolve('/unexpected'));
        select('cert', cert);
        await failure(/Invalid TLS staging/);
        expect(mock.state.files.size).toBe(1);
        expect(mock.spawnsFor('rm')).toHaveLength(0);
    });

    test.each(['install', 'mktemp', 'replace', 'chown', 'chmod', 'mv'])('recovers from %s failure', async step => {
        if (step === 'replace') mock.state.replaceError = new Error('denied');
        mock.onSpawn(proc => {
            if (proc.args[0] === step) proc.reject('denied');
            else proc.resolve(stage);
        });
        select('cert', cert);
        await failure(/TLS install failed: denied/);
        if (!['install', 'mktemp'].includes(step))
            expect(mock.spawnsFor('rmdir ' + stage)).toHaveLength(1);
        if (step !== 'mv') expect(mock.spawnsFor('mv')).toHaveLength(0);
    });
});
