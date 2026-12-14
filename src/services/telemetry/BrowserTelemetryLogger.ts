// Copyright 2026 The MathWorks, Inc.

import { env, workspace } from 'vscode'
import { PRODUCT, APPLICATION_NAME, APPLICATION_KEY, ENDPOINT } from './TelemetryDefinitions'

// Web telemetry owns its transport and consent checks independently of desktop telemetry.
interface TelemetryEvent {
    eventKey: string
    data: unknown
}

export default class BrowserTelemetryLogger {
    constructor (private readonly extensionVersion: string) {}

    logEvent (event: TelemetryEvent): void {
        // The web extension does not send setting change events, so it does not need
        // the desktop logger's exception for changes to the MATLAB telemetry setting.
        if (!env.isTelemetryEnabled || !(workspace.getConfiguration('MATLAB').get<boolean>('telemetry') ?? true)) {
            return
        }

        void this.sendEvent(event)
    }

    private async sendEvent (event: TelemetryEvent): Promise<void> {
        try {
            const response = await globalThis.fetch(ENDPOINT, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mw-udc-client-version': '1.0',
                    'x-mw-udc-application-name': APPLICATION_NAME,
                    'x-mw-udc-application-version': this.extensionVersion,
                    'x-mw-authentication': globalThis.atob(APPLICATION_KEY)
                },
                body: JSON.stringify({
                    Event: [{
                        sessionKey: env.sessionId,
                        eventKey: event.eventKey,
                        eventDate: new Date().toISOString().slice(0, 23),
                        eventData: JSON.stringify({
                            logDDUXData: { product: PRODUCT, keyValues: event.data }
                        })
                    }]
                }),
                credentials: 'omit'
            })
            if (!response.ok) {
                console.error(`Telemetry post failed, code = ${response.status} (${response.statusText})`)
            }
        } catch (error) {
            // A telemetry failure must not prevent activation or editing.
            console.error('Telemetry post error: ', error)
        }
    }
}
