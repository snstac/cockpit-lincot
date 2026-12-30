// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ServiceManagementCard } from '@snstac/cockpit-shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import cockpit, { mock, ProcessError } from './test/cockpit-mock';

const onToast = vi.fn();
const close = vi.fn();
const properties: Record<string, string> = {
    Description: 'LINCOT gateway',
    ActiveState: 'active',
    SubState: 'running',
    LoadState: 'loaded',
    UnitFileState: 'enabled',
};
let unavailable: boolean;
const call = vi.fn(async (path: string, iface: string, method: string, args: string[]) => {
    if (unavailable) throw new Error('no bus');
    return [{ v: properties[args[1]] }];
});

beforeEach(() => {
    mock.reset();
    vi.clearAllMocks();
    vi.useFakeTimers();
    unavailable = false;
    properties.LoadState = 'loaded';
    properties.ActiveState = 'active';
    cockpit.dbus.mockReturnValue({ call, close });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

async function mount() {
    await act(async () => {
        render(<ServiceManagementCard serviceName="lincot" onToast={onToast} />);
    });
}

async function poll() {
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) });
}

function controls(disabled: boolean) {
    for (const label of ['Start', 'Stop', 'Restart', 'Enable', 'Disable']) {
        const button = screen.getByRole('button', { name: label }) as HTMLButtonElement;
        expect(button.disabled).toBe(disabled);
        if (disabled) fireEvent.click(button);
    }
}

describe('real service card with an offline system bus', () => {
    test('disables controls on loss of D-Bus, recovers and releases every client and timer', async () => {
        await mount();
        expect(screen.getByText('LINCOT gateway')).toBeTruthy();
        expect(screen.getByText('Active')).toBeTruthy();
        expect(call).toHaveBeenCalledWith(
            '/org/freedesktop/systemd1/unit/lincot_2eservice',
            'org.freedesktop.DBus.Properties', 'Get', ['org.freedesktop.systemd1.Unit', 'ActiveState']
        );
        expect(close).toHaveBeenCalledTimes(6);
        unavailable = true;
        await poll();
        expect(screen.getByText(/Could not read service status/)).toBeTruthy();
        controls(true);
        expect(cockpit.spawn).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledTimes(10);
        unavailable = false;
        properties.ActiveState = 'failed';
        await poll();
        controls(false);
        expect(screen.getByText('Failed')).toBeTruthy();
        expect(screen.queryByText(/Could not read service status/)).toBeNull();
        expect(close).toHaveBeenCalledTimes(14);
        cleanup();
        await poll();
        expect(call).toHaveBeenCalledTimes(14);
    });

    test('missing units cannot be managed until installed', async () => {
        properties.LoadState = 'not-found';
        await mount();
        expect(screen.getByText(/Service unit is not installed/)).toBeTruthy();
        controls(true);
        expect(cockpit.spawn).not.toHaveBeenCalled();
        properties.LoadState = 'loaded';
        await poll();
        controls(false);
        expect(screen.queryByText(/Service unit is not installed/)).toBeNull();
    });

    test('a missing-unit exit on restart gives actionable feedback', async () => {
        await mount();
        mock.onSpawn(proc => proc.reject(new ProcessError({ exit_status: 4 })));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restart' })) });
        expect(cockpit.spawn).toHaveBeenCalledWith(
            ['systemctl', 'restart', 'lincot.service'], { superuser: 'try', err: 'message' }
        );
        expect(onToast).toHaveBeenCalledWith({
            variant: 'danger', title: expect.stringContaining('Unit lincot.service was not found'),
        });
    });
});
