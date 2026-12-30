/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import {
    DataList,
    DataListCell,
    DataListItem,
    DataListItemCells,
    DataListItemRow,
} from '@patternfly/react-core/dist/esm/components/DataList/index.js';
import {
    Card,
    CardBody,
    CardExpandableContent,
    CardHeader,
    CardTitle,
} from '@patternfly/react-core/dist/esm/components/Card/index.js';
import { Checkbox } from '@patternfly/react-core';

import cockpit from 'cockpit';

import {
    ServiceManagementCard,
    type ToastMessage,
    defaultFormFromConf,
} from '@snstac/cockpit-shared';

import { parseConfig, serializeConfig } from './env';
import { validateConfig } from './validation';
import { TlsUploadCard } from './tls';
import { CONF_PARAMS } from './conf';

const _ = cockpit.gettext;

const SERVICE_NAME = 'lincot';
const CONFIG_FILE = `/etc/default/${SERVICE_NAME}`;
function StatusOutput({ serviceName }: { serviceName: string }) {
    const [statusOutput, setStatusOutput] = useState<string>('Loading...');
    useEffect(() => {
        let request = 0;
        function fetchStatus() {
            const current = ++request;
            cockpit.spawn(['systemctl', 'status', serviceName, '--no-pager'], { superuser: 'try' })
                    .then(
                        (out: string) => {
                            if (current === request) setStatusOutput(out);
                        },
                        // systemctl status exits non-zero (3) for inactive or failed
                        // units but still prints their status; cockpit passes that
                        // stdout as the second rejection argument.
                        (_ex: unknown, data?: string) => {
                            if (current === request) setStatusOutput(data || _('Failed to get status output.'));
                        }
                    );
        }
        fetchStatus();
        const interval = setInterval(fetchStatus, 4000);
        return () => {
            request++;
            clearInterval(interval);
        };
    }, [serviceName]);
    return (
        <pre
            style={{
                background: '#222',
                color: '#eee',
                padding: '1em',
                borderRadius: '4px',
                fontSize: '0.95em',
                overflowX: 'auto',
                maxHeight: 300,
            }}
        >
            {statusOutput}
        </pre>
    );
}

export const Application: React.FC = () => {
    const [snapshot, setSnapshot] = useState<{ config: ReturnType<typeof parseConfig>; tag: string } | null>(null);
    const [reload, setReload] = useState(0);
    const [uploadBusy, setUploadBusy] = useState(false);
    const [envVarForm, setEnvVarForm] = useState<Record<string, string>>(() =>
        defaultFormFromConf(CONF_PARAMS)
    );
    const [formErrors, setFormErrors] = useState<Record<string, string>>({});
    const [configLoadError, setConfigLoadError] = useState<string | null>(null);
    const [dirty, setDirty] = useState(false);
    const dirtyRef = useRef(false);
    dirtyRef.current = dirty;

    const [toast, setToast] = useState<ToastMessage | null>(null);
    const [saveBusy, setSaveBusy] = useState(false);
    const [saveAndRestart, setSaveAndRestart] = useState(false);

    const [isConfigExpanded, setIsConfigExpanded] = useState(true);
    const [isDebugExpanded, setIsDebugExpanded] = useState(false);
    const [isAdvancedExpanded, setIsAdvancedExpanded] = useState(false);

    const [logsOutput, setLogsOutput] = useState<string>('');
    const logFollowProcess = useRef<{ close?:() => void } | null>(null);

    const applyContent = useCallback((content: string, tag: string) => {
        const config = parseConfig(content);
        setSnapshot({ config, tag });
        setEnvVarForm(config.form);
        setFormErrors({});
        setConfigLoadError(null);
        setDirty(false);
    }, []);

    useEffect(() => {
        // watch() supplies the initial read and its revision together.
        const file = cockpit.file(CONFIG_FILE, { superuser: 'try' });
        const watcher = file.watch((content, tag, error) => {
            if (dirtyRef.current) return;
            try {
                if (error || !tag) throw error;
                applyContent(content ?? '', tag);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                setSnapshot(null);
                setConfigLoadError(_('Failed to read configuration file: {error}.').replace('{error}', msg));
            }
        });
        return () => watcher?.remove();
    }, [applyContent, reload]);

    function handleEnvVarChange(key: string, value: string) {
        const next = { ...envVarForm, [key]: value };
        setEnvVarForm(next);
        setFormErrors(validateConfig(next));
        setDirty(true);
    }

    const blocked = !snapshot || saveBusy || uploadBusy || !!configLoadError;
    const handleEnvVarFormSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!snapshot || blocked) return;
        const errors = validateConfig(envVarForm);
        setFormErrors(errors);
        if (Object.keys(errors).length > 0) {
            setToast({ variant: 'danger', title: _('Fix validation errors before saving.') });
            return;
        }

        setSaveBusy(true);
        try {
            const newConfig = serializeConfig(snapshot.config, envVarForm);
            const tag = await cockpit
                    .file(CONFIG_FILE, { superuser: 'try' })
                    .replace(newConfig, snapshot.tag);
            applyContent(newConfig, tag);
            if (saveAndRestart) {
                try {
                    await cockpit.spawn(['systemctl', 'restart', SERVICE_NAME], {
                        superuser: 'try',
                        err: 'message',
                    });
                    setToast({
                        variant: 'success',
                        title: _('Configuration saved and service restarted.'),
                    });
                } catch (e: unknown) {
                    const msg = e instanceof Error ? e.message : String(e);
                    setToast({
                        variant: 'warning',
                        title: _('Saved, but restart failed: {0}').replace('{0}', msg),
                    });
                }
            } else {
                setToast({ variant: 'success', title: _('Configuration saved.') });
            }
        } catch (err: unknown) {
            if (err && typeof err === 'object' && 'problem' in err && err.problem === 'change-conflict') {
                setConfigLoadError(_('Configuration changed on disk. Copy your edits before reloading.'));
                return;
            }
            const msg = err instanceof Error ? err.message : String(err);
            setToast({
                variant: 'danger',
                title: _('Failed to update configuration file: {0}').replace('{0}', msg),
            });
        } finally {
            setSaveBusy(false);
        }
    };

    function showServiceLogs(): void {
        cockpit
                .spawn(['journalctl', '-u', SERVICE_NAME, '--no-pager', '--since', 'today'], {
                    superuser: 'try',
                })
                .then((output: string) => {
                    setLogsOutput(output || _('No logs found for this service.'));
                })
                .catch(() => {
                    setLogsOutput(_('Failed to retrieve service logs.'));
                });
    }

    function stopFollowingLogs(): void {
        if (logFollowProcess.current && typeof logFollowProcess.current.close === 'function') {
            logFollowProcess.current.close();
            logFollowProcess.current = null;
            setLogsOutput(_('Stopped following logs.'));
        } else {
            setLogsOutput(_('Not currently following logs.'));
        }
    }

    function followServiceLogs(): void {
        if (logFollowProcess.current) {
            setLogsOutput(_('Already following logs.'));
            return;
        }
        setLogsOutput('');
        const proc = cockpit.spawn(['journalctl', '-u', SERVICE_NAME, '-f', '--no-pager'], {
            superuser: 'try',
        });
        logFollowProcess.current = proc;
        proc.stream((data: string) => {
            setLogsOutput(prev => prev + data);
        });
        proc.done(() => {
            logFollowProcess.current = null;
        });
        proc.fail(() => {
            setLogsOutput(_('Failed to follow logs.'));
            logFollowProcess.current = null;
        });
    }

    useEffect(() => {
        return () => {
            if (logFollowProcess.current && typeof logFollowProcess.current.close === 'function')
                logFollowProcess.current.close();
        };
    }, []);

    const dismissToast = useCallback(() => setToast(null), []);

    const onTlsInstalled = useCallback((paths: { cert?: string; key?: string; ca?: string }) => {
        setEnvVarForm(prev => ({
            ...prev,
            ...(paths.cert ? { PYTAK_TLS_CLIENT_CERT: paths.cert } : {}),
            ...(paths.key ? { PYTAK_TLS_CLIENT_KEY: paths.key } : {}),
            ...(paths.ca ? { PYTAK_TLS_CLIENT_CAFILE: paths.ca } : {}),
        }));
        setDirty(true);
    }, []);

    return (
        <div data-testid="lincot-app">
            {toast && (
                <Alert
                    variant={toast.variant}
                    title={toast.title}
                    style={{ marginBottom: '1rem' }}
                    actionClose={
                        <button
                            type="button"
                            className="pf-c-button pf-m-plain"
                            onClick={dismissToast}
                            aria-label={_('Dismiss')}
                        >
                            ×
                        </button>
                    }
                />
            )}

            <ServiceManagementCard serviceName={SERVICE_NAME} onToast={setToast} />

            <TlsUploadCard
                disabled={blocked}
                busy={uploadBusy}
                setBusy={setUploadBusy}
                password={envVarForm.PYTAK_TLS_CLIENT_PASSWORD}
                onToast={setToast}
                onInstalledPaths={onTlsInstalled}
            />

            <Card
                className="lincot-expandable-card"
                isExpanded={isConfigExpanded}
                data-testid="lincot-config-card"
            >
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsConfigExpanded(!isConfigExpanded)}
                    toggleButtonProps={{
                        id: 'lincot-config-expand',
                        'aria-label': isConfigExpanded
                            ? _('Collapse configuration')
                            : _('Expand configuration'),
                    }}
                >
                    <CardTitle>
                        {_('Configuration')} {dirty ? `(${_('unsaved changes')})` : ''}
                    </CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    {configLoadError && (
                        <Alert variant="warning" title={configLoadError}>
                            <button
                                type="button"
                                onClick={() => {
                                    setDirty(false);
                                    setSnapshot(null);
                                    setReload(n => n + 1);
                                }}
                            >
                                {_('Reload from disk and discard edits')}
                            </button>
                        </Alert>
                    )}
                    <form noValidate onSubmit={handleEnvVarFormSubmit}>
                        <div className="lincot-config-form-layout" data-testid="lincot-config-form-layout">
                            <div className="lincot-config-body-scroll" data-testid="lincot-config-scroll">
                                <DataList aria-label={_('Environment Variable Configuration')}>
                                    {Object.entries(CONF_PARAMS).map(([key, def]) => (
                                        <DataListItem key={key} aria-labelledby={`envvar-${key}`}>
                                            <DataListItemRow>
                                                <DataListItemCells
                                            dataListCells={[
                                                <DataListCell key="label">
                                                    <label htmlFor={`envvar-input-${key}`}>
                                                        <strong>{key}</strong>
                                                        {def.required && (
                                                            <span
                                                                style={{ color: 'red', marginLeft: 8 }}
                                                            >
                                                                {_('Required')}
                                                            </span>
                                                        )}
                                                        <div
                                                            style={{ fontSize: '0.95em', color: '#888' }}
                                                        >
                                                            {def.description}
                                                        </div>
                                                        <div style={{ fontSize: 'smaller', color: '#888' }}>
                                                            {_('Default')}: <code>{def.defaultValue}</code>
                                                            {def.type === 'number' && def.range
                                                                ? ` (${_('Range')}: ${def.range[0]} - ${def.range[1]})`
                                                                : ''}
                                                            {def.type === 'enum' && def.options
                                                                ? ` (${_('Options')}: ${def.options.join(', ')})`
                                                                : ''}
                                                        </div>
                                                    </label>
                                                </DataListCell>,
                                                <DataListCell key="input">
                                                    {def.type === 'boolean'
                                                        ? (
                                                            <select
                                                            disabled={blocked}
                                                            id={`envvar-input-${key}`}
                                                            value={envVarForm[key]}
                                                            onChange={ev =>
                                                                handleEnvVarChange(key, ev.target.value)}
                                                            >
                                                                <option value="true">{_('True')}</option>
                                                                <option value="false">{_('False')}</option>
                                                            </select>
                                                        )
                                                        : def.type === 'enum' && def.options
                                                            ? (
                                                                <select
                                                            disabled={blocked}
                                                            id={`envvar-input-${key}`}
                                                            value={envVarForm[key]}
                                                            onChange={ev =>
                                                                handleEnvVarChange(key, ev.target.value)}
                                                                >
                                                                    {def.options.map(opt => (
                                                                        <option key={opt} value={opt}>
                                                                            {opt}
                                                                        </option>
                                                                    ))}
                                                                </select>
                                                            )
                                                            : (
                                                                <input
                                                            disabled={blocked}
                                                            id={`envvar-input-${key}`}
                                                            type={
                                                                def.type === 'number' ? 'number' : key === 'PYTAK_TLS_CLIENT_PASSWORD' ? 'password' : 'text'
                                                            }
                                                            value={envVarForm[key]}
                                                            step={def.type === 'number' ? 'any' : undefined}
                                                            min={
                                                                def.type === 'number' && def.range
                                                                    ? def.range[0]
                                                                    : undefined
                                                            }
                                                            max={
                                                                def.type === 'number' && def.range
                                                                    ? def.range[1]
                                                                    : undefined
                                                            }
                                                            onChange={ev =>
                                                                handleEnvVarChange(key, ev.target.value)}
                                                            style={{ fontFamily: 'monospace' }}
                                                                />
                                                            )}
                                                    {formErrors[key] && (
                                                        <div style={{ color: 'red' }}>{formErrors[key]}</div>
                                                    )}
                                                </DataListCell>,
                                            ]}
                                                />
                                            </DataListItemRow>
                                        </DataListItem>
                                    ))}
                                </DataList>
                            </div>
                            <div className="lincot-config-actions">
                                <Checkbox
                                id="lincot-save-restart"
                                label={_('Restart lincot after save')}
                                isChecked={saveAndRestart}
                                onChange={(_ev, checked) => setSaveAndRestart(checked)}
                                />
                                <button
                                type="submit"
                                className="pf-c-button pf-m-primary"
                                style={{ marginTop: '1em', display: 'block' }}
                                disabled={blocked}
                                >
                                    {saveBusy ? _('Saving…') : _('Validate & Save')}
                                </button>
                            </div>
                        </div>
                    </form>
                </CardExpandableContent>
            </Card>

            <Card className="lincot-expandable-card" isExpanded={isDebugExpanded}>
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsDebugExpanded(!isDebugExpanded)}
                    toggleButtonProps={{
                        id: 'lincot-debug-expand',
                        'aria-label': isDebugExpanded
                            ? _('Collapse debug')
                            : _('Expand debug'),
                    }}
                >
                    <CardTitle>{_('Debug Logs')}</CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    <CardBody>
                        <CardTitle>{_('Status Output')}</CardTitle>
                        <StatusOutput serviceName={SERVICE_NAME} />
                        <CardTitle>{_('Service Logs')}</CardTitle>
                        <div
                            style={{
                                display: 'flex',
                                gap: '1em',
                                flexWrap: 'wrap',
                                marginBottom: '1em',
                            }}
                        >
                            <button
                                type="button"
                                className="pf-c-button pf-m-primary"
                                onClick={() => showServiceLogs()}
                            >
                                {_('Show Logs')}
                            </button>
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                onClick={() => followServiceLogs()}
                            >
                                {_('Follow Logs')}
                            </button>
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                onClick={() => stopFollowingLogs()}
                            >
                                {_('Stop Following')}
                            </button>
                        </div>
                        <pre
                            style={{
                                background: '#222',
                                color: '#eee',
                                padding: '1em',
                                borderRadius: '4px',
                                fontSize: '0.95em',
                                overflowX: 'auto',
                                maxHeight: 300,
                                minHeight: 100,
                            }}
                        >
                            {logsOutput || _('No logs to display.')}
                        </pre>
                    </CardBody>
                </CardExpandableContent>
            </Card>

            <Card className="lincot-expandable-card" isExpanded={isAdvancedExpanded}>
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsAdvancedExpanded(!isAdvancedExpanded)}
                    toggleButtonProps={{
                        id: 'lincot-advanced-expand',
                        'aria-label': isAdvancedExpanded
                            ? _('Collapse advanced')
                            : _('Expand advanced'),
                    }}
                >
                    <CardTitle>{_('Advanced Details')}</CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    <CardBody>
                        <strong>{_('Raw Configuration File Contents')}:</strong>
                        <pre
                            style={{
                                background: '#222',
                                color: '#eee',
                                padding: '1em',
                                borderRadius: '4px',
                                fontSize: '0.95em',
                                overflowX: 'auto',
                                maxHeight: 300,
                                minHeight: 100,
                            }}
                        >
                            {snapshot?.config.preview}
                        </pre>
                    </CardBody>
                </CardExpandableContent>
            </Card>
        </div>
    );
};
