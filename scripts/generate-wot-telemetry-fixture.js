// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

const { createWriteStream } = require("fs");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

function* generateSyntheticMessages(seed = 42, messagesPerDevice = 240) {
    if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(messagesPerDevice) || messagesPerDevice < 1) {
        throw new Error("Supply an integer seed and a positive message count per device.");
    }
    let state = seed >>> 0;
    const random = () => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return state / 4294967296;
    };
    for (let message = 0; message < messagesPerDevice; message++) {
        for (const type of ["air", "motion", "maintenance"]) {
            for (let device = 1; device <= 3; device++) {
                const time = new Date(Date.UTC(2026, 0, 1) + message * 4000).toISOString();
                const payload = {
                    msg_id: message + 1,
                    timestamp: time,
                    firmwareVersion: "1.0.0",
                    serialNumber: `example-${type}-${device}`,
                    batteryVoltage: Math.round((3.5 + random() * 0.5) * 100) / 100,
                    isOnline: true,
                    operatingMode: message % 40 < 20 ? "normal" : "eco",
                    alertActive: message > 0 && message % 101 === 0,
                };
                if (type === "air") {
                    payload.temperature = 18 + random() * 12;
                    if (message % 7 !== 0) {
                        payload.humidity = 30 + random() * 40;
                    }
                    payload.co2Level = 400 + Math.floor(random() * 300);
                    payload.airQualityIndex = Math.floor(random() * 80);
                    payload.pressure = 1000 + random() * 20;
                    payload.lastCalibrated = "2025-12-01T10:00:00Z";
                } else if (type === "motion") {
                    payload.vibration = random();
                    payload.noiseLevel = 20 + random() * 50;
                    payload.signalStrength = -80 + Math.floor(random() * 30);
                    payload.gpsLocation = { floor: device, lat: 47 + random() / 100, lon: -122 + random() / 100 };
                    payload.mixedValue = message % 9 === 0 ? "unknown" : random();
                } else {
                    payload.uptime = message * 4;
                    payload.maintenanceSchedule = { intervalDays: 30, lastServiceDate: "2025-12-01" };
                    payload.tags = ["example", message % 2 ? "indoor" : "outdoor"];
                    payload.status = message % 30 ? "running" : "idle";
                }
                yield {
                    headers: {
                        cloudEvents_type: "Telemetry", cloudEvents_subject: `example-${type}-${device}`,
                        cloudEvents_time: time, cloudEvents_id: `${type}-${device}-${message}`,
                        cloudEvents_source: "/synthetic/example-hub", cloudEvents_test: "123321",
                    },
                    payload,
                };
            }
        }
    }
    yield { headers: { cloudEvents_type: "DeviceConnected", cloudEvents_subject: "example-air-1" }, payload: { connection: true } };
    yield { headers: { cloudEvents_type: "Telemetry", cloudEvents_subject: "example-air-1" }, payload: "not-an-object" };
}

exports.generateSyntheticMessages = generateSyntheticMessages;

if (require.main === module) {
    (async () => {
        const output = process.argv[2];
        if (!output) {
            throw new Error("Usage: node scripts\\generate-wot-telemetry-fixture.js <output.jsonl> [seed]");
        }
        function* lines() {
            for (const record of generateSyntheticMessages(process.argv[3] === undefined ? 42 : Number(process.argv[3]))) {
                yield JSON.stringify(record) + "\n";
            }
        }
        await pipeline(Readable.from(lines()), createWriteStream(output, { flags: "wx" }));
    })().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
