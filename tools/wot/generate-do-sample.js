// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

const { writeFile } = require("fs/promises");

function generateDoSample(seed = 42) {
    if (!Number.isSafeInteger(seed)) { throw new Error("The fixture seed must be an integer."); }
    let state = seed >>> 0;
    const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
    const result = [];
    function push(type, device, index, kind, value, typed) {
        const id = `urn:example:device:${type}-${device}`;
        result.push({ entity_id: id, entity_type_id: typed ? "urn:example:ThermoProX200" : null,
            event_time: new Date(Date.UTC(2026, 10, 12) + index * 4000).toISOString(), event_kind: kind,
            contract_version: "1.0", schema_id: "com.do.telemetry.observation.v1", schema_version: "1.0",
            group_context_id: null, sequence_id: null, payload: { memberIRI: id, memberTypeIRI: typed ? "urn:example:ThermoProX200" : null, value } });
    }
    for (let device = 1; device <= 6; device++) {
        for (let index = 0; index < 60; index++) {
            const reported = index % 2 ? {
                powerModule: { __t: "c", batteryHealth: ["good", "fair", "replace"][index % 3],
                    powerSource: index % 4 ? "mains" : "battery", chargeCycles: 5500 + index },
            } : {
                lastKnownTemperature: 20 + random() * 10, lastKnownStatus: index % 6 ? "normal" : "warning", isOnline: true,
                firmwareVersion: "1.0.0", location: ["plant", "office", "warehouse"][index % 3],
                lastReportedAt: new Date(Date.UTC(2026, 10, 12) + index * 4000).toISOString(),
                lastCalibrated: "2026-10-01T00:00:00Z", warrantyExpiry: "2028-01-01T00:00:00Z",
                maintenanceSchedule: { lastServiceDate: "2026-10-01", intervalDays: 30 }, installYear: 2025,
                totalMessagesSent: index, serialNumber: "EXAMPLE-SERIAL", customerName: "Example customer", assetTag: "EXAMPLE-ASSET",
                tags: ["example", "synthetic"], thermostat: { __t: "c", setpoint: 20 + random() * 4, ecoMode: index % 4 === 0, scheduleEnabled: true },
                $metadata: { ignored: "metadata" }, $version: index,
            };
            push("thermopro", device, index, "lifecycle", { version: index, properties: { reported } }, device <= 2);
        }
    }
    for (let device = 1; device <= 5; device++) {
        for (let index = 0; index < 64; index++) {
            push("air", device, index, "measurement", { temperature: 20 + random() * 10, humidity: 40 + random() * 30,
                co2Level: 300 + random() * 500, pressure: 1000 + random() * 10, batteryVoltage: 3 + random(), msgCount: index }, false);
        }
    }
    for (let device = 1; device <= 4; device++) {
        for (let index = 0; index < (device === 3 ? 3 : 80); index++) {
            push("welding", device, index, "measurement", { temperature: 40 + random() * 50,
                weldCurrent: device === 2 && index % 5 === 0 ? "unknown" : 100 + random() * 30,
                operatingMode: index % 2 ? "weld" : "idle", isOnline: true, ...(device === 4 ? { arcVoltage: 20 + random() * 5 } : {}) }, false);
        }
    }
    return result;
}

module.exports = { generateDoSample };
if (require.main === module) {
    (async () => {
        if (!process.argv[2]) { throw new Error("Usage: node tools\\wot\\generate-do-sample.js <new-output.json> [seed]"); }
        await writeFile(process.argv[2], JSON.stringify(generateDoSample(process.argv[3] === undefined ? 42 : Number(process.argv[3])), null, 2) + "\n", { flag: "wx" });
        console.log("Wrote 923 synthetic DO observations: 15 entities, 2 typed; includes partial patches, related shapes, a type conflict and a sparse entity.");
    })().catch((error) => { console.error(error.code ? `Fixture I/O failed (${error.code}).` : error.message); process.exitCode = 1; });
}
